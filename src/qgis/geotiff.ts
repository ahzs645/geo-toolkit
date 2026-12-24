/**
 * GeoTIFFs in the browser: grids and pictures in strips or tiles, plain, LZW, Deflate or PackBits, of any whole or
 * floating type, classic or BigTIFF. Blocks are unpacked as they are asked for.
 */
export type RasterBand = { type: string; nodata: number | null; scale: number; offset: number; name?: string }
export type Raster = {
  width: number
  height: number
  /** Left, bottom, right, top in the raster's own coordinates. */
  extent: [number, number, number, number]
  crs: string | null
  /** False when the file doesn't say where it is. */
  placed: boolean
  bands: RasterBand[]
  /** The cells of a window of one band (counted from 1), row by row from the top. */
  read(band: number, x: number, y: number, w: number, h: number): Promise<Float64Array>
}

const SIZES: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4, 16: 8, 17: 8, 18: 8 } // prettier-ignore

async function inflated(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export function unpackLzw(data: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size)
  // Each code is the text of another code and one more byte.
  const [before, last, long] = [new Uint16Array(4097), new Uint8Array(4097), new Uint16Array(4097)]
  for (let i = 0; i < 256; i++) [last[i], long[i]] = [i, 1]
  let [at, next, bits, held, have, old] = [0, 258, 9, 0, 0, -1]
  const first = (code: number) => {
    while (long[code] > 1) code = before[code]
    return last[code]
  }
  for (let i = 0; at < size; ) {
    while (have < bits && i < data.length) {
      held = ((held << 8) | data[i++]) & 0xffffff
      have += 8
    }
    if (have < bits) break
    const code = (held >> (have - bits)) & ((1 << bits) - 1)
    have -= bits
    if (code === 257) break
    if (code === 256) {
      ;[next, bits, old] = [258, 9, -1]
      continue
    }
    if (old >= 0 && next < 4097) {
      before[next] = old
      last[next] = first(code < next ? code : old)
      long[next] = long[old] + 1
      next++
    }
    if (code >= next) throw new Error('The TIFF’s LZW data is damaged')
    for (let c = code, k = at + long[code] - 1; k >= at; k--, c = before[c]) if (k < size) out[k] = last[c]
    at += long[code]
    old = code
    // TIFF widens its codes one entry early.
    bits = next >= 2047 ? 12 : next >= 1023 ? 11 : next >= 511 ? 10 : 9
  }
  return out
}

function unpackBits(data: Uint8Array, size: number) {
  const out = new Uint8Array(size)
  for (let i = 0, at = 0; i < data.length && at < size; ) {
    const n = (data[i++] << 24) >> 24
    if (n >= 0) {
      out.set(data.subarray(i, i + Math.min(n + 1, size - at)), at)
      i += n + 1
      at += n + 1
    } else if (n !== -128) {
      out.fill(data[i++], at, at + 1 - n)
      at += 1 - n
    }
  }
  return out
}

export async function openGeoTiff(bytes: Uint8Array): Promise<Raster> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const order = view.getUint16(0)
  if (order !== 0x4949 && order !== 0x4d4d) throw new Error('This is not a TIFF file')
  const little = order === 0x4949
  const kind = view.getUint16(2, little)
  if (kind !== 42 && kind !== 43) throw new Error('This is not a TIFF file')
  const big = kind === 43
  const whole = (at: number) => Number(view.getBigUint64(at, little))
  const start = big ? whole(8) : view.getUint32(4, little)
  const count = big ? whole(start) : view.getUint16(start, little)
  const [head, entry, inline] = big ? [8, 20, 8] : [2, 12, 4]
  const tags = new Map<number, { type: number; n: number; at: number }>()
  for (let i = 0; i < count; i++) {
    const at = start + head + i * entry
    const type = view.getUint16(at + 2, little)
    const n = big ? whole(at + 4) : view.getUint32(at + 4, little)
    const value = at + (big ? 12 : 8)
    const far = n * (SIZES[type] ?? 1) > inline
    tags.set(view.getUint16(at, little), {
      type,
      n,
      at: far ? (big ? whole(value) : view.getUint32(value, little)) : value,
    })
  }
  const numbers = (tag: number): number[] | null => {
    const t = tags.get(tag)
    if (!t) return null
    const get: Record<number, (at: number) => number> = {
      1: (a) => view.getUint8(a), 2: (a) => view.getUint8(a), 3: (a) => view.getUint16(a, little), 4: (a) => view.getUint32(a, little),
      6: (a) => view.getInt8(a), 7: (a) => view.getUint8(a), 8: (a) => view.getInt16(a, little), 9: (a) => view.getInt32(a, little),
      5: (a) => view.getUint32(a, little) / view.getUint32(a + 4, little), 11: (a) => view.getFloat32(a, little), 12: (a) => view.getFloat64(a, little),
      13: (a) => view.getUint32(a, little), 16: whole, 18: whole,
    } // prettier-ignore
    return Array.from({ length: t.n }, (_, i) => get[t.type](t.at + i * SIZES[t.type]))
  }
  const text = (tag: number) => {
    const t = tags.get(tag)
    return t ? new TextDecoder().decode(bytes.subarray(t.at, t.at + t.n)).replace(/\0.*$/s, '') : null
  }
  const one = (tag: number, none: number) => numbers(tag)?.[0] ?? none

  const [width, height] = [one(256, 0), one(257, 0)]
  const samples = one(277, 1)
  const bits = one(258, 1)
  const format = one(339, 1)
  const compression = one(259, 1)
  const predictor = one(317, 1)
  const separate = one(284, 1) === 2
  if (![8, 16, 32, 64].includes(bits)) throw new Error(`This TIFF has ${bits} bits to a cell, which is not read here`)
  if (![1, 5, 8, 32773, 32946].includes(compression))
    throw new Error(`This TIFF's compression (${compression}) is not read here`)
  const tiled = tags.has(322)
  const [bw, bh] = tiled ? [one(322, 0), one(323, 0)] : [width, Math.min(height, one(278, height))]
  const offsets = numbers(tiled ? 324 : 273)!
  const lengths = numbers(tiled ? 325 : 279)!
  const across = Math.ceil(width / bw)
  const down = Math.ceil(height / bh)
  const per = separate ? 1 : samples
  const size = bits / 8
  const type = `${format === 3 ? 'float' : format === 2 ? 'int' : 'uint'}${bits}`
  const Kind = { uint8: Uint8Array, int8: Int8Array, uint16: Uint16Array, int16: Int16Array, uint32: Uint32Array, int32: Int32Array, float32: Float32Array, float64: Float64Array }[type] // prettier-ignore
  if (!Kind) throw new Error(`This TIFF's cells (${type}) are not read here`)

  const kept = new Map<number, ArrayLike<number>>()
  async function block(index: number): Promise<ArrayLike<number>> {
    const old = kept.get(index)
    if (old) return old
    const row = Math.floor((index % (across * down)) / across)
    const rows = tiled ? bh : Math.min(bh, height - row * bh)
    const line = bw * per
    const length = line * rows * size
    if (!lengths[index]) return { length: 0 } // left out: all NoData
    const packed = bytes.subarray(offsets[index], offsets[index] + lengths[index])
    let raw = compression === 1 ? packed.slice() : compression === 5 ? unpackLzw(packed, length) : compression === 32773 ? unpackBits(packed, length) : await inflated(packed) // prettier-ignore
    if (raw.length < length) raw = Uint8Array.from({ length }, (_, i) => raw[i] ?? 0)
    if (predictor === 3) {
      const mixed = new Uint8Array(line * size)
      for (let r = 0; r < rows; r++) {
        const at = raw.subarray(r * line * size, (r + 1) * line * size)
        for (let i = per; i < at.length; i++) at[i] = (at[i] + at[i - per]) & 255
        for (let i = 0; i < line; i++)
          for (let b = 0; b < size; b++) mixed[i * size + b] = at[(size - 1 - b) * line + i]
        at.set(mixed)
      }
    } else if (!little && size > 1) for (let i = 0; i < length; i += size) raw.subarray(i, i + size).reverse()
    const cells = new Kind!(raw.buffer as ArrayBuffer, raw.byteOffset, line * rows)
    if (predictor === 2)
      for (let r = 0; r < rows; r++)
        for (let i = r * line + per; i < (r + 1) * line; i++) cells[i] = (cells[i] + cells[i - per]) as never
    kept.set(index, cells)
    if (kept.size * bw * bh * per * size > 128_000_000) kept.delete(kept.keys().next().value!)
    return cells
  }

  // Where it is: a corner and a cell size, or a whole matrix.
  const [scale, tie, matrix] = [numbers(33550), numbers(33922), numbers(34264)]
  const keys = numbers(34735) ?? []
  const key = (id: number) => {
    for (let i = 4; i + 3 < keys.length; i += 4) if (keys[i] === id && keys[i + 1] === 0) return keys[i + 3]
    return 0
  }
  const half = key(1025) === 2 ? 0.5 : 0 // its corner is the middle of the first cell
  let [x0, y0, dx, dy] = [0, height, 1, 1]
  if (scale && tie) {
    ;[dx, dy] = scale
    ;[x0, y0] = [tie[3] - (tie[0] + half) * dx, tie[4] + (tie[1] + half) * dy]
  } else if (matrix) {
    if (Math.abs(matrix[1]) > 1e-12 || Math.abs(matrix[4]) > 1e-12)
      throw new Error('This raster is rotated, which is not read here')
    ;[dx, dy] = [matrix[0], -matrix[5]]
    ;[x0, y0] = [matrix[3] - half * dx, matrix[7] + half * dy]
  }
  const code = [key(3072), key(2048)].find((c) => c > 0 && c < 32767)
  const none = text(42113)
  const nodata = none?.trim() ? Number(none) : null
  const notes = text(42112) ?? ''
  const note = (role: string, band: number, otherwise: number) => {
    const m = [...notes.matchAll(/<Item\b([^>]*)>([^<]*)<\/Item>/g)].find(([, a]) => a.includes(`role="${role}"`) && a.includes(`sample="${band}"`)) // prettier-ignore
    return m ? m[2] : otherwise
  }

  return {
    width,
    height,
    extent: [x0, y0 - dy * height, x0 + dx * width, y0],
    // An unlisted system is in the notes when this toolkit's QGIS layer wrote the file.
    crs: code ? `EPSG:${code}` : (notes.match(/<Item name="CRS">([^<]*)</)?.[1].replace(/&(quot|lt|gt|amp);/g, (_, n: string) => ({ quot: '"', lt: '<', gt: '>', amp: '&' })[n]!) ?? null), // prettier-ignore
    placed: Boolean(scale || matrix),
    bands: Array.from({ length: samples }, (_, b) => {
      const name = note('description', b, 0)
      return { type, nodata, scale: Number(note('scale', b, 1)), offset: Number(note('offset', b, 0)), ...(name ? { name: String(name) } : {}) } // prettier-ignore
    }),
    async read(band, x, y, w, h) {
      const out = new Float64Array(w * h).fill(nodata ?? NaN)
      for (let by = Math.floor(y / bh); by * bh < y + h && by < down; by++)
        for (let bx = Math.floor(x / bw); bx * bw < x + w && bx < across; bx++) {
          const cells = await block((separate ? (band - 1) * across * down : 0) + by * across + bx)
          if (!cells.length) continue
          const [left, right] = [Math.max(x, bx * bw), Math.min(x + w, (bx + 1) * bw, width)]
          for (let r = Math.max(y, by * bh); r < Math.min(y + h, (by + 1) * bh, height); r++)
            for (let c = left; c < right; c++)
              out[(r - y) * w + c - x] = cells[((r - by * bh) * bw + c - bx * bw) * per + (separate ? 0 : band - 1)]
        }
      return out
    },
  }
}
