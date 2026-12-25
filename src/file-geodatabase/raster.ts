/**
 * The cells of a raster dataset. A raster `slope` is kept in tables of its own: `fras_bnd_slope` has a row for each band
 * (its size, place, pixel type and compression), and `fras_blk_slope` one for each block of cells, by band, pyramid level,
 * row and column. A block is its cells row by row, the first byte the highest, then a bit for each cell that says whether
 * it has a value; without those bits all of them have one. The layout was worked out from sample geodatabases.
 */
import { type ByteSource, DamagedGeodatabase } from './bytes.js'
import { decodeJpeg } from './jpeg.js'
import { decodeJpeg2000 } from './jpeg2000.js'
import type { Table } from './table.js'

export type { ByteSource }
export type RasterPixel = 'U1' | 'U2' | 'U4' | 'U8' | 'S8' | 'U16' | 'S16' | 'U32' | 'S32' | 'F32' | 'F64'
export type RasterCompression = 'None' | 'LZ77' | 'JPEG' | 'JPEG 2000'
export type RasterCells =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array

export class UnsupportedRaster extends Error {
  override name = 'UnsupportedRaster'
}

export type RasterLayout = {
  width: number
  height: number
  bands: number
  pixel: RasterPixel
  compression: RasterCompression
  /** The outer corner of the first cell, in the raster's own coordinates. */
  left: number
  top: number
  cellX: number
  cellY: number
  /** Smaller copies kept for quick drawing, each half as wide as the one before. */
  pyramids: number
  /** Its row in the geodatabase's list of coordinate systems. */
  system: number | null
}
export type RasterRead = {
  width: number
  height: number
  bands: Array<{
    values: RasterCells
    /** 1 for a cell with a value; null when every cell has one. Without a value a cell holds 0, or NaN in a float. */
    known: Uint8Array | null
  }>
}

const COMPRESSIONS: Record<number, RasterCompression> = { 0: 'None', 4: 'LZ77', 8: 'JPEG', 12: 'JPEG 2000' }
/** By the bits in a cell, then whether they are a plain, a signed or a floating number. */
const PIXELS: Record<number, (RasterPixel | undefined)[]> = {
  1: ['U1'],
  2: ['U2'],
  4: ['U4'],
  8: ['U8', 'S8'],
  16: ['U16', 'S16'],
  32: ['U32', 'S32', 'F32'],
  64: ['F64'],
}
const BITS: Record<RasterPixel, number> = { U1: 1, U2: 2, U4: 4, U8: 8, S8: 8, U16: 16, S16: 16, U32: 32, S32: 32, F32: 32, F64: 64 } // prettier-ignore
/** What a float without a value can hold as well as, or in place of, its bit. */
const NO_F32 = Math.fround(3.4e38)
const NO_F64 = 1.79e308

type Band = {
  id: number
  width: number
  height: number
  blockWidth: number
  blockHeight: number
  /** Where the raster's first cell is, counted from the first cell of block 0, 0: a raster can grow to the left and up. */
  column: number
  row: number
  pixel: RasterPixel
  compression: RasterCompression
}
export type RasterBands = { layout: RasterLayout; bands: Band[] }

export function cellsOf(pixel: RasterPixel, length: number): RasterCells {
  switch (pixel) {
    case 'S8':
      return new Int8Array(length)
    case 'U16':
      return new Uint16Array(length)
    case 'S16':
      return new Int16Array(length)
    case 'U32':
      return new Uint32Array(length)
    case 'S32':
      return new Int32Array(length)
    case 'F32':
      return new Float32Array(length)
    case 'F64':
      return new Float64Array(length)
    default:
      return new Uint8Array(length)
  }
}

/** Reads the table of bands. `name` is for messages. */
export async function readBands(table: Table, name: string): Promise<RasterBands> {
  const rows: Array<{ id: number; row: Record<string, unknown> }> = []
  for await (const batch of table.rows())
    for (const { id, row } of batch) rows.push({ id, row: table.values(row, () => true) ?? {} })
  if (!rows.length) throw new DamagedGeodatabase(`${name} has no bands.`)
  const first = rows[0].row.raster_id
  const own = rows.filter(({ row }) => row.raster_id === first)
  own.sort((a, b) => Number(a.row.sequence_nbr) - Number(b.row.sequence_nbr))
  let layout: RasterLayout | undefined
  const bands = own.map(({ id, row }): Band => {
    const number = (field: string) => {
      const value = row[field]
      if (typeof value !== 'number') throw new DamagedGeodatabase(`${name} does not say its ${field}.`)
      return value
    }
    const types = number('band_types')
    const [bits, kind, packed] = [(types >>> 19) & 0xff, (types >>> 16) & 3, (types >>> 8) & 0xff]
    const pixel = PIXELS[bits]?.[kind]
    if (!pixel)
      throw new UnsupportedRaster(`${name} has cells of a kind that cannot be read here (${bits} bits, kind ${kind}).`)
    const compression = COMPRESSIONS[packed]
    if (!compression)
      throw new UnsupportedRaster(`${name} is compressed in a way that cannot be read here (kind ${packed}).`)
    const [width, height] = [number('band_width'), number('band_height')]
    const [blockWidth, blockHeight] = [number('block_width'), number('block_height')]
    if (!(width > 0 && height > 0 && blockWidth > 0 && blockHeight > 0))
      throw new DamagedGeodatabase(`${name} has a band without cells.`)
    // The extent runs between the middles of the outer cells, so one row or column has none.
    const [x0, y0, x1, y1] = [number('eminx'), number('eminy'), number('emaxx'), number('emaxy')]
    const across = width > 1 ? (x1 - x0) / (width - 1) : 0
    const down = height > 1 ? (y1 - y0) / (height - 1) : 0
    const [cellX, cellY] = [across || down || 1, down || across || 1]
    layout ??= {
      width,
      height,
      bands: own.length,
      pixel,
      compression,
      left: x0 - cellX / 2,
      top: y1 + cellY / 2,
      cellX,
      cellY,
      pyramids: (number('band_flags') >>> 16) & 0xff,
      system: typeof row.srid === 'number' ? row.srid : null,
    }
    return {
      id,
      width,
      height,
      blockWidth,
      blockHeight,
      column: Math.round((x0 - number('block_origin_x')) / cellX),
      row: Math.round((number('block_origin_y') - y1) / cellY),
      pixel,
      compression,
    }
  })
  const [{ width, height, pixel }] = bands
  if (bands.some((b) => b.width !== width || b.height !== height || b.pixel !== pixel))
    throw new UnsupportedRaster(`${name} has bands of different sizes or pixel types, which cannot be read here.`)
  return { layout: layout!, bands }
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

type Block = { cells: Uint8Array | Uint8ClampedArray; mask: Uint8Array | null }
async function unpack(data: Uint8Array, band: Band, name: string): Promise<Block> {
  const count = band.blockWidth * band.blockHeight
  const [size, bitmap] = [Math.ceil((count * BITS[band.pixel]) / 8), Math.ceil(count / 8)]
  if (band.compression === 'None' || band.compression === 'LZ77') {
    const all = band.compression === 'None' ? data : await inflate(data)
    if (all.length < size) throw new DamagedGeodatabase(`A block of ${name} ends before its cells do.`)
    return {
      cells: all.subarray(0, size),
      mask: all.length >= size + bitmap ? all.subarray(size, size + bitmap) : null,
    }
  }
  if (BITS[band.pixel] !== 8)
    throw new UnsupportedRaster(`${name} is a ${band.compression} raster of ${BITS[band.pixel]} bits to a cell. Only 8 bits can be read here.`) // prettier-ignore
  // One byte before a picture alone. With a mask, the picture's length follows it, and the mask comes after the picture.
  let [image, mask]: [Uint8Array, Uint8Array | null] = [data.subarray(1), null]
  if (data[0] > 1) {
    const length = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, true)
    if (5 + length > data.length) throw new DamagedGeodatabase(`A block of ${name} ends before its picture does.`)
    image = data.subarray(5, 5 + length)
    if (data.length > 5 + length) mask = await inflate(data.subarray(5 + length))
  }
  const picture = band.compression === 'JPEG' ? decodeJpeg(image) : decodeJpeg2000(image)
  if (picture.width !== band.blockWidth || picture.height !== band.blockHeight)
    throw new DamagedGeodatabase(`A block of ${name} is not the size it should be.`)
  return { cells: picture.values, mask: mask && mask.length >= bitmap ? mask : null }
}

/** Puts the part of a block that lies in the raster in its place. */
function place(block: Block, band: Band, x0: number, y0: number, width: number, height: number, into: Placed) {
  const { cells, mask } = block
  const { blockWidth, blockHeight, pixel } = band
  const { values, known } = into
  const view = new DataView(cells.buffer, cells.byteOffset, cells.byteLength)
  const bits = BITS[pixel]
  const at: (i: number) => number =
    pixel === 'U8' ? (i) => cells[i]
    : pixel === 'S8' ? (i) => view.getInt8(i)
    : pixel === 'U16' ? (i) => view.getUint16(i * 2)
    : pixel === 'S16' ? (i) => view.getInt16(i * 2)
    : pixel === 'U32' ? (i) => view.getUint32(i * 4)
    : pixel === 'S32' ? (i) => view.getInt32(i * 4)
    : pixel === 'F32' ? (i) => view.getFloat32(i * 4)
    : pixel === 'F64' ? (i) => view.getFloat64(i * 8)
    : (i) => (cells[(i * bits) >> 3] >> (8 - bits - ((i * bits) & 7))) & ((1 << bits) - 1) // prettier-ignore
  const none = pixel === 'F32' ? NO_F32 : pixel === 'F64' ? NO_F64 : null
  for (let r = Math.max(0, -y0); r < blockHeight && y0 + r < height; r++)
    for (let c = Math.max(0, -x0); c < blockWidth && x0 + c < width; c++) {
      const i = r * blockWidth + c
      if (mask && !(mask[i >> 3] & (128 >> (i & 7)))) continue
      const value = at(i)
      // Not a number, or ArcGIS's own mark for none.
      if (none !== null && !(Math.abs(value) < none)) continue
      const to = (y0 + r) * width + x0 + c
      values[to] = value
      known[to] = 1
    }
}
type Placed = { values: RasterCells; known: Uint8Array }

/** Blocks held at once: rows of a table are found many at a time, and each of these can be half a megabyte. */
const HELD = 64

export async function readCells(
  blocks: Table,
  { bands }: RasterBands,
  name: string,
  { chosen, level = 0, signal, onProgress }: { chosen?: number[]; level?: number; signal?: AbortSignal; onProgress?: (blocks: number, total: number) => void }, // prettier-ignore
): Promise<RasterRead> {
  const wanted = (chosen ?? bands.map((_, i) => i + 1)).map((number) => {
    const band = bands[number - 1]
    if (!band) throw new Error(`${name} has no band ${number}.`)
    return band
  })
  const scale = 2 ** level
  const width = Math.ceil(wanted[0].width / scale)
  const height = Math.ceil(wanted[0].height / scale)
  const out = new Map<number, Placed>()
  for (const { id, pixel } of wanted) {
    const values = cellsOf(pixel, width * height)
    if (pixel[0] === 'F') values.fill(NaN)
    out.set(id, { values, known: new Uint8Array(width * height) })
  }
  let seen = 0
  for await (const rows of blocks.rows(signal, HELD)) {
    for (const { row } of rows) {
      let data: Uint8Array | null = null
      const at = blocks.values(row, (f) => /^(rasterband_id|rrd_factor|row_nbr|col_nbr)$/.test(f.name), undefined, (bytes) => (data = bytes))! // prettier-ignore
      const band = wanted.find(({ id }) => id === at.rasterband_id)
      // An empty block has no cells with a value, as one that is left out has none.
      if (!band || at.rrd_factor !== level || !(data as Uint8Array | null)?.length) continue
      const x0 = Number(at.col_nbr) * band.blockWidth - Math.floor(band.column / scale)
      const y0 = Number(at.row_nbr) * band.blockHeight - Math.floor(band.row / scale)
      if (x0 >= width || y0 >= height || x0 + band.blockWidth <= 0 || y0 + band.blockHeight <= 0) continue
      place(await unpack(data!, band, name), band, x0, y0, width, height, out.get(band.id)!)
    }
    seen += rows.length
    signal?.throwIfAborted()
    onProgress?.(seen, blocks.rowCount)
  }
  return {
    width,
    height,
    bands: wanted.map(({ id }) => {
      const { values, known } = out.get(id)!
      return { values, known: known.includes(0) ? known : null }
    }),
  }
}
