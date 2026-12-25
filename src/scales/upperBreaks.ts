import { naturalUpperBreaks } from './classBreaks.js'

/**
 * Classes named by their upper value, the way desktop GIS lists them: each class runs from just
 * above the one before up to and including its own upper value, and the last one ends on the
 * maximum. (The palette scale's boundaries are the other way round: a value on one belongs to the
 * class above.) Everything returns ascending, distinct upper values, possibly fewer than asked for
 * when the data cannot fill them. No DOM or network access.
 */

export type UpperBreakMethod =
  | 'natural-breaks'
  | 'quantile'
  | 'equal-interval'
  | 'defined-interval'
  | 'geometric-interval'
  | 'standard-deviation'

export interface UpperBreakOptions {
  method: UpperBreakMethod
  /** How many classes, for the methods that take a count. Default 5. */
  classes?: number
  /** The width of a class for `defined-interval`; classes end on its multiples. */
  interval?: number
  /** The width of a class in standard deviations for `standard-deviation`. Default 1. */
  deviations?: number
}

/** A defined interval so small that it would need more classes than this is refused. */
export const UPPER_BREAKS_MAX_CLASSES = 256

/** Standard deviation classes stop this many deviations from the mean; the end classes hold the tails. */
const DEVIATION_REACH = 3

export function upperClassBreaks(
  values: readonly (number | null | undefined)[],
  { method, classes = 5, interval, deviations = 1 }: UpperBreakOptions,
): number[] {
  const sorted = values.filter((value): value is number => Number.isFinite(value)).sort((a, b) => a - b)
  if (!sorted.length) return []
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  if (min === max) return [max]
  const count = Math.max(1, Math.floor(classes))
  const inside = (breaks: readonly number[]) => [
    ...breaks.filter((value, i) => value >= min && value < max && (i === 0 || value > breaks[i - 1])),
    max,
  ]
  switch (method) {
    case 'natural-breaks':
      return naturalUpperBreaks(sorted, count)
    case 'quantile':
      return inside(
        Array.from({ length: count - 1 }, (_, i) => sorted[Math.ceil(((i + 1) * sorted.length) / count) - 1]),
      )
    case 'equal-interval':
      return inside(Array.from({ length: count - 1 }, (_, i) => min + ((i + 1) * (max - min)) / count))
    case 'defined-interval': {
      if (!(interval! > 0)) throw new Error('Choose an interval above zero.')
      // The first class holds the lowest value, so one that is a multiple itself does not end it.
      const first = Math.floor(min / interval!) + 1
      const steps = Math.ceil(max / interval!) - first
      if (steps + 1 > UPPER_BREAKS_MAX_CLASSES)
        throw new Error(`That interval makes more than ${UPPER_BREAKS_MAX_CLASSES} classes.`)
      return inside(Array.from({ length: Math.max(0, steps) }, (_, i) => (first + i) * interval!))
    }
    case 'geometric-interval':
      return inside(geometricIntervals(sorted, count))
    case 'standard-deviation': {
      if (!(deviations > 0)) throw new Error('Choose a class width above zero deviations.')
      const mean = sorted.reduce((total, value) => total + value, 0) / sorted.length
      const deviation = Math.sqrt(sorted.reduce((total, value) => total + (value - mean) ** 2, 0) / sorted.length)
      // The middle class straddles the mean, so the boundaries fall on the halves.
      const reach = Math.floor(DEVIATION_REACH / deviations + 0.5)
      return inside(Array.from({ length: reach * 2 }, (_, i) => mean + (i - reach + 0.5) * deviations * deviation))
    }
  }
}

/**
 * Class widths in a geometric series whose ratio may turn to its inverse once, chosen so the
 * squares of the class counts add up to the least: between equal intervals, natural breaks and
 * quantiles, and usable where the range holds zero or negative values.
 */
function geometricIntervals(sorted: readonly number[], count: number): number[] {
  const min = sorted[0]
  const span = sorted[sorted.length - 1] - min
  const atMost = (value: number) => {
    let low = 0
    let high = sorted.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (sorted[middle] <= value) low = middle + 1
      else high = middle
    }
    return low
  }
  let best: number[] = []
  let least = Infinity
  // Ratios from the plainest (1, equal intervals) outwards, so a tie keeps the gentler series.
  for (let step = 0; step <= 300; step++) {
    for (const ratio of step ? [Math.exp(step / 100), Math.exp(-step / 100)] : [1]) {
      for (let turn = count - 1; turn >= (step ? 1 : count - 1); turn--) {
        const widths = Array.from({ length: count }, (_, i) => ratio ** (i <= turn ? i : 2 * turn - i))
        const scale = span / widths.reduce((total, width) => total + width, 0)
        const breaks: number[] = []
        let edge = min
        let before = 0
        let squares = 0
        for (let i = 0; i < count; i++) {
          edge += widths[i] * scale
          const upTo = i === count - 1 ? sorted.length : atMost(edge)
          squares += (upTo - before) ** 2
          before = upTo
          if (i < count - 1) breaks.push(edge)
        }
        if (squares < least) {
          least = squares
          best = breaks
        }
      }
    }
  }
  return best
}

/**
 * The class a value falls in: the first whose upper value reaches it. Values below the first
 * class's data still belong to it; past the last upper value, and for a missing value, `-1`.
 */
export function upperClassOf(value: number | null | undefined, upper: readonly number[]): number {
  return value == null || !Number.isFinite(value) ? -1 : upper.findIndex((edge) => value <= edge)
}

export type ColumnNormalization =
  | { by: 'values'; divisors: readonly (number | null | undefined)[] }
  | { by: 'percent-of-total' }
  | { by: 'log' }

/**
 * A column normalised for classing: divided by another column, as a percentage of its own total,
 * or as its base-10 logarithm. What has no answer (a missing value, a zero divisor, the logarithm
 * of nothing or less) is `null`.
 */
export function normalizeColumn(
  values: readonly (number | null | undefined)[],
  normalization: ColumnNormalization,
): (number | null)[] {
  const known = values.map((value) => (value == null || !Number.isFinite(value) ? null : value))
  if (normalization.by === 'log') return known.map((value) => (value !== null && value > 0 ? Math.log10(value) : null))
  if (normalization.by === 'percent-of-total') {
    const total = known.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    return known.map((value) => (value === null || !total ? null : (value / total) * 100))
  }
  return known.map((value, i) => {
    const divisor = normalization.divisors[i]
    return value === null || !divisor || !Number.isFinite(divisor) ? null : value / divisor
  })
}
