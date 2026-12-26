/** Which points of a cloud count, and what they are: the filters and statistics of a LAS dataset. */
import { lasFlags, type LasFlag, type PointCloud } from './cloud.js'

/** Everything that is left out lets every point through. */
export type PointFilter = {
  /** Class codes. */
  classes?: number[]
  /** Return numbers, 1 to 15, and the ones counted from the end: the last return, single returns, and first and last of many. */
  returns?: (number | 'last' | 'single' | 'first-of-many' | 'last-of-many')[]
  /** Points with one of these flags are left out; `none` is for the points that have no flag. */
  without?: (LasFlag | 'none')[]
  /** The lowest and the highest height that count, in the units of the cloud. */
  heights?: [low: number | null, high: number | null]
}
export const allPoints = (filter: PointFilter | undefined) =>
  !filter || (!filter.classes && !filter.returns && !filter.without?.length && !filter.heights)

/** The four filters of ArcGIS Pro's ribbon. */
export const presetFilters = {
  all: {},
  ground: { classes: [2] },
  nonground: { classes: Array.from({ length: 256 }, (_, i) => i).filter((c) => c !== 2) },
  first: { returns: [1] },
} satisfies Record<string, PointFilter>

/** Tests a point by three table look-ups: points are many. */
export function pointTest(
  {
    classes,
    returns,
    flags,
    z,
    scale,
    offset,
  }: Omit<PointCloud, 'x' | 'y' | 'intensity' | 'rgb' | 'system' | 'files' | 'count'>,
  filter: PointFilter = {},
): (i: number) => boolean {
  const [byClass, byReturn, byFlag] = [256, 256, 16].map((n) => new Uint8Array(n).fill(1))
  if (filter.classes) for (let c = 0; c < 256; c++) byClass[c] = filter.classes.includes(c) ? 1 : 0
  if (filter.returns)
    for (let b = 0; b < 256; b++) {
      const [nth, of] = [b & 15, b >> 4]
      byReturn[b] = filter.returns.some((r) => r === nth || (r === 'last' && nth === of) || (r === 'single' && of === 1) || (r === 'first-of-many' && nth === 1 && of > 1) || (r === 'last-of-many' && nth === of && of > 1)) ? 1 : 0 // prettier-ignore
    }
  const out = (filter.without ?? []).reduce((bits, name) => (name === 'none' ? bits : bits | lasFlags[name]), 0)
  for (let b = 0; b < 16; b++) byFlag[b] = b & out ? 0 : 1
  if (filter.without?.includes('none')) byFlag[0] = 0
  const plain = (i: number) => (byClass[classes[i]] & byReturn[returns[i]] & byFlag[flags[i] & 15]) === 1
  if (!filter.heights) return plain
  const [low, high] = filter.heights.map((v) => (v === null ? null : (v - offset[2]) / scale[2]))
  // Half a step more lets through the point that is as high as the limit says.
  return (i) => plain(i) && (low === null || z[i] >= low - 0.5) && (high === null || z[i] <= high + 0.5)
}
/** The places of the points a filter lets through; null where it lets all of them through. */
export function filteredPoints(cloud: PointCloud, filter?: PointFilter): Uint32Array | null {
  if (allPoints(filter)) return null
  const passes = pointTest(cloud, filter)
  const out = new Uint32Array(cloud.count)
  let n = 0
  for (let i = 0; i < cloud.count; i++) if (passes(i)) out[n++] = i
  return out.slice(0, n)
}

export type PointGroup = {
  points: number
  percent: number
  zMin: number
  zMax: number
  intensityMin: number
  intensityMax: number
}
export type PointStatistics = {
  points: number
  classes: ({ code: number } & PointGroup & Record<LasFlag, number>)[]
  /** `First`, `Second`, … by number, then the last, single, first of many and last of many. */
  returns: ({ name: string; value: NonNullable<PointFilter['returns']>[number] } & PointGroup)[]
  /** Of all points, by the number of points with each flag. */
  flags: Record<LasFlag, number>
  mean: number
  deviation: number
  intensity: { min: number; max: number }
  zMin: number
  zMax: number
  /** The average distance between points, as ArcGIS works it out: from the area of the files' extents. */
  spacing: number
}
/** Counts by class, by return and by flag. `spacing` is in the units of the coordinates. */
export function pointStatistics(cloud: PointCloud): PointStatistics {
  const { count, classes, returns, flags, intensity, z, scale, offset } = cloud
  // A line for each class (0 to 255), then for each byte of returns.
  const lines = 512
  const n = new Uint32Array(lines)
  const low = new Int32Array(lines).fill(2147483647)
  const high = new Int32Array(lines).fill(-2147483648)
  const dim = new Uint16Array(lines).fill(65535)
  const bright = new Uint16Array(lines)
  const flagged = Object.keys(lasFlags).map(() => new Uint32Array(256))
  let sum = 0
  let squares = 0
  const base = count ? z[0] : 0
  for (let i = 0; i < count; i++) {
    const [v, light] = [z[i], intensity[i]]
    sum += v - base
    squares += (v - base) * (v - base)
    for (let at = classes[i], twice = 0; twice < 2; twice++, at = 256 + returns[i]) {
      n[at]++
      if (v < low[at]) low[at] = v
      if (v > high[at]) high[at] = v
      if (light < dim[at]) dim[at] = light
      if (light > bright[at]) bright[at] = light
    }
    if (flags[i]) for (let f = 0; f < 4; f++) if (flags[i] & (1 << f)) flagged[f][classes[i]]++
  }
  const real = (v: number) => v * scale[2] + offset[2]
  const group = (at: number[]): PointGroup => {
    const points = at.reduce((so, i) => so + n[i], 0)
    const of = (values: ArrayLike<number>, pick: (...v: number[]) => number) =>
      pick(...at.filter((i) => n[i]).map((i) => values[i]))
    return { points, percent: count ? (points / count) * 100 : 0, zMin: real(of(low, Math.min)), zMax: real(of(high, Math.max)), intensityMin: of(dim, Math.min), intensityMax: of(bright, Math.max) } // prettier-ignore
  }
  const names = Object.keys(lasFlags) as LasFlag[]
  const byFlag = (code: number) =>
    Object.fromEntries(names.map((name, f) => [name, flagged[f][code]])) as Record<LasFlag, number>
  const codes = Array.from({ length: 256 }, (_, i) => i).filter((i) => n[i])
  const bytes = Array.from({ length: 256 }, (_, i) => i).filter((i) => n[256 + i])
  const first = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth', 'Eleventh', 'Twelfth', 'Thirteenth', 'Fourteenth', 'Fifteenth'] // prettier-ignore
  const kinds: [string, NonNullable<PointFilter['returns']>[number], (nth: number, of: number) => boolean][] = [
    ...first.map(
      (name, i) => [name, i + 1, (nth: number) => nth === i + 1] as [string, number, (nth: number) => boolean],
    ),
    ['Last', 'last', (nth, of) => nth === of && nth > 0],
    ['Single', 'single', (_, of) => of === 1],
    ['First of Many', 'first-of-many', (nth, of) => nth === 1 && of > 1],
    ['Last of Many', 'last-of-many', (nth, of) => nth === of && of > 1],
  ]
  const all = group(codes)
  const area = cloud.files.reduce((so, f) => so + (f.max[0] - f.min[0]) * (f.max[1] - f.min[1]), 0)
  return {
    points: count,
    classes: codes.map((code) => ({ code, ...group([code]), ...byFlag(code) })),
    returns: kinds.flatMap(([name, value, test]) => {
      const at = bytes.filter((b) => test(b & 15, b >> 4)).map((b) => 256 + b)
      return at.length ? [{ name, value, ...group(at) }] : []
    }),
    flags: Object.fromEntries(names.map((name, f) => [name, flagged[f].reduce((a, b) => a + b, 0)])) as Record<LasFlag, number>, // prettier-ignore
    mean: count ? real(base + sum / count) : 0,
    deviation: count ? Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)) * scale[2] : 0,
    intensity: { min: all.intensityMin, max: all.intensityMax },
    zMin: all.zMin,
    zMax: all.zMax,
    spacing: count ? Math.sqrt(area / count) : 0,
  }
}
