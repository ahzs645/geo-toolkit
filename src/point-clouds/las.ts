/** The LAS format, versions 1.0 to 1.4: https://www.asprs.org/divisions-committees/lidar-division/laser-las-file-format-exchange-activities */
import type { LasFile, LasSystem, PointCloud, PointColumns } from './cloud.js'

export type LasHeader = LasFile & {
  /** Whether its points are compressed (LAZ). */
  compressed: boolean
  /** Where the points start, and the bytes of each when unpacked. */
  start: number
  length: number
  scale: [number, number, number]
  offset: [number, number, number]
  system: LasSystem
}
/** The bytes of a point without extra bytes, by format, and where its red is. */
const sizes = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67]
const reds: Record<number, number> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 }
/** The formats with waveforms, which a LAZ reader rarely has. */
export const hasWaves = (format: number) => [4, 5, 9, 10].includes(format)
export const hasColours = (format: number) => format in reds

const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes).split('\0')[0].trim()

/** The numbers and names of GeoTIFF keys that say where a file is. */
const keyNames: Record<number, string> = {
  1024: 'GTModelType', 1025: 'GTRasterType', 1026: 'GTCitation', 2048: 'GeographicType', 2049: 'GeogCitation', 2050: 'GeogGeodeticDatum', 2054: 'GeogAngularUnits', 2056: 'GeogEllipsoid',
  2057: 'GeogSemiMajorAxis', 2058: 'GeogSemiMinorAxis', 2059: 'GeogInvFlattening', 2062: 'GeogTOWGS84', 3072: 'ProjectedCSType', 3073: 'PCSCitation', 3074: 'Projection', 3075: 'ProjCoordTrans', 3076: 'ProjLinearUnits',
  3077: 'ProjLinearUnitSize', 3078: 'ProjStdParallel1', 3079: 'ProjStdParallel2', 3080: 'ProjNatOriginLong', 3081: 'ProjNatOriginLat', 3082: 'ProjFalseEasting', 3083: 'ProjFalseNorthing', 3084: 'ProjFalseOriginLong',
  3085: 'ProjFalseOriginLat', 3086: 'ProjFalseOriginEasting', 3087: 'ProjFalseOriginNorthing', 3088: 'ProjCenterLong', 3089: 'ProjCenterLat', 3092: 'ProjScaleAtNatOrigin', 3095: 'ProjStraightVertPoleLong',
  4096: 'VerticalCSType', 4097: 'VerticalCitation', 4099: 'VerticalUnits',
} // prettier-ignore
const linear: Record<number, number> = { 9001: 1, 9002: 0.3048, 9003: 1200 / 3937 }

function systemFromKeys(records: Map<number, DataView>): LasSystem {
  const directory = records.get(34735)
  if (!directory) return {}
  const [doubles, ascii] = [records.get(34736), records.get(34737)]
  const keys: Record<string, unknown> = {}
  for (let at = 8; at + 8 <= directory.byteLength; at += 8) {
    const [id, where, count, value] = [0, 2, 4, 6].map((n) => directory.getUint16(at + n, true))
    const name = keyNames[id]
    if (!name) continue
    if (where === 0) keys[name + 'GeoKey'] = value
    else if (where === 34736 && doubles && (value + count) * 8 <= doubles.byteLength) {
      const all = Array.from({ length: count }, (_, i) => doubles.getFloat64((value + i) * 8, true))
      keys[name + 'GeoKey'] = count === 1 ? all[0] : all
    } else if (where === 34737 && ascii)
      keys[name + 'GeoKey'] = text(new Uint8Array(ascii.buffer, ascii.byteOffset + value, Math.max(0, Math.min(count, ascii.byteLength - value)))).replace(/\|$/, '') // prettier-ignore
  }
  const code = Number(keys.ProjectedCSTypeGeoKey ?? keys.GeographicTypeGeoKey)
  const vertical = keys.VerticalCitationGeoKey as string | undefined
  return {
    ...(code > 0 && code < 32767 ? { epsg: code } : {}),
    keys,
    ...(vertical ? { vertical } : {}),
    ...(linear[Number(keys.VerticalUnitsGeoKey)] ? { zMetres: linear[Number(keys.VerticalUnitsGeoKey)] } : {}),
  }
}
/** The part of well-known text that starts with one of these words, to its closing bracket. */
function partOf(wkt: string, words: string): string | undefined {
  const at = new RegExp(`\\b(?:${words})\\s*[[(]`).exec(wkt)
  if (!at) return
  let depth = 0
  let quoted = false
  for (let i = at.index; i < wkt.length; i++) {
    const c = wkt[i]
    if (c === '"') quoted = !quoted
    else if (!quoted && (c === '[' || c === '(')) depth++
    else if (!quoted && (c === ']' || c === ')') && --depth === 0) return wkt.slice(at.index, i + 1)
  }
}
/** The horizontal system, its number and the unit of heights, from the text of a file. A compound system has both in one. */
export function systemFromWkt(wkt: string): LasSystem {
  const plain = partOf(wkt, 'PROJCS|PROJCRS|PROJECTEDCRS') ?? partOf(wkt, 'GEOGCS|GEOGCRS|GEODCRS')
  const vertical = partOf(wkt, 'VERT_CS|VERTCRS|VERTICALCRS|VERTCS')
  if (!plain) return {}
  // The system's own number is the last thing in it; the ones inside are of its datum and units.
  const own = /(?:AUTHORITY|ID)\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]\s*\]$/.exec(plain)
  const unit = vertical && [...vertical.matchAll(/(?:LENGTHUNIT|UNIT)\s*\[\s*"[^"]*"\s*,\s*([\d.eE+-]+)/g)].at(-1)
  return {
    ...(own ? { epsg: Number(own[1]) } : {}),
    wkt: plain,
    ...(vertical ? { vertical: /"([^"]*)"/.exec(vertical)?.[1] } : {}),
    ...(unit && Number(unit[1]) > 0 ? { zMetres: Number(unit[1]) } : {}),
  }
}

/** Reads what stands before the points. `source` gives bytes, as a File does. */
export async function readLasHeader(source: Blob, name: string): Promise<LasHeader> {
  const bytes = async (from: number, to: number) => new DataView(await source.slice(from, to).arrayBuffer())
  const head = await bytes(0, 375)
  if (head.byteLength < 227 || text(new Uint8Array(head.buffer, 0, 4)) !== 'LASF')
    throw Error(`${name} is not a LAS or LAZ file.`)
  const minor = head.getUint8(25)
  const version = head.getUint8(24) + '.' + minor
  if (head.getUint8(24) !== 1 || minor > 4) throw Error(`${name} is LAS ${version}; versions 1.0 to 1.4 are read here.`)
  const size = head.getUint16(94, true)
  const start = head.getUint32(96, true)
  const records = head.getUint32(100, true)
  const id = head.getUint8(104)
  const format = id & 0x3f
  const length = head.getUint16(105, true)
  if (!(format in sizes) || length < sizes[format])
    throw Error(`${name} has points of format ${format}, which are not read here.`)
  let count = head.getUint32(107, true)
  if (minor === 4 && head.byteLength >= 255) count = Number(head.getBigUint64(247, true)) || count
  const number = (at: number) => head.getFloat64(at, true)
  const three = (at: number, step = 8) =>
    [number(at), number(at + step), number(at + 2 * step)] as [number, number, number]
  const found = new Map<number, DataView>()
  let wkt = ''
  const keep = (user: string, record: number, data: DataView) => {
    if (user !== 'LASF_Projection') return
    if (record === 2112) wkt = text(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    else found.set(record, data)
  }
  const variable = await bytes(size, start)
  for (let at = 0, n = 0; n < records && at + 54 <= variable.byteLength; n++) {
    const long = variable.getUint16(at + 20, true)
    const inside = Math.min(long, variable.byteLength - at - 54)
    keep(text(new Uint8Array(variable.buffer, at + 2, 16)), variable.getUint16(at + 18, true), new DataView(variable.buffer, at + 54, inside)) // prettier-ignore
    at += 54 + long
  }
  // The text of a system can also stand after the points.
  if (minor === 4 && !wkt && head.byteLength >= 247) {
    let at = Number(head.getBigUint64(235, true))
    for (let n = Math.min(100, head.getUint32(243, true)); n > 0 && at > 0 && at + 60 <= source.size; n--) {
      const one = await bytes(at, at + 60)
      const long = Number(one.getBigUint64(20, true))
      const user = text(new Uint8Array(one.buffer, 2, 16))
      if (user === 'LASF_Projection' && long < 1e6)
        keep(user, one.getUint16(18, true), await bytes(at + 60, at + 60 + long))
      at += 60 + long
    }
  }
  const [day, year] = [head.getUint16(90, true), head.getUint16(92, true)]
  const software = text(new Uint8Array(head.buffer, 58, 32))
  const fromKeys = systemFromKeys(found)
  const fromText = wkt ? systemFromWkt(wkt) : {}
  return {
    name, version, format, count, length, start,
    compressed: (id & 0x80) !== 0 || (id & 0x40) !== 0,
    scale: three(131), offset: three(155),
    max: [number(179), number(195), number(211)], min: [number(187), number(203), number(219)],
    ...(software ? { software } : {}),
    ...(year > 1980 && year < 2200 && day > 0 && day < 367 ? { created: new Date(Date.UTC(year, 0, day)).toISOString().slice(0, 10) } : {}),
    system: { ...fromKeys, ...fromText },
  } // prettier-ignore
}

/** How the whole numbers of a file become the cloud's, where the files of one do not share a scale and offset. */
type Move = { factor: number; add: number } | null
export const moveInto = (
  cloud: Pick<PointCloud, 'scale' | 'offset'>,
  file: Pick<LasHeader, 'scale' | 'offset'>,
): Move[] =>
  [0, 1, 2].map((axis) =>
    cloud.scale[axis] === file.scale[axis] && cloud.offset[axis] === file.offset[axis]
      ? null
      : {
          factor: file.scale[axis] / cloud.scale[axis],
          add: (file.offset[axis] - cloud.offset[axis]) / cloud.scale[axis],
        },
  )
/** Puts `count` records of `view` into the columns from place `to` on. */
export function takeRecords(
  view: DataView,
  count: number,
  { format, length }: Pick<LasHeader, 'format' | 'length'>,
  out: PointColumns,
  to: number,
  move: Move[],
) {
  const { x, y, z, classes, returns, flags, intensity, rgb } = out
  const [mx, my, mz] = move
  const placed = (v: number, m: Move) => (m ? Math.round(v * m.factor + m.add) : v)
  const modern = format >= 6
  const red = reds[format]
  for (let n = 0, at = 0, i = to; n < count; n++, at += length, i++) {
    x[i] = placed(view.getInt32(at, true), mx)
    y[i] = placed(view.getInt32(at + 4, true), my)
    z[i] = placed(view.getInt32(at + 8, true), mz)
    intensity[i] = view.getUint16(at + 12, true)
    const back = view.getUint8(at + 14)
    const kind = view.getUint8(at + 15)
    if (modern) {
      returns[i] = back
      flags[i] = kind & 15
      classes[i] = view.getUint8(at + 16)
    } else {
      returns[i] = (back & 7) | ((back & 56) << 1)
      flags[i] = kind >> 5
      classes[i] = kind & 31
    }
    if (rgb && red) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = view.getUint16(at + red + c * 2, true) >> 8
  }
}
/** Whether colours were written as 0 to 255, though the format is for 0 to 65535. */
export function smallColours(view: DataView, count: number, { format, length }: Pick<LasHeader, 'format' | 'length'>) {
  const red = reds[format]
  let some = false
  for (let n = 0; red && n < count; n++)
    for (let c = 0; c < 6; c += 2) {
      const value = view.getUint16(n * length + red + c, true)
      if (value > 255) return false
      if (value) some = true
    }
  return some
}
