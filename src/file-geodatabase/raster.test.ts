import { zlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { openGeoTiff } from '../qgis/geotiff'
import { createVectorFiles, detectDatasets } from '../vector-files'
import { blobSource, FileGeodatabase } from './index'
import { decodeJpeg } from './jpeg'
import { decodeJpeg2000 } from './jpeg2000'
import { bytes, field, guidBytes, objectId, table, text } from './tables.test.helper'

const DATASET = '{5ED667A3-9CA9-44A2-8029-D95BF23704B9}'
const MOSAIC = '{F8413DCB-2248-4935-BFE9-315F397E5110}'
const UTM =
  'PROJCS["NAD_1983_UTM_Zone_10N",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["Central_Meridian",-123.0],PARAMETER["Scale_Factor",0.9996],UNIT["Meter",1.0]]'

const whole = (name: string) => field(name, 1, 4, false)
const real = (name: string) => field(name, 3, 8, false)
const WHOLE = ['raster_id', 'sequence_nbr', 'band_flags', 'band_width', 'band_height', 'band_types', 'block_width', 'block_height'] // prettier-ignore
const REAL = ['block_origin_x', 'block_origin_y', 'eminx', 'eminy', 'emaxx', 'emaxy']

type Block = { band?: number; level?: number; row: number; column: number; data: number[] | Uint8Array }
type Made = {
  types: number
  bands?: number
  width: number
  height: number
  block?: number
  /** Cells between the first block and the raster, across and down. */
  offset?: [number, number]
  levels?: number
  blocks: Block[]
  values?: [value: number, count: number, name: string][]
  type?: string
  /** What the list of items says of it. */
  definition?: string
}
/** A geodatabase with one raster, `Slope`, of 10 m cells whose outer corner is 500 000, 6 000 000. */
function geodatabase({
  types,
  bands = 1,
  width,
  height,
  block = 8,
  offset = [0, 0],
  levels = 0,
  blocks,
  values,
  type = DATASET,
  definition = '',
}: Made) {
  // prettier-ignore
  const names = ['GDB_SystemCatalog', 'GDB_Items', 'Slope', 'fras_bnd_Slope', 'fras_blk_SLOPE', 'VAT_Slope']
  const catalog = table(0, [objectId(), text('Name')], names.map((n, i) => ({ id: i + 1, body: bytes().u8(0).text(n) }))) // prettier-ignore
  const items = table(0, [objectId(), bytes().short('Type').short('').u8(10, 38, 0), text('Name'), text('Definition')], [
    { id: 1, body: bytes().u8(0).bytes(guidBytes(type)).text('Slope').text(definition) },
  ]) // prettier-ignore
  const raster = bytes()
    .short('RASTER')
    .short('')
    .u8(9, 0, 1)
    .short('')
    .i16(UTM.length * 2)
    .wide(UTM)
    .u8(0, 1)
  const [x, y] = [500_005, 5_999_995]
  const bnd = Array.from({ length: bands }, (_, i) => {
    const body = bytes()
    // Listed last first, to check that the number says the order.
    for (const v of [1, bands - i, levels << 16, width, height, types, block, block]) body.i32(v)
    body.f64(x - offset[0] * 10, y + offset[1] * 10, x, y - (height - 1) * 10, x + (width - 1) * 10, y)
    return { id: bands - i, body }
  })
  const blk = blocks.map(({ band = 1, level = 0, row, column, data }, i) => {
    const body = bytes().u8(0).i32(band).i32(level).i32(row).i32(column).varuint(data.length)
    return { id: i + 1, body: body.u8(...data) }
  })
  const tables = [
    catalog,
    items,
    table(0, [objectId(), raster], [{ id: 1, body: bytes().u8(0).i32(1) }]),
    table(0, [objectId(), ...WHOLE.map(whole), ...REAL.map(real)], bnd.reverse()),
    table(0, [objectId(), ...['rasterband_id', 'rrd_factor', 'row_nbr', 'col_nbr'].map(whole), bytes().short('block_data').short('').u8(8, 0, 1)], blk), // prettier-ignore
    ...(values
      ? [table(0, [objectId(), whole('VALUE'), real('COUNT'), text('Kind')], values.map(([value, count, name], i) => ({ id: i + 1, body: bytes().u8(0).i32(value).f64(count).text(name) })))] // prettier-ignore
      : []),
  ]
  const files = new Map<string, Blob>()
  tables.forEach(({ data, index }, i) => {
    files.set(`a0000000${i + 1}.gdbtable`, new Blob([data]))
    files.set(`a0000000${i + 1}.gdbtablx`, new Blob([index]))
  })
  return files
}
const open = (files: Map<string, Blob>) => new FileGeodatabase(new Map([...files].map(([n, b]) => [n, blobSource(b)])))

/** `band_types`: bits to a cell, plain / signed / floating, and how it is packed. */
const types = (bits: number, kind: 0 | 1 | 2, packed = 0) => (bits << 19) | (kind << 16) | (packed << 8)
const cells = (count: number, of: (i: number) => number) => Array.from({ length: count }, (_, i) => of(i))
const big = (values: number[], write: (view: DataView, at: number, value: number) => void, size: number) => {
  const view = new DataView(new ArrayBuffer(values.length * size))
  values.forEach((v, i) => write(view, i * size, v))
  return [...new Uint8Array(view.buffer)]
}
/** A bit for each cell, the first the highest: 1 where it has a value. */
const mask = (known: boolean[]) =>
  cells(known.length / 8, (b) => known.slice(b * 8, b * 8 + 8).reduce((byte, on) => byte * 2 + (on ? 1 : 0), 0))
const f32 = (d: DataView, at: number, v: number) => d.setFloat32(at, v)
const s16 = (d: DataView, at: number, v: number) => d.setInt16(at, v)

describe('rasters of a File Geodatabase', () => {
  it('takes the system from the list of items where the raster’s own table is compressed', async () => {
    const files = geodatabase({ types: types(16, 1), width: 8, height: 8, blocks: [{ row: 0, column: 0, data: cells(128, () => 0) }], definition: `<DERasterDataset><SpatialReference xsi:type='typens:ProjectedCoordinateSystem'><WKT>${UTM.replace(/"/g, '&quot;')}</WKT><WKID>26910</WKID></SpatialReference></DERasterDataset>` }) // prettier-ignore
    files.delete('a00000003.gdbtable')
    expect(await open(files).raster('Slope')).toMatchObject({ width: 8, wkid: 26910, wkt: UTM })
  })
  it('says that an attribute table is compressed', async () => {
    const files = geodatabase({ types: types(16, 1), width: 8, height: 8, blocks: [{ row: 0, column: 0, data: cells(128, () => 0) }], values: [[0, 1, 'Water']] }) // prettier-ignore
    for (const name of ['a00000006.gdbtable', 'a00000006.gdbtablx']) files.delete(name)
    expect(await open(files).raster('Slope')).toMatchObject({ values: null })
    expect((await open(files).raster('Slope')).valuesUnread).toBeUndefined()
    files.set('a00000006.gdbtable.cdf', new Blob([]))
    expect((await open(files).raster('Slope')).valuesUnread).toBe('This table is compressed. Uncompress the geodatabase in ArcGIS Pro first.')
  }) // prettier-ignore
  it('reads cells across blocks, with their place, system and attribute table', async () => {
    // 10 by 9 cells in blocks of 8: the value is 100 x row + column.
    const block = (row: number, column: number) => ({
      row,
      column,
      data: big(cells(64, (i) => (row * 8 + (i >> 3)) * 100 + column * 8 + (i & 7)), s16, 2), // prettier-ignore
    })
    const gdb = open(
      geodatabase({ types: types(16, 1), width: 10, height: 9, levels: 3, values: [[0, 1, 'Water'], [1, 2, 'Forest']], blocks: [block(1, 1), block(0, 0), block(0, 1)] }), // prettier-ignore
    )
    expect(await gdb.layerNames()).toEqual([])
    const raster = await gdb.raster('Slope')
    expect(raster).toMatchObject({ width: 10, height: 9, bands: 1, pixel: 'S16', compression: 'None', pyramids: 3, wkid: 26910, wkt: UTM }) // prettier-ignore
    expect([raster.left, raster.top, raster.cellX, raster.cellY]).toEqual([500_000, 6_000_000, 10, 10])
    expect(raster.values?.rows[1]).toEqual({ value: 1, count: 2, names: { Kind: 'Forest' } })
    const { bands } = await gdb.readRaster('Slope')
    expect(bands[0].values).toBeInstanceOf(Int16Array)
    expect([0, 7, 8, 9, 10, 79].map((i) => bands[0].values[i])).toEqual([0, 7, 8, 9, 100, 709])
    // The block that would hold the last row's first cells is left out: they have no value.
    expect([...bands[0].known!.slice(80)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 1])
    expect(bands[0].values[89]).toBe(809)
  })

  it('unpacks LZ77 and leaves out the cells the bits after it say have no value', async () => {
    const known = cells(64, (i) => i).map((i) => i !== 1 && i !== 62)
    const values = cells(64, (i) => (i === 5 ? 3.4e38 : i / 4))
    const data = zlibSync(Uint8Array.from([...big(values, f32, 4), ...mask(known)]))
    const gdb = open(geodatabase({ types: types(32, 2, 4), width: 8, height: 8, blocks: [{ row: 0, column: 0, data }] })) // prettier-ignore
    const [band] = (await gdb.readRaster('Slope')).bands
    expect((await gdb.raster('Slope')).compression).toBe('LZ77')
    // 5 holds ArcGIS's own mark for no value.
    expect([0, 1, 5, 8, 62, 63].map((i) => band.values[i])).toEqual([0, NaN, NaN, 2, NaN, 63 / 4])
    expect([...band.known!].filter((on) => !on)).toHaveLength(3)
  })

  it('reads packed cells, bands in their order, and a raster that has grown up and to the left', async () => {
    // Four bits to a cell, highest first; block -1, -1 holds cells from -8.
    const data = cells(32, (i) => ((i % 16) << 4) | ((i + 1) % 16))
    const blocks = [
      { band: 1, row: -1, column: -1, data },
      { band: 2, row: -1, column: -1, data: data.map(() => 0x77) },
      { band: 2, level: 1, row: -1, column: -1, data: data.map(() => 0x11) },
    ]
    const gdb = open(geodatabase({ types: types(4, 0), bands: 2, width: 3, height: 2, offset: [-6, -1], levels: 1, blocks })) // prettier-ignore
    const both = await gdb.readRaster('Slope')
    // Row 7 of the block from its column 2; the raster's second row is in a block that is not there.
    expect([...both.bands[0].values]).toEqual([13, 14, 14, 0, 0, 0])
    expect([...both.bands[0].known!]).toEqual([1, 1, 1, 0, 0, 0])
    const second = await gdb.readRaster('Slope', { bands: [2] })
    expect([...second.bands[0].values.slice(0, 2)]).toEqual([7, 7])
    const small = await gdb.readRaster('Slope', { bands: [2], level: 1 })
    expect([small.width, small.height, small.bands[0].values[0]]).toEqual([2, 1, 1])
    await expect(gdb.readRaster('Slope', { level: 2 })).rejects.toThrow('1 pyramid levels')
    await expect(gdb.readRaster('Slope', { bands: [3] })).rejects.toThrow('no band 3')
  })

  it('names what it cannot read', async () => {
    const small = { width: 8, height: 8, blocks: [{ row: 0, column: 0, data: [] as number[] }] }
    await expect(open(geodatabase({ ...small, types: types(8, 0), type: MOSAIC })).raster('Slope')).rejects.toThrow('Slope is a mosaic dataset') // prettier-ignore
    await expect(open(geodatabase({ ...small, types: types(8, 0, 20) })).raster('Slope')).rejects.toThrow('kind 20')
    await expect(open(geodatabase({ ...small, types: types(8, 2) })).raster('Slope')).rejects.toThrow('8 bits, kind 2')
    const wide = geodatabase({ ...small, types: types(16, 0, 8), blocks: [{ row: 0, column: 0, data: [1, 2] }] })
    await expect(open(wide).readRaster('Slope')).rejects.toThrow('a JPEG raster of 16 bits')
    const lost = geodatabase({ ...small, types: types(8, 0) })
    lost.delete('a00000004.gdbtable')
    await expect(open(lost).raster('Slope')).rejects.toThrow('not all here')
  })

  it('hands one over as a GeoTIFF, with a value for no data that no cell has', async () => {
    const known = cells(64, (i) => i).map((i) => i !== 3)
    const values = cells(64, (i) => (i === 0 ? 255 : i))
    const files = geodatabase({ types: types(8, 0), width: 8, height: 8, blocks: [{ row: 0, column: 0, data: [...values, ...mask(known)] }] }) // prettier-ignore
    const picked = [...files].map(([name, blob]) => ({ path: 'dem.gdb/' + name, file: new File([blob], name) }))
    const [dataset] = detectDatasets(picked, 'r')
    const gis = createVectorFiles(() => Promise.reject(new Error('GDAL was loaded')))
    expect(await gis.listRasters(dataset)).toEqual(['Slope'])
    expect((await gis.describeRaster(dataset, 'Slope')).pixel).toBe('U8')
    const tiff = await openGeoTiff((await gis.rasterGeoTiff(dataset, 'Slope')).tiff)
    expect(tiff).toMatchObject({ crs: 'EPSG:26910', extent: [500_000, 5_999_920, 500_080, 6_000_000] })
    expect(tiff.bands).toMatchObject([{ type: 'uint8', nodata: 254 }])
    expect([...(await tiff.read(1, 0, 0, 5, 1))]).toEqual([255, 1, 2, 254, 4])
  })
})

/** 16 by 16 cells, made for this test with OpenJPEG and libjpeg; some rows of what they read back. */
const JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUDBAQEAwUEBAQFBQUGBwwIBwcHBw8LCwkMEQ8SEhEPERETFhwXExQaFRERGCEYGh0d' +
  'Hx8fExciJCIeJBweHx7/wAALCAAQABABAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUF' +
  'BAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVW' +
  'V1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi' +
  '4+Tl5ufo6erx8vP09fb3+Pn6/90ABAAC/9oACAEBAAA/APcvBOh/8UmAE/5Z8ce3FfNvxp0T/ifkhP4sdPy/wr//0PrLwtYpB4eg' +
  'hZQCyc8dK+evjVon/E/bKdWOePz/AMa//9k='
const EXACT =
  '/0//UQApAAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAABBwEB/1IADAAAAAEAAgQEAAH/XAAKQEBISFBISFD/ZAAl' +
  'AAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjD/kAAKAAAAAADBAAH/k9+AmBkb5fMoue/TVRHLQcRE1mkUr5/B846D' +
  '5xMB8goC0EAAEeS4izWngGn/fwQSA/5a5DPDvQcFWFmcAk/8h8fA+RPA+RDAfIhAFDfaT/O0jT93nK3K95GdwHffWGz7nE5NOC8W' +
  'End1aWFka7/kDq8fPbImUbs+3LYnc6A6CW0+niBk0xe8Pwsnp1+WVqDI8fV3XThwfqS0l4sUlKv0Dm12ClVwMrOuSZh3gApx1vAH' +
  'pl+f/9k='
const LOSSY =
  '/0//UQApAAAAAAAQAAAAEAAAAAAAAAAAAAAAEAAAABAAAAAAAAAAAAABBwEB/1IADAACAAIAAQAAAAD/XAALQkgkV9NX01di/2QA' +
  'JQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS4w/5AACgAAAAAAQAAB/5Pnw3o3hfCgGQn+0XqyA6ympYGFDoDVhwIU' +
  'DZgeoPBYfBfAMPnpN+ctyizSZ7I8omSAgP/Z'
const ROWS = {
  jpeg: [
    [117, 154, 173, 190, 205, 202, 194, 184, 154, 147, 104, 80, 66, 46, 48, 49],
    [163, 198, 216, 232, 247, 245, 239, 229, 201, 177, 154, 123, 109, 96, 78, 96],
    [219, 238, 254, 255, 254, 255, 255, 252, 253, 228, 196, 181, 151, 134, 145, 131],
  ],
  exact: [
    [120, 153, 172, 197, 203, 201, 201, 182, 157, 139, 108, 79, 66, 48, 50, 49],
    [165, 198, 217, 231, 248, 246, 235, 227, 202, 173, 153, 124, 111, 93, 84, 94],
    [218, 240, 255, 255, 255, 255, 255, 255, 255, 226, 195, 177, 153, 135, 137, 136],
  ],
  lossy: [
    [120, 149, 188, 197, 200, 205, 203, 191, 171, 134, 99, 81, 70, 60, 54, 52],
    [172, 191, 218, 234, 245, 249, 246, 228, 204, 180, 156, 131, 109, 96, 88, 86],
    [217, 233, 252, 253, 250, 250, 250, 254, 252, 229, 200, 172, 148, 135, 129, 127],
  ],
}
const decoded = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const rows = (values: ArrayLike<number>) => [0, 7, 15].map((r) => cells(16, (c) => values[r * 16 + c]))
const furthest = (a: number[][], b: number[][]) => Math.max(...a.flatMap((r, i) => r.map((v, k) => Math.abs(v - b[i][k])))) // prettier-ignore

describe('blocks packed as pictures', () => {
  it('reads baseline JPEG, restarts included, to within 1 of libjpeg', () => {
    const { width, height, values } = decodeJpeg(decoded(JPEG))
    expect([width, height]).toEqual([16, 16])
    expect(furthest(rows(values), ROWS.jpeg)).toBeLessThanOrEqual(1)
  })
  it('reads JPEG 2000 exactly with the whole-number wavelet, and to within 1 with the other', () => {
    expect(rows(decodeJpeg2000(decoded(EXACT)).values)).toEqual(ROWS.exact)
    expect(furthest(rows(decodeJpeg2000(decoded(LOSSY)).values), ROWS.lossy)).toBeLessThanOrEqual(1)
  })
  it('says when one is damaged or of another kind', () => {
    expect(() => decodeJpeg(decoded(EXACT))).toThrow('damaged')
    expect(() => decodeJpeg2000(decoded(JPEG))).toThrow('damaged')
    const progressive = decoded(JPEG)
    progressive[progressive.findIndex((v, i) => v === 0xff && progressive[i + 1] === 0xc0) + 1] = 0xc2
    expect(() => decodeJpeg(progressive)).toThrow('only baseline')
  })
  it('reads them in a raster, with the bits for no value after the picture', async () => {
    const image = decoded(EXACT)
    const known = cells(256, (i) => i).map((i) => i !== 1)
    const data = bytes().u8(0xff).u32(image.length).u8(...image).u8(...zlibSync(Uint8Array.from(mask(known)))).out // prettier-ignore
    const blocks: Block[] = [
      { row: 0, column: 0, data },
      { row: 0, column: 1, data: [0, ...image] },
    ]
    const gdb = open(geodatabase({ types: types(8, 0, 12), width: 32, height: 16, block: 16, blocks }))
    const [band] = (await gdb.readRaster('Slope')).bands
    expect([...band.values.slice(0, 3), ...band.values.slice(16, 19)]).toEqual([120, 0, 172, 120, 153, 172])
    expect([...band.known!].filter((on) => !on)).toHaveLength(1)
  })
})
