/**
 * Class boundaries for a numeric column, beyond equal intervals and quantiles. Every function
 * takes the observations sorted ascending and returns interior boundaries: strictly ascending,
 * inside the range (above the minimum; natural breaks alone may end on the maximum), and
 * possibly fewer than asked for when the data cannot support that many classes. A value equal to a boundary belongs to the class above it, as everywhere
 * else in the palette scale. No DOM or network access.
 */

const insideAscending = (breaks: readonly number[], min: number, max: number) =>
  breaks.filter((value, index) => value > min && value < max && (index === 0 || value > breaks[index - 1]))

/**
 * The Fisher–Jenks partition: the runs of the sorted observations that hold the least squared
 * deviation from their own means. Returns the distinct values and where each class starts among
 * them. Equal values are one point with a weight, so they are never split between classes, and
 * the search is exact at any size (the best start of a class never moves back as the class's end
 * moves on, so each column is solved by halves).
 */
function jenksPartition(sorted: readonly number[], classes: number): { distinct: number[]; starts: number[] } {
  const distinct: number[] = []
  const counts: number[] = []
  for (const value of sorted) {
    if (value === distinct[distinct.length - 1]) counts[counts.length - 1]++
    else {
      distinct.push(value)
      counts.push(1)
    }
  }
  const n = distinct.length
  const k = Math.max(1, Math.min(Math.floor(classes), n))
  // Sums run from the middle of the range: far from zero, the squares would lose the differences.
  const middle = n ? (distinct[0] + distinct[n - 1]) / 2 : 0
  const weight = new Float64Array(n + 1)
  const sum = new Float64Array(n + 1)
  const squares = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) {
    const value = distinct[i] - middle
    weight[i + 1] = weight[i] + counts[i]
    sum[i + 1] = sum[i] + counts[i] * value
    squares[i + 1] = squares[i] + counts[i] * value * value
  }
  /** Squared deviation of the distinct values from `first` up to, not including, `end`. */
  const spread = (first: number, end: number) => {
    if (end - first < 2) return 0
    const total = sum[end] - sum[first]
    return Math.max(0, squares[end] - squares[first] - (total * total) / (weight[end] - weight[first]))
  }
  let previous = Float64Array.from({ length: n + 1 }, (_, end) => (end ? spread(0, end) : 0))
  const chosen: Int32Array[] = []
  for (let j = 2; j <= k; j++) {
    const best = new Float64Array(n + 1).fill(Infinity)
    const from = new Int32Array(n + 1)
    const solve = (low: number, high: number, left: number, right: number) => {
      if (low > high) return
      const end = (low + high) >> 1
      for (let first = left; first <= Math.min(right, end - 1); first++) {
        const candidate = previous[first] + spread(first, end)
        if (candidate < best[end]) {
          best[end] = candidate
          from[end] = first
        }
      }
      solve(low, end - 1, left, from[end])
      solve(end + 1, high, from[end], right)
    }
    solve(j, n, j - 1, n - 1)
    chosen.push(from)
    previous = best
  }
  const starts: number[] = []
  for (let j = k, end = n; j >= 2; j--) {
    end = chosen[j - 2][end]
    starts.unshift(end)
  }
  return { distinct, starts: [0, ...starts] }
}

/**
 * Natural breaks (Fisher–Jenks): the boundaries that make the classes as tight as they can be,
 * minimising the squared deviation of every value from its own class mean. Every observation
 * counts, so a value that occurs often pulls a class towards it. The top class may be the maximum
 * alone (an outlier is a class of its own), so a boundary may equal the maximum here, though
 * never the minimum.
 */
export function naturalBreaks(sorted: readonly number[], classes: number): number[] {
  if (classes < 2 || sorted.length < 2) return []
  const { distinct, starts } = jenksPartition(sorted, classes)
  return starts.slice(1).map((start) => distinct[start])
}

/** The same classes by their highest value, the way desktop GIS lists them (see `upperClassBreaks`). */
export function naturalUpperBreaks(sorted: readonly number[], classes: number): number[] {
  if (!sorted.length) return []
  const { distinct, starts } = jenksPartition(sorted, classes)
  return [...starts.slice(1).map((start) => distinct[start - 1]), distinct[distinct.length - 1]]
}

/**
 * Standard deviation classes: one deviation wide and centred on the mean, so the legend reads as
 * distance from the average. An even count puts a boundary on the mean; an odd count lets the
 * middle class straddle it. Boundaries past the data are dropped, leaving the end classes to
 * hold the tails. Uses the population deviation.
 */
export function standardDeviationBreaks(sorted: readonly number[], classes: number): number[] {
  if (classes < 2 || sorted.length < 2) return []
  const mean = sorted.reduce((total, value) => total + value, 0) / sorted.length
  const deviation = Math.sqrt(sorted.reduce((total, value) => total + (value - mean) ** 2, 0) / sorted.length)
  if (!(deviation > 0)) return []
  return insideAscending(
    Array.from({ length: classes - 1 }, (_, index) => mean + (index + 1 - classes / 2) * deviation),
    sorted[0],
    sorted[sorted.length - 1],
  )
}

/**
 * Geometric classes: each boundary a constant multiple of the one before, for a column whose
 * values span orders of magnitude (areas, populations). Needs a positive minimum; returns `null`
 * otherwise, and the caller falls back to equal intervals.
 */
export function geometricBreaks(sorted: readonly number[], classes: number): number[] | null {
  if (classes < 2 || sorted.length < 2) return []
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  if (!(min > 0)) return null
  if (min === max) return []
  const ratio = (max / min) ** (1 / classes)
  return insideAscending(
    Array.from({ length: classes - 1 }, (_, index) => min * ratio ** (index + 1)),
    min,
    max,
  )
}
