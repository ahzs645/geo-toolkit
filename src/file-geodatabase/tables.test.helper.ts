/** Writes small geodatabase tables for tests: just enough of the format to check the reader against known answers. */
/** Writes little-endian values. */
export class Bytes {
  out: number[] = []
  add(size: number, write: (view: DataView) => void) {
    const view = new DataView(new ArrayBuffer(size))
    write(view)
    this.out.push(...new Uint8Array(view.buffer))
    return this
  }
  u8 = (...v: number[]) => (this.out.push(...v), this)
  i16 = (v: number) => this.add(2, (d) => d.setInt16(0, v, true))
  i32 = (v: number) => this.add(4, (d) => d.setInt32(0, v, true))
  u32 = (v: number) => this.add(4, (d) => d.setUint32(0, v, true))
  i64 = (v: number | bigint) => this.add(8, (d) => d.setBigInt64(0, BigInt(v), true))
  f32 = (v: number) => this.add(4, (d) => d.setFloat32(0, v, true))
  f64 = (...v: number[]) => (v.forEach((n) => this.add(8, (d) => d.setFloat64(0, n, true))), this)
  bytes = (v: Bytes) => (this.out.push(...v.out), this)
  short = (text: string) => this.u8(text.length).wide(text)
  wide = (text: string) => ([...text].forEach((c) => this.i16(c.charCodeAt(0))), this)
  varuint(v: number) {
    while (v > 127) {
      this.out.push((v % 128) | 128)
      v = Math.floor(v / 128)
    }
    return this.u8(v)
  }
  varint(v: number) {
    const [sign, size] = [v < 0 ? 64 : 0, Math.abs(v)]
    if (size < 64) return this.u8(sign | size)
    this.u8(128 | sign | (size % 64))
    return this.varuint(Math.floor(size / 64))
  }
  text = (v: string) => {
    const utf8 = [...new TextEncoder().encode(v)]
    return this.varuint(utf8.length).u8(...utf8)
  }
}
export const bytes = () => new Bytes()

export const field = (name: string, type: number, width: number, nullable = true) =>
  bytes()
    .short(name)
    .short('')
    .u8(type, width, nullable ? 1 : 0, 0)
export const text = (name: string, alias = '') => bytes().short(name).short(alias).u8(4).i32(255).u8(1, 0)
export const objectId = () => bytes().short('OBJECTID').short('').u8(6, 4, 2)
export type Row = { id: number; body: Bytes; deleted?: boolean }
/** A table and its index: version 3 with a map of the blocks present, or version 4 with 64-bit ids. */
export function table(kind: number, fields: Bytes[], rows: Row[], version = 3) {
  const header = bytes().i32(4).u32((0x100 | kind) >>> 0).i16(fields.length) // prettier-ignore
  fields.forEach((f) => header.bytes(f))
  const data = bytes().i32(version).i32(rows.length).i32(0).i32(0).i64(rows.length).i64(0).i64(40)
  data.i32(header.out.length).bytes(header)
  const at = new Map<number, number>()
  for (const { id, body, deleted } of rows) {
    at.set(id, data.out.length)
    data.i32(deleted ? -body.out.length : body.out.length).bytes(body)
  }
  const blocks = [...new Set(rows.map(({ id }) => Math.floor((id - 1) / 1024)))].sort((a, b) => a - b)
  const last = Math.max(...rows.map(({ id }) => id))
  const index = bytes().i32(version).i32(blocks.length).i32(version === 3 ? last : 0).i32(5) // prettier-ignore
  for (const block of blocks)
    for (let i = 1; i <= 1024; i++) {
      const offset = at.get(block * 1024 + i) ?? 0
      index.u32(offset).u8(0)
    }
  const mark = (list: number[], size: number) => {
    const map = new Array<number>(size).fill(0)
    for (const bit of list) map[bit >> 3] |= 1 << (bit & 7)
    return map
  }
  if (version === 3) {
    const total = Math.floor((last - 1) / 1024) + 1
    index
      .i32(1)
      .i32(total)
      .i32(blocks.length)
      .i32(0)
      .u8(...mark(blocks, Math.ceil(total / 8)))
  } else {
    const stretches = [...new Set(blocks.map((b) => Math.floor(b / 8192)))]
    const map = bytes().u8(...new Array<number>(22).fill(0))
    const area = new Array<number>(32768).fill(0)
    stretches.forEach((s, i) =>
      mark(
        blocks.filter((b) => Math.floor(b / 8192) === s).map((b) => b % 8192),
        1024,
      ).forEach((v, k) => (area[i * 1024 + k] = v)),
    )
    for (let i = 0; i < area.length; i += 1024) map.u8(...area.slice(i, i + 1024))
    map.i32(stretches.length)
    stretches.forEach((s) => map.i64(s).i64(0).i64(0).i64(0))
    map.u8(...new Array<number>(16).fill(0))
    index.i64(last).i32(map.out.length).bytes(map)
  }
  return { data: new Uint8Array(data.out), index: new Uint8Array(index.out) }
}

export const guidBytes = (guid: string) => {
  const h = guid.replace(/[{}-]/g, '').match(/../g)!.map((v) => parseInt(v, 16)) // prettier-ignore
  return bytes().u8(h[3], h[2], h[1], h[0], h[5], h[4], h[7], h[6], ...h.slice(8))
}
