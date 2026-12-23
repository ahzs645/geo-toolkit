/**
 * Fixed-interval contours from a regular grid, for printing. Unlike the plan view's adaptive
 * contours, the interval is the one asked for; when the lines would exceed the segment budget the
 * interval doubles and the result says so, so a sheet never labels 20 m lines "10 m".
 * Lines are returned in grid coordinates (column, row of sample centres). No DOM or network access.
 */

export interface ValueGrid {
  width: number
  height: number
  /** Row-major from the top-left; NaN is no data. */
  values: Float32Array | Float64Array
}

export interface ContourLevel {
  level: number
  /** Every `indexEvery`-th interval from zero. */
  index: boolean
  lines: [number, number][][]
}

export interface ContourResult {
  interval: number
  /** True when the requested interval was doubled to stay within the budget. */
  widened: boolean
  /** Every how many intervals an index contour falls. */
  indexEvery: number
  levels: ContourLevel[]
}

/** Segments a printed sheet's contours may hold before the interval is widened. */
export const MAX_SHEET_CONTOUR_SEGMENTS = 250_000

function crossings(grid: ValueGrid, interval: number) {
  let total = 0
  const { width, height, values } = grid
  for (let row = 0; row < height - 1; row++)
    for (let col = 0; col < width - 1; col++) {
      const a = values[row * width + col],
        b = values[row * width + col + 1],
        c = values[(row + 1) * width + col + 1],
        d = values[(row + 1) * width + col]
      if (!(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c) && Number.isFinite(d))) continue
      total +=
        (Math.abs(Math.floor(a / interval) - Math.floor(b / interval)) +
          Math.abs(Math.floor(b / interval) - Math.floor(c / interval)) +
          Math.abs(Math.floor(c / interval) - Math.floor(d / interval)) +
          Math.abs(Math.floor(d / interval) - Math.floor(a / interval))) /
        2
    }
  return total
}

/** Joins segments that share an end into polylines. */
export function joinSegments(segments: [number, number][][]): [number, number][][] {
  const key = (p: [number, number]) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`
  const ends = new Map<string, number[]>()
  const keys = segments.map((segment, i) =>
    segment.map((p) => {
      const k = key(p)
      const list = ends.get(k)
      if (list) list.push(i)
      else ends.set(k, [i])
      return k
    }),
  )
  const used = new Uint8Array(segments.length)
  const lines: [number, number][][] = []
  const walk = (start: number, from: number) => {
    const line: [number, number][] = [segments[start][from]]
    let index = start,
      incoming = keys[start][from]
    while (!used[index]) {
      used[index] = 1
      const out = keys[index][0] === incoming ? 1 : 0
      line.push(segments[index][out])
      incoming = keys[index][out]
      const next = (ends.get(incoming) ?? []).filter((candidate) => !used[candidate])
      if (next.length !== 1) break
      index = next[0]
    }
    if (line.length > 1) lines.push(line)
  }
  // Open ends first, then the closed loops left over.
  segments.forEach((_, i) => {
    if (used[i]) return
    const open = keys[i].findIndex((k) => ends.get(k)?.length === 1)
    if (open >= 0) walk(i, open)
  })
  segments.forEach((_, i) => {
    if (!used[i]) walk(i, 0)
  })
  return lines
}

/**
 * Marching squares at `interval`, flagging every `indexEvery`-th level as an index contour. Cells
 * with any missing corner draw nothing: no line is invented across a gap.
 */
export function gridContours(grid: ValueGrid, interval: number, indexEvery = 2): ContourResult {
  if (!(interval > 0)) throw Error('The contour interval must be positive.')
  let used = interval
  while (crossings(grid, used) > MAX_SHEET_CONTOUR_SEGMENTS) used *= 2
  const { width, height, values } = grid
  const byLevel = new Map<number, [number, number][][]>()
  for (let row = 0; row < height - 1; row++)
    for (let col = 0; col < width - 1; col++) {
      const h = [
        values[row * width + col],
        values[row * width + col + 1],
        values[(row + 1) * width + col + 1],
        values[(row + 1) * width + col],
      ]
      if (!h.every(Number.isFinite)) continue
      const low = Math.min(...h),
        high = Math.max(...h)
      const corners: [number, number][] = [
        [col, row],
        [col + 1, row],
        [col + 1, row + 1],
        [col, row + 1],
      ]
      for (let level = (Math.floor(low / used) + 1) * used; level <= high; level += used) {
        const hits: [number, number][] = []
        for (let edge = 0; edge < 4; edge++) {
          const next = (edge + 1) % 4
          if (h[edge] < level === h[next] < level) continue
          const t = (level - h[edge]) / (h[next] - h[edge])
          hits.push([
            corners[edge][0] + (corners[next][0] - corners[edge][0]) * t,
            corners[edge][1] + (corners[next][1] - corners[edge][1]) * t,
          ])
        }
        const list = byLevel.get(level) ?? []
        if (hits.length === 2) list.push([hits[0], hits[1]])
        else if (hits.length === 4) {
          // Saddle: pair the crossings by the sign of the bilinear centre.
          const centre = h[0] * h[2] - h[1] * h[3] - level * (h[0] + h[2] - h[1] - h[3]) >= 0
          if (centre) list.push([hits[0], hits[1]], [hits[2], hits[3]])
          else list.push([hits[0], hits[3]], [hits[1], hits[2]])
        }
        if (list.length) byLevel.set(level, list)
      }
    }
  const step = used * indexEvery
  return {
    interval: used,
    widened: used !== interval,
    indexEvery,
    levels: [...byLevel]
      .sort((a, b) => a[0] - b[0])
      .map(([level, segments]) => ({
        level,
        index: Math.abs(level / step - Math.round(level / step)) < 1e-9,
        lines: joinSegments(segments),
      })),
  }
}

export interface ContourLinesOptions {
  /** Between one contour and the next, in the grid's units after `zFactor`. */
  interval: number
  /** Contours are this value plus and minus whole intervals. Default 0. */
  base?: number
  /** Multiplies every value first, for example 0.3048 from feet to metres. Default 1. */
  zFactor?: number
  /** Splits longer lines so that none has more vertices than this. */
  maxVertices?: number
}
export interface ContourLine {
  level: number
  /** Column and row of sample centres. A closed line repeats its first point. Higher ground is on the right. */
  line: [number, number][]
}
/** Vertices one call may make: past this a page runs out of memory. */
export const MAX_CONTOUR_VERTICES = 12_000_000

/**
 * Contour lines at exactly the interval asked for, as features rather than for a printed sheet. It
 * follows the method Esri documents for its Contour tool: every four samples get a middle value, their
 * mean, and lines run straight through the four triangles round it. Values equal to a level count as
 * above it, so lines never cross or branch. Nothing is drawn beside a missing value, nor past the
 * outermost samples. Lines come lowest level first.
 */
export function contourLines(grid: ValueGrid, options: ContourLinesOptions): ContourLine[] {
  const { interval, base = 0, zFactor = 1, maxVertices } = options
  if (!(interval > 0) || !Number.isFinite(interval)) throw Error('The contour interval must be positive.')
  if (!Number.isFinite(base)) throw Error('The base contour must be a number.')
  if (!Number.isFinite(zFactor) || zFactor === 0) throw Error('The z factor must be a number other than 0.')
  if (maxVertices !== undefined && !(maxVertices >= 2)) throw Error('Lines need at least 2 vertices each.')
  const { width, height, values } = grid
  if (values.length !== width * height) throw Error('The grid does not hold width x height values.')
  // Crossings are named by the edge they are on: along a row, down a column, or from a corner to the middle.
  const cells = width * height
  type Level = { from: number[]; to: number[]; at: Map<number, [number, number]> }
  const levels = new Map<number, Level>()
  let vertices = 0
  const h = new Float64Array(5)
  for (let row = 0; row < height - 1; row++)
    for (let col = 0; col < width - 1; col++) {
      const i = row * width + col
      h[0] = values[i] * zFactor
      h[1] = values[i + 1] * zFactor
      h[2] = values[i + width + 1] * zFactor
      h[3] = values[i + width] * zFactor
      const low = Math.min(h[0], h[1], h[2], h[3]),
        high = Math.max(h[0], h[1], h[2], h[3])
      if (low === high || !Number.isFinite(low) || !Number.isFinite(high)) continue
      let k = Math.floor((low - base) / interval)
      while (base + k * interval <= low) k++
      if (base + k * interval > high) continue
      h[4] = (h[0] + h[1] + h[2] + h[3]) / 4
      for (; base + k * interval <= high; k++) {
        const level = base + k * interval
        let found = levels.get(k)
        if (!found) levels.set(k, (found = { from: [], to: [], at: new Map() }))
        const { from, to, at } = found
        for (let side = 0; side < 4; side++) {
          const next = (side + 1) % 4
          const a = h[side] >= level,
            b = h[next] >= level,
            m = h[4] >= level
          if (a === b && b === m) continue
          // The corner alone on its side of the level; the line cuts the two edges that leave it.
          const cut = (p: number, q: number) => {
            const key =
              q === 4 || p === 4
                ? cells * (2 + (q === 4 ? p : q)) + i
                : side === 0
                  ? i
                  : side === 2
                    ? i + width
                    : side === 1
                      ? cells + i + 1
                      : cells + i
            if (!at.has(key)) {
              const t = (level - h[p]) / (h[q] - h[p])
              const px = p === 4 ? 0.5 : p === 1 || p === 2 ? 1 : 0,
                py = p === 4 ? 0.5 : p > 1 ? 1 : 0,
                qx = q === 4 ? 0.5 : q === 1 || q === 2 ? 1 : 0,
                qy = q === 4 ? 0.5 : q > 1 ? 1 : 0
              at.set(key, [col + px + (qx - px) * t, row + py + (qy - py) * t])
              if (++vertices > MAX_CONTOUR_VERTICES)
                throw Error('This interval makes too many contour lines. Choose a larger interval.')
            }
            return key
          }
          const [alone, second, third] =
            a !== b && a !== m ? [side, next, 4] : b !== a && b !== m ? [next, 4, side] : [4, side, next]
          const one = cut(alone, second),
            two = cut(alone, third)
          const above = alone === side ? a : alone === next ? b : m
          from.push(above ? one : two)
          to.push(above ? two : one)
        }
      }
    }
  const lines: ContourLine[] = []
  for (const k of [...levels.keys()].sort((a, b) => a - b)) {
    const { from, to, at } = levels.get(k)!
    levels.delete(k)
    const after = new Map<number, number>()
    const ends = new Set(to)
    from.forEach((key, i) => after.set(key, to[i]))
    const walk = (start: number) => {
      const line: [number, number][] = [at.get(start)!]
      let key = start
      for (let next = after.get(key); next !== undefined; next = after.get(key)) {
        after.delete(key)
        const point = at.get(next)!,
          last = line[line.length - 1]
        // A level that equals a sample is met on several edges at that one point.
        if (Math.abs(point[0] - last[0]) > 1e-9 || Math.abs(point[1] - last[1]) > 1e-9) line.push(point)
        key = next
      }
      if (line.length < 2) return
      const level = base + k * interval,
        step = (maxVertices ?? line.length) - 1
      for (let i = 0; i < line.length - 1; i += step) lines.push({ level, line: line.slice(i, i + step + 1) })
    }
    // Lines that end at the edge or at missing values, then the closed ones.
    for (const key of from) if (!ends.has(key)) walk(key)
    for (const key of from) if (after.has(key)) walk(key)
  }
  return lines
}
