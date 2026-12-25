import { type ByteSource, Cursor, DamagedGeodatabase } from './bytes.js'
import type { Box, Grid } from './geometry.js'

export type FieldType =
  | 'int16' | 'int32' | 'int64' | 'float32' | 'float64' | 'string' | 'datetime' | 'date' | 'time' | 'datetimeoffset'
  | 'objectid' | 'geometry' | 'binary' | 'raster' | 'guid' | 'globalid' | 'xml' // prettier-ignore
const FIELD_TYPES: FieldType[] = [
  'int16', 'int32', 'float32', 'float64', 'string', 'datetime', 'objectid', 'geometry', 'binary', 'raster', 'guid',
  'globalid', 'xml', 'int64', 'date', 'time', 'datetimeoffset',
] // prettier-ignore

export type Field = {
  name: string
  alias: string
  type: FieldType
  nullable: boolean
  /** The most characters a text field takes. */
  length?: number
  /** Where a raster is kept; 1 is a number in the row, the others are bytes. */
  rasterKind?: number
  /** Esri's description of a raster field's coordinate system. */
  wkt?: string | null
}
export type TableGeometry = {
  kind: 'point' | 'multipoint' | 'line' | 'polygon' | 'multipatch' | 'mixed'
  hasZ: boolean
  hasM: boolean
  wkt: string | null
  grid: Grid
  extent: Box | null
}
export type Value = string | number | null

const KINDS: Record<number, TableGeometry['kind']> = { 1: 'point', 2: 'multipoint', 3: 'line', 4: 'polygon', 9: 'multipatch' } // prettier-ignore
const NO_WKT = '{B286C06B-0879-11D2-AACA-00C04FA33C20}'
const BLOCK = 1024
const PAGE = 1 << 20
const PAGES = 48

/** Reads a file in pages and keeps the last few: rows are often scattered, not in the order of their ids. */
class Pages {
  private kept = new Map<number, Uint8Array>()
  constructor(private file: ByteSource) {}

  /** The bytes, if they are at hand. Most rows are, and waiting on a promise for each would be most of the time. */
  peek(offset: number, length: number): { bytes: Uint8Array; at: number } | null {
    const page = Math.floor(offset / PAGE)
    const bytes = this.kept.get(page)
    const at = offset - page * PAGE
    return bytes && at + length <= bytes.length ? { bytes, at } : null
  }

  async load(offset: number, length: number): Promise<{ bytes: Uint8Array; at: number }> {
    if (offset + length > this.file.size) throw new DamagedGeodatabase('A row lies past the end of its table.')
    const page = Math.floor(offset / PAGE)
    const at = offset - page * PAGE
    if (at + length > PAGE) return { bytes: await this.file.read(offset, length), at: 0 }
    const bytes = await this.file.read(page * PAGE, Math.min(PAGE, this.file.size - page * PAGE))
    if (this.kept.size >= PAGES) this.kept.delete(this.kept.keys().next().value!)
    this.kept.set(page, bytes)
    return { bytes, at }
  }
}

/** One table of a geodatabase: its fields, and its rows in object id order. */
export class Table {
  fields: Field[] = []
  geometry: TableGeometry | null = null
  rowCount = 0
  objectIdName = 'OBJECTID'
  private utf8 = true
  private nullable = 0

  private constructor(
    private data: ByteSource,
    private index: ByteSource,
  ) {}

  static async open(data: ByteSource, index: ByteSource): Promise<Table> {
    const table = new Table(data, index)
    await table.readHeader()
    return table
  }

  private async readHeader() {
    const head = new Cursor(await this.data.read(0, 40))
    const version = head.i32()
    if (version !== 3 && version !== 4)
      throw new DamagedGeodatabase(`This table is in an unknown version (${version}).`)
    this.rowCount = head.i32()
    head.skip(8)
    if (version === 4) this.rowCount = head.count64()
    head.at = 32
    const start = head.count64()
    const size = new Cursor(await this.data.read(start, 4)).i32()
    if (size < 10 || start + size > this.data.size) throw new DamagedGeodatabase('This table’s field list is damaged.')
    const from = new Cursor(await this.data.read(start + 4, size))
    from.skip(4)
    const flags = from.u32()
    this.utf8 = (flags & 0x100) !== 0
    const count = from.u16()
    for (let i = 0; i < count; i++) this.readField(from, flags)
    this.nullable = this.fields.filter((f) => f.nullable).length
  }

  private readField(from: Cursor, flags: number) {
    const name = from.utf16(from.u8() * 2)
    const alias = from.utf16(from.u8() * 2)
    const code = from.u8()
    const type = FIELD_TYPES[code]
    if (!type) throw new DamagedGeodatabase(`The field ${name} is of an unknown type (${code}).`)
    const field: Field = { name, alias: alias || name, type, nullable: false }
    if (type === 'objectid') {
      this.objectIdName = name
      from.skip(2)
      this.fields.push(field)
      return
    }
    if (type === 'string') field.length = from.i32()
    else from.skip(1)
    const flag = from.u8()
    field.nullable = (flag & 1) !== 0
    if (type === 'geometry') this.geometry = this.readGeometryField(from, flags)
    else if (type === 'raster') {
      from.skip(from.u8() * 2)
      field.wkt = this.readGrid(from, true).wkt
      field.rasterKind = from.u8()
    } else if (type === 'string') from.skip(from.varuint())
    else if (type !== 'binary' && type !== 'guid' && type !== 'globalid' && type !== 'xml') from.skip(from.u8())
    this.fields.push(field)
  }

  private readGrid(from: Cursor, raster = false) {
    const text = from.utf16(from.u16())
    const wkt = !text || text === NO_WKT ? null : text
    const bits = from.u8()
    const [hasZ, hasM] = [(bits & 2) !== 0, (bits & 4) !== 0]
    if (raster && !bits) return { wkt, hasZ, hasM, grid: { x: 0, y: 0, scale: 1, tolerance: 0 } }
    const grid: Grid = { x: from.f64(), y: from.f64(), scale: from.f64(), tolerance: 0 }
    if (hasM) from.skip(16)
    if (hasZ) {
      grid.z = from.f64()
      grid.zScale = from.f64()
    }
    grid.tolerance = from.f64()
    from.skip((hasM ? 8 : 0) + (hasZ ? 8 : 0))
    return { wkt, hasZ, hasM, grid }
  }

  private readGeometryField(from: Cursor, flags: number): TableGeometry {
    const { wkt, grid } = this.readGrid(from)
    const extent: Box = [from.f64(), from.f64(), from.f64(), from.f64()]
    const [hasZ, hasM] = [flags >>> 31 === 1, ((flags >>> 30) & 1) === 1]
    from.skip((hasZ ? 16 : 0) + (hasM ? 16 : 0))
    from.skip(1)
    from.skip(from.u32() * 8)
    return {
      kind: KINDS[flags & 0xff] ?? 'mixed',
      hasZ,
      hasM,
      wkt,
      grid,
      extent: extent.every(Number.isFinite) ? extent : null,
    }
  }

  /** The blocks of 1024 object ids the index holds, and how many ids there are; missing blocks have no rows. */
  private async readIndex() {
    const head = new Cursor(await this.index.read(0, 16))
    const version = head.i32()
    const present = head.i32()
    const rows = head.i32()
    const width = head.i32()
    if ((version !== 3 && version !== 4) || width < 4 || width > 6 || present < 0)
      throw new DamagedGeodatabase('This table’s row index is damaged.')
    const all = () => Array.from({ length: present }, (_, i) => i)
    const at = 16 + present * BLOCK * width
    if (!present) return { blocks: [], width, last: 0 }
    if (version === 3) {
      const tail = new Cursor(await this.index.read(at, 16))
      const words = tail.i32()
      const total = tail.i32()
      if (!words) return { blocks: all(), width, last: rows }
      return { blocks: bits(await this.index.read(at + 16, Math.ceil(total / 8)), total), width, last: rows }
    }
    const tail = new Cursor(await this.index.read(at, 12))
    const last = tail.count64()
    const size = tail.i32()
    if (!size) return { blocks: all(), width, last }
    // Sparse 64-bit index: bitmaps of 1024 bytes, then a list saying which stretch of ids each one covers.
    const map = await this.index.read(at + 12, size)
    for (let room = 1; ; room++) {
      const stretches = (size - 22 - 32768 * room - 20) / 32
      if (stretches < 1)
        throw new DamagedGeodatabase('This table’s row index is in a layout this reader does not know.')
      if (!Number.isInteger(stretches) || Math.ceil(stretches / 32) !== room) continue
      const list = new Cursor(map, 22 + 32768 * room + 4)
      const blocks: number[] = []
      for (let i = 0; i < stretches; i++) {
        const first = list.count64() * 8192
        list.skip(24)
        const from = 22 + i * 1024
        for (const bit of bits(map.subarray(from, from + 1024), 8192)) blocks.push(first + bit)
      }
      return { blocks, width, last }
    }
  }

  /** Every row's object id and bytes, up to `most` at a time. Deleted rows are not given. */
  async *rows(signal?: AbortSignal, most = 4096): AsyncGenerator<Array<{ id: number; row: Cursor }>> {
    const { blocks, width, last } = await this.readIndex()
    const pages = new Pages(this.data)
    for (let part = 0; part < blocks.length; part += 64) {
      const some = blocks.slice(part, part + 64)
      const index = new Cursor(await this.index.read(16 + part * BLOCK * width, some.length * BLOCK * width))
      let batch: Array<{ id: number; row: Cursor }> = []
      for (const block of some)
        for (let i = 0; i < BLOCK; i++) {
          const low = index.u32()
          const offset = low + (width > 4 ? index.u8() * 2 ** 32 : 0) + (width > 5 ? index.u8() * 2 ** 40 : 0)
          const id = block * BLOCK + i + 1
          if (!offset || id > last) continue
          const head = pages.peek(offset, 4) ?? (await pages.load(offset, 4))
          const { bytes, at } = head
          const size = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)
          // A negative size marks a deleted row.
          if (size < 0) continue
          const body = pages.peek(offset, 4 + size) ?? (await pages.load(offset, 4 + size))
          batch.push({ id, row: new Cursor(body.bytes, body.at + 4, body.at + 4 + size) })
          if (batch.length < most) continue
          yield batch
          signal?.throwIfAborted()
          batch = []
        }
      if (batch.length) yield batch
    }
  }

  /**
   * A row's values. `want` says which fields to decode; the shape is handed to `shape` as its own bytes, and
   * returning false from it stops there, so a row outside the area asked for costs next to nothing. `binary` takes the
   * bytes of binary fields, which are otherwise given as text.
   */
  values(
    row: Cursor,
    want: (field: Field) => boolean,
    shape?: (bytes: Cursor) => boolean,
    binary?: (bytes: Uint8Array, field: Field) => void,
  ): Record<string, Value> | null {
    const nulls = row.slice(Math.ceil(this.nullable / 8))
    const out: Record<string, Value> = {}
    let bit = 0
    for (const field of this.fields) {
      if (field.type === 'objectid') continue
      const missing = field.nullable && (nulls[bit >> 3] >> (bit++ & 7)) & 1
      if (field.type === 'geometry') {
        if (missing) continue
        const size = row.varuint()
        const from = row.at
        row.skip(size)
        if (shape && !shape(new Cursor(row.bytes, from, from + size))) return null
        continue
      }
      const wanted = want(field)
      if (missing) {
        if (wanted) out[field.name] = null
        continue
      }
      if (binary && field.type === 'binary') {
        binary(row.slice(row.varuint()), field)
        continue
      }
      const value = this.value(field, row, wanted)
      if (wanted) out[field.name] = value
    }
    return out
  }

  private value(field: Field, row: Cursor, wanted: boolean): Value {
    switch (field.type) {
      case 'int16':
        return row.i16()
      case 'int32':
        return row.i32()
      case 'int64': {
        const value = row.i64()
        // Past 2^53 a number would be off by a few; its digits are not.
        return Number.isSafeInteger(Number(value)) ? Number(value) : String(value)
      }
      case 'float32':
        return wanted ? shortFloat(row.f32()) : (row.skip(4), null)
      case 'float64':
        return finite(row.f64())
      case 'datetime':
        return moment(row.f64())
      case 'date':
        return moment(row.f64())?.slice(0, 10) ?? null
      case 'time':
        return moment(row.f64())?.slice(11) ?? null
      case 'datetimeoffset': {
        const at = moment(row.f64())
        const minutes = row.i16()
        const pad = (n: number) => String(n).padStart(2, '0')
        const away = Math.abs(minutes)
        return at && `${at}${minutes < 0 ? '-' : '+'}${pad(Math.floor(away / 60))}:${pad(away % 60)}`
      }
      case 'guid':
      case 'globalid':
        return wanted ? guid(row.slice(16)) : (row.skip(16), null)
      case 'string':
      case 'xml': {
        const size = row.varuint()
        if (!wanted) return (row.skip(size), null)
        return this.utf8 || field.type === 'xml' ? row.utf8(size) : row.utf16(size)
      }
      case 'raster':
        if (field.rasterKind === 1) return row.i32()
        return hex(row.slice(row.varuint()), wanted)
      default:
        return hex(row.slice(row.varuint()), wanted)
    }
  }
}

function bits(map: Uint8Array, count: number): number[] {
  const set: number[] = []
  for (let i = 0; i < count; i++) if ((map[i >> 3] >> (i & 7)) & 1) set.push(i)
  return set
}
const finite = (value: number) => (Number.isFinite(value) ? value : null)
const hex = (bytes: Uint8Array, wanted: boolean) =>
  wanted ? Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase() : null // prettier-ignore

/** The shortest number that is the same 32-bit float: 0.1, not 0.10000000149011612. */
function shortFloat(value: number): number | null {
  if (!Number.isFinite(value)) return null
  for (let digits = 6; digits < 9; digits++) {
    const short = Number(value.toPrecision(digits))
    if (Math.fround(short) === value) return short
  }
  return value
}

const EPOCH = Date.UTC(1899, 11, 30)
/** Days since 30 December 1899 as `2024-05-01T13:30:00`, to the millisecond. No time zone is stored. */
function moment(days: number): string | null {
  const at = new Date(EPOCH + Math.round(days * 86_400_000))
  return Number.isNaN(at.getTime()) ? null : at.toISOString().replace(/(?:\.000)?Z$/, '')
}

function guid(b: Uint8Array): string {
  const part = (...at: number[]) => at.map((i) => b[i].toString(16).padStart(2, '0')).join('')
  return `{${part(3, 2, 1, 0)}-${part(5, 4)}-${part(7, 6)}-${part(8, 9)}-${part(10, 11, 12, 13, 14, 15)}}`.toUpperCase()
}
