/** What a field holds, as the statistics table of ArcGIS Pro's Data Engineering view says it, and the rows behind each number. */

export type ProfileKind = 'number' | 'text' | 'date'
/** Several values can be as frequent as each other: `values` has them all, up to 100. */
export type Frequent = { values: (string | number)[]; ties: number; times: number }
export type PreviewBar = { label?: string; from?: number; to?: number; count: number }
export type FieldProfile = {
  kind: ProfileKind
  total: number
  nulls: number
  count: number
  unique: number
  /** Each value is there once, so that none is the most or the least common. */
  allUnique: boolean
  mode: Frequent | null
  least: Frequent | null
  /** For numbers and dates; of dates in milliseconds. Null where there are too few values. */
  min: number | null
  max: number | null
  mean: number | null
  median: number | null
  q1: number | null
  q3: number | null
  range: number | null
  /** For numbers only. */
  sum: number | null
  std: number | null
  iqr: number | null
  outliers: number | null
  cv: number | null
  skewness: number | null
  kurtosis: number | null
  /** Bins for numbers and dates, the most frequent values for text. */
  preview: PreviewBar[]
}
const known = (value: unknown): value is string | number =>
  typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string'

/** Between two values it interpolates, as Esri says of the quartiles. */
function quantile(sorted: readonly number[], share: number): number {
  const at = (sorted.length - 1) * share
  const low = Math.floor(at)
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low)
}
/**
 * The statistics of one field. Dates are given as milliseconds. The standard deviation divides by N − 1; skewness and
 * kurtosis are the mean third and fourth power of the distances to the mean, over that power of the standard deviation,
 * so that a normal distribution has a kurtosis of 3.
 */
export function profileField(
  values: readonly unknown[],
  kind: ProfileKind,
  { bins = 20, bars = 10 }: { bins?: number; bars?: number } = {},
): FieldProfile {
  const all = values.filter(known).filter((v) => kind === 'text' || typeof v === 'number')
  const counts = new Map<string | number, number>()
  for (const v of all) counts.set(v, (counts.get(v) ?? 0) + 1)
  const allUnique = all.length > 1 && counts.size === all.length
  let most = 0
  let fewest = Infinity
  for (const n of counts.values()) {
    if (n > most) most = n
    if (n < fewest) fewest = n
  }
  const frequent = (times: number): Frequent | null => {
    if (!all.length) return null
    const found = [...counts].filter(([, n]) => n === times).map(([v]) => v)
    found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return { values: found.slice(0, 100), ties: found.length, times }
  }
  const profile: FieldProfile = {
    kind,
    total: values.length,
    nulls: values.length - all.length,
    count: all.length,
    unique: counts.size,
    allUnique,
    mode: frequent(most),
    least: frequent(fewest),
    min: null,
    max: null,
    mean: null,
    median: null,
    q1: null,
    q3: null,
    range: null,
    sum: null,
    std: null,
    iqr: null,
    outliers: null,
    cv: null,
    skewness: null,
    kurtosis: null,
    preview: [],
  }
  if (kind === 'text') {
    const byCount = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    profile.preview = byCount.slice(0, bars).map(([label, count]) => ({ label: String(label), count }))
    return profile
  }
  if (!all.length) return profile
  const sorted = (all as number[]).sort((a, b) => a - b)
  const n = sorted.length
  const min = sorted[0]
  const max = sorted[n - 1]
  // Dates in milliseconds are large: distances to the smallest keep the digits.
  const mean = min + sorted.reduce((sum, v) => sum + (v - min) / n, 0)
  const q1 = quantile(sorted, 0.25)
  const q3 = quantile(sorted, 0.75)
  Object.assign(profile, { min, max, mean, median: quantile(sorted, 0.5), q1, q3, range: max - min })
  const count = min === max ? 1 : bins
  const width = (max - min) / count
  const heights = new Array<number>(count).fill(0)
  for (const v of sorted) heights[width ? Math.min(count - 1, Math.floor((v - min) / width)) : 0]++
  profile.preview = heights.map((height, i) => ({
    from: min + i * width,
    to: i === count - 1 ? max : min + (i + 1) * width,
    count: height,
  }))
  if (kind === 'date') return profile
  const iqr = q3 - q1
  const [low, high] = [q1 - 1.5 * iqr, q3 + 1.5 * iqr]
  Object.assign(profile, {
    sum: sorted.reduce((sum, v) => sum + v, 0),
    iqr,
    outliers: sorted.reduce((sum, v) => sum + (v < low || v > high ? 1 : 0), 0),
  })
  if (n < 2) return profile
  let [m2, m3, m4] = [0, 0, 0]
  for (const v of sorted) {
    const d = v - mean
    m2 += d * d
    m3 += d * d * d
    m4 += d * d * d * d
  }
  const std = Math.sqrt(m2 / (n - 1))
  Object.assign(profile, {
    std,
    cv: mean ? std / mean : null,
    skewness: std ? m3 / n / std ** 3 : null,
    kurtosis: std ? m4 / n / std ** 4 : null,
  })
  return profile
}

/** What can be picked from a profile, by the words of its menu. */
export const profilePicks = {
  null: 'Select Null',
  min: 'Select Minimum',
  max: 'Select Maximum',
  'above-mean': 'Select Above Mean',
  'below-mean': 'Select Below Mean',
  'std-1': 'Select Within 1 Standard Deviation',
  'std-2': 'Select Within 2 Standard Deviations',
  'std-3': 'Select Within 3 Standard Deviations',
  'above-median': 'Select Above Median',
  'below-median': 'Select Below Median',
  all: 'Select All',
  mode: 'Select Mode',
  least: 'Select Least Common',
  outliers: 'Select Outliers',
  inliers: 'Select Inliers',
  within: 'Select Within Range',
  'above-q1': 'Select Above Quartile',
  'below-q1': 'Select Below Quartile',
  'above-q3': 'Select Above Quartile',
  'below-q3': 'Select Below Quartile',
} as const
export type ProfilePick = keyof typeof profilePicks

/** Whether a value belongs to a pick. */
export function pickedBy(p: FieldProfile, pick: ProfilePick): (value: unknown) => boolean {
  const usable = (v: unknown): v is string | number => known(v) && (p.kind === 'text' || typeof v === 'number')
  if (pick === 'null') return (v) => !usable(v)
  if (pick === 'all') return usable
  if (pick === 'mode' || pick === 'least') {
    const values = new Set(p[pick]?.values)
    return (v) => usable(v) && values.has(v)
  }
  const number = (test: (v: number) => boolean) => (v: unknown) =>
    p.kind !== 'text' && typeof v === 'number' && Number.isFinite(v) && test(v)
  if (p.min === null || p.max === null) return () => false
  if (pick === 'min') return number((v) => v === p.min)
  if (pick === 'max') return number((v) => v === p.max)
  const side = /^(above|below)-(mean|median|q1|q3)$/.exec(pick)
  if (side) {
    const at = p[side[2] as 'mean' | 'median' | 'q1' | 'q3']!
    return number(side[1] === 'above' ? (v) => v > at : (v) => v < at)
  }
  if (p.kind === 'date') return () => false
  if (pick === 'within') return number((v) => v >= p.q1! && v <= p.q3!)
  if (pick === 'outliers' || pick === 'inliers') {
    const [low, high] = [p.q1! - 1.5 * p.iqr!, p.q3! + 1.5 * p.iqr!]
    return number((v) => (v < low || v > high) === (pick === 'outliers'))
  }
  const reach = Number(pick.slice(4)) * (p.std ?? 0)
  return number((v) => Math.abs(v - p.mean!) <= reach)
}
