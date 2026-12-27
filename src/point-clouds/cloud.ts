/**
 * Airborne lidar in memory: a column of numbers for each thing a point has. A point takes 17 bytes, 20 with colours,
 * so 40 million fit in 800 MB. What only a flight's processing needs (GPS time, scan angle, flight line, waveforms,
 * extra bytes) is not kept.
 */
export type PointColumns = {
  /** Whole numbers: a coordinate is this times `scale` plus `offset`. */
  x: Int32Array
  y: Int32Array
  z: Int32Array
  /** The class code, 0 to 255. `lasClasses` names them. */
  classes: Uint8Array
  /** The number of the return in its low four bits, how many its pulse had in the high four. */
  returns: Uint8Array
  /** `lasFlags`, added up. */
  flags: Uint8Array
  intensity: Uint16Array
  /** Red, green and blue of each point, 0 to 255. */
  rgb?: Uint8Array
}
export type LasFile = {
  name: string
  version: string
  /** The point record format, 0 to 10. */
  format: number
  count: number
  /** Its lowest and highest corner, in the cloud's coordinates. */
  min: [number, number, number]
  max: [number, number, number]
  software?: string
  /** The day it was made, as YYYY-MM-DD. */
  created?: string
}
/** What a file says of its coordinate system. */
export type LasSystem = {
  epsg?: number
  /** The horizontal system alone, as well-known text. */
  wkt?: string
  /** GeoTIFF keys by their names: `systemFromGeoKeys` reads them. */
  keys?: Record<string, unknown>
  /** The vertical system, where it is named. */
  vertical?: string
  /** Metres in one unit of height, where the file says so. */
  zMetres?: number
}
export type PointCloud = PointColumns & {
  count: number
  scale: [number, number, number]
  offset: [number, number, number]
  system: LasSystem
  /** The files it came from, whose points follow each other in this order. */
  files: LasFile[]
  /** Where its surface is, as the coordinates of a MultiPolygon in the cloud's system: what a clip constraint leaves. */
  clip?: number[][][][]
}

export const lasFlags = { synthetic: 1, key: 2, withheld: 4, overlap: 8 } as const
export type LasFlag = keyof typeof lasFlags

/** The classes of the LAS 1.4 specification, with the names ArcGIS Pro has for them and its usual colours. */
export const lasClasses: readonly { code: number; name: string; color: string }[] = [
  { code: 0, name: 'Never Classified', color: '#a8a8a8' },
  { code: 1, name: 'Unassigned', color: '#828282' },
  { code: 2, name: 'Ground', color: '#a87000' },
  { code: 3, name: 'Low Vegetation', color: '#b4d79e' },
  { code: 4, name: 'Medium Vegetation', color: '#70a800' },
  { code: 5, name: 'High Vegetation', color: '#267300' },
  { code: 6, name: 'Building', color: '#ff7f7f' },
  { code: 7, name: 'Low Point (Noise)', color: '#e60000' },
  { code: 8, name: 'Model Key', color: '#ffaa00' },
  { code: 9, name: 'Water', color: '#0070ff' },
  { code: 10, name: 'Rail', color: '#4e4e4e' },
  { code: 11, name: 'Road Surface', color: '#686868' },
  { code: 12, name: 'Overlap', color: '#ffff73' },
  { code: 13, name: 'Wire - Guard', color: '#c500ff' },
  { code: 14, name: 'Wire - Conductor', color: '#a900e6' },
  { code: 15, name: 'Transmission Tower', color: '#8400a8' },
  { code: 16, name: 'Wire - Connector', color: '#df73ff' },
  { code: 17, name: 'Bridge Deck', color: '#cd8966' },
  { code: 18, name: 'High Noise', color: '#ff00c5' },
  { code: 19, name: 'Overhead Structure', color: '#d7b09e' },
  { code: 20, name: 'Ignored Ground', color: '#d7c29e' },
  { code: 21, name: 'Snow', color: '#e1e1ff' },
  { code: 22, name: 'Temporal Exclusion', color: '#9c9c9c' },
]
const spare = ['#e69800', '#00a884', '#a83800', '#00c5ff', '#737300', '#ff73df', '#4c7300', '#7a8ef5']
export const lasClassName = (code: number) =>
  lasClasses[code]?.name ?? (code < 64 ? 'Reserved ' : 'User Defined ') + code
export const lasClassColor = (code: number) => lasClasses[code]?.color ?? spare[code % spare.length]

/** Empty columns for so many points. */
export const pointColumns = (count: number, colours: boolean): PointColumns => ({
  x: new Int32Array(count),
  y: new Int32Array(count),
  z: new Int32Array(count),
  classes: new Uint8Array(count),
  returns: new Uint8Array(count),
  flags: new Uint8Array(count),
  intensity: new Uint16Array(count),
  ...(colours ? { rgb: new Uint8Array(count * 3) } : {}),
})
export const columnNames = ['x', 'y', 'z', 'classes', 'returns', 'flags', 'intensity', 'rgb'] as const
/** Its buffers, to hand it to or from a worker without a copy. */
export const cloudBuffers = (cloud: PointColumns) =>
  columnNames.flatMap((name) => (cloud[name] ? [cloud[name].buffer as ArrayBuffer] : []))

/** The lowest and highest corner of all of it. */
export function cloudBox({ files }: Pick<PointCloud, 'files'>): {
  min: [number, number, number]
  max: [number, number, number]
} {
  const of = (pick: (a: number, b: number) => number, side: 'min' | 'max') =>
    [0, 1, 2].map((axis) => files.filter((f) => f.count).reduce((so, f) => pick(so, f[side][axis]), side === 'min' ? Infinity : -Infinity)) // prettier-ignore
  return { min: of(Math.min, 'min') as [number, number, number], max: of(Math.max, 'max') as [number, number, number] }
}
/** The points numbered in `keep`, in that order. */
export function pickPoints(cloud: PointCloud, keep: Uint32Array): PointCloud {
  const out: PointCloud = { ...cloud, ...pointColumns(keep.length, !!cloud.rgb), count: keep.length }
  for (const name of columnNames) {
    const [from, to] = [cloud[name], out[name]]
    if (!from || !to) continue
    if (name === 'rgb')
      for (let i = 0; i < keep.length; i++) for (let c = 0; c < 3; c++) to[i * 3 + c] = from[keep[i] * 3 + c]
    else for (let i = 0; i < keep.length; i++) to[i] = from[keep[i]]
  }
  let start = 0
  let at = 0
  out.files = cloud.files.map((file) => {
    const first = at
    start += file.count
    while (at < keep.length && keep[at] < start) at++
    return { ...file, ...boxOf(out, first, at), count: at - first }
  })
  return out
}
/** The corners of some of the points, in coordinates. */
export function boxOf({ x, y, z, scale, offset }: PointCloud, from: number, to: number) {
  const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]] // prettier-ignore
  for (const [axis, values] of [x, y, z].entries()) {
    for (let i = from; i < to; i++) {
      if (values[i] < low[axis]) low[axis] = values[i]
      if (values[i] > high[axis]) high[axis] = values[i]
    }
  }
  const real = (v: number, axis: number) => (Number.isFinite(v) ? v * scale[axis] + offset[axis] : 0)
  return { min: low.map(real) as [number, number, number], max: high.map(real) as [number, number, number] }
}
