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

type Level = { from: number[]; to: number[]; at: Map<number, [number, number]> }
/** The pieces of every contour, by how many intervals it lies from the base. Higher ground is on the right. */
function contourPieces(grid: ValueGrid, options: Pick<ContourLinesOptions, 'interval' | 'base' | 'zFactor'>) {
  const { interval, base = 0, zFactor = 1 } = options
  if (!(interval > 0) || !Number.isFinite(interval)) throw Error('The contour interval must be positive.')
  if (!Number.isFinite(base)) throw Error('The base contour must be a number.')
  if (!Number.isFinite(zFactor) || zFactor === 0) throw Error('The z factor must be a number other than 0.')
  const { width, height, values } = grid
  if (values.length !== width * height) throw Error('The grid does not hold width x height values.')
  // Crossings are named by the edge they are on: along a row, down a column, or from a corner to the middle.
  const cells = width * height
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
  return levels
}

/**
 * Contour lines at exactly the interval asked for, as features rather than for a printed sheet. It
 * follows the method Esri documents for its Contour tool: every four samples get a middle value, their
 * mean, and lines run straight through the four triangles round it. Values equal to a level count as
 * above it, so lines never cross or branch. Nothing is drawn beside a missing value, nor past the
 * outermost samples. Lines come lowest level first.
 */
export function contourLines(grid: ValueGrid, options: ContourLinesOptions): ContourLine[] {
  const { interval, base = 0, maxVertices } = options
  if (maxVertices !== undefined && !(maxVertices >= 2)) throw Error('Lines need at least 2 vertices each.')
  const levels = contourPieces(grid, options)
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

export interface ContourPolygonsOptions extends Pick<ContourLinesOptions, 'interval' | 'base' | 'zFactor'> {
  /**
   * `band` (the default): areas side by side, each from one contour to the next. `shell`: each from
   * the lowest value up to a contour. `shell-up`: each from a contour up to the highest value.
   */
  type?: 'band' | 'shell' | 'shell-up'
}
export interface ContourPolygon {
  /** The lowest and highest contour bounding it, or the grid's own lowest and highest value at the ends. */
  min: number
  max: number
  /** Polygons of closed rings, the outline first and then its holes, in columns and rows of sample centres. */
  polygons: [number, number][][][]
}
/** Rings as walked, with the inside on the right, into outlines with their holes. */
function nestRings(rings: [number, number][][]) {
  type Ring = {
    ring: [number, number][]
    area: number
    box: [number, number, number, number]
    inside: [number, number]
  }
  const outlines: (Ring & { holes: [number, number][][] })[] = []
  const holes: Ring[] = []
  for (const ring of rings) {
    let area = 0,
      longest = -1,
      inside: [number, number] = ring[0]!
    const box: Ring['box'] = [Infinity, Infinity, -Infinity, -Infinity]
    for (let i = 0; i < ring.length - 1; i++) {
      const [x0, y0] = ring[i]!,
        [x1, y1] = ring[i + 1]!
      // From the ring's own start, so that large coordinates lose nothing.
      area += (x0 - ring[0]![0]) * (y1 - ring[0]![1]) - (x1 - ring[0]![0]) * (y0 - ring[0]![1])
      box[0] = Math.min(box[0], x0)
      box[1] = Math.min(box[1], y0)
      box[2] = Math.max(box[2], x0)
      box[3] = Math.max(box[3], y0)
      const length = (x1 - x0) ** 2 + (y1 - y0) ** 2
      // Rings may share a corner but not the middle of a side.
      if (length > longest) {
        longest = length
        inside = [(x0 + x1) / 2, (y0 + y1) / 2]
      }
    }
    if (Math.abs(area) < 1e-12) continue
    ring.reverse()
    if (area > 0) outlines.push({ ring, area, box, inside, holes: [] })
    else holes.push({ ring, area, box, inside })
  }
  outlines.sort((a, b) => a.area - b.area)
  const holds = (ring: [number, number][], [x, y]: [number, number]) => {
    let odd = false
    for (let i = 0; i < ring.length - 1; i++) {
      const [x0, y0] = ring[i]!,
        [x1, y1] = ring[i + 1]!
      if (y0 > y !== y1 > y && x < x0 + ((y - y0) / (y1 - y0)) * (x1 - x0)) odd = !odd
    }
    return odd
  }
  for (const hole of holes) {
    const [x, y] = hole.inside
    const around = outlines.find(
      ({ ring, area, box }) =>
        area > -hole.area && x >= box[0] && y >= box[1] && x <= box[2] && y <= box[3] && holds(ring, hole.inside),
    )
    around?.holes.push(hole.ring)
  }
  return outlines.map(({ ring, holes }) => [ring, ...holes])
}

/**
 * The areas between contours, with the types Esri documents for its Contour tool. Their sides are the
 * lines of `contourLines`, carried on level from the outermost samples to the grid's edge, half a
 * sample further. Missing values are left out, back to the samples beside them. Rings run
 * anticlockwise round an area on a map whose rows run south. Lowest first; one entry an area.
 */
export function contourPolygons(grid: ValueGrid, options: ContourPolygonsOptions): ContourPolygon[] {
  const { interval, base = 0, zFactor = 1, type = 'band' } = options
  if (grid.values.length !== grid.width * grid.height) throw Error('The grid does not hold width x height values.')
  // One more sample all round repeats the outermost ones; it is drawn half as far out.
  const width = grid.width + 2,
    height = grid.height + 2
  const values = new Float64Array(width * height)
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++)
      values[row * width + col] =
        grid.values[
          Math.min(Math.max(row - 1, 0), grid.height - 1) * grid.width + Math.min(Math.max(col - 1, 0), grid.width - 1)
        ]!
  const place = (v: number, size: number) => (v < 1 ? v / 2 - 0.5 : v > size ? size - 1 + (v - size) / 2 : v - 1)
  const levels = contourPieces({ width, height, values }, options)

  const cells = width * height
  const whole = new Uint8Array(cells)
  let min = Infinity,
    max = -Infinity
  for (let row = 0; row < height - 1; row++)
    for (let col = 0; col < width - 1; col++) {
      const i = row * width + col
      const corners = [values[i]!, values[i + 1]!, values[i + width + 1]!, values[i + width]!]
      if (!corners.every(Number.isFinite)) continue
      whole[i] = 1
      for (const value of corners) {
        min = Math.min(min, value * zFactor)
        max = Math.max(max, value * zFactor)
      }
    }
  if (min > max) return []
  const bandOf = (value: number) => {
    let k = Math.floor((value - base) / interval)
    while (base + (k + 1) * interval <= value) k++
    while (base + k * interval > value) k--
    return k
  }
  const first = bandOf(min),
    end = bandOf(max)
  // A highest value that is itself a contour closes the area below it.
  const last = end > first && base + end * interval === max ? end - 1 : end

  // The edge of everything, in pieces by band. Crossings take their contour into their name; corners need not.
  const stride = cells * 10
  const crossing = (k: number, key: number) => (k - first + 1) * stride + key
  const corners = new Map<number, [number, number]>()
  const outer = new Map<number, number[]>()
  const isWhole = (row: number, col: number) =>
    row >= 0 && col >= 0 && row < height - 1 && col < width - 1 && !!whole[row * width + col]
  const across = [[-1, 0], [0, 1], [1, 0], [0, -1]] as const // prettier-ignore
  const offset = [[0, 0], [0, 1], [1, 1], [1, 0]] as const // prettier-ignore
  for (let row = 0; row < height - 1; row++)
    for (let col = 0; col < width - 1; col++) {
      if (!whole[row * width + col]) continue
      const i = row * width + col
      const corner = (side: number) => {
        const r = row + offset[side]![0],
          c = col + offset[side]![1]
        // Where only two cells meet, corner to corner, each keeps its own.
        const northWest = isWhole(r - 1, c - 1),
          northEast = isWhole(r - 1, c)
        const pinched = northWest === isWhole(r, c) && northEast === isWhole(r, c - 1) && northWest !== northEast
        const id = cells * 6 + (r * width + c) * 4 + (pinched ? side : 0)
        corners.set(id, [c, r])
        return id
      }
      for (let side = 0; side < 4; side++) {
        if (isWhole(row + across[side]![0], col + across[side]![1])) continue
        const next = (side + 1) % 4
        const value = (n: number) => values[(row + offset[n]![0]) * width + col + offset[n]![1]]! * zFactor
        const from = bandOf(value(side)),
          to = bandOf(value(next))
        const key = side === 0 ? i : side === 2 ? i + width : side === 1 ? cells + i + 1 : cells + i
        let at = corner(side)
        for (let k = from; ; k += Math.sign(to - from)) {
          const on = k === to ? corner(next) : crossing(to > from ? k + 1 : k, key)
          const pieces = outer.get(k)
          if (pieces) pieces.push(at, on)
          else outer.set(k, [at, on])
          at = on
          if (k === to) break
        }
      }
    }
  const pointOf = (id: number): [number, number] =>
    id < stride ? corners.get(id)! : levels.get(Math.floor(id / stride) + first - 1)!.at.get(id % stride)!

  /** Everything from one contour up to, not including, another. */
  const area = (from: number, to: number) => {
    const after = new Map<number, number>()
    for (let k = from; k < to; k++) {
      const pieces = outer.get(k) ?? []
      for (let i = 0; i < pieces.length; i += 2) after.set(pieces[i]!, pieces[i + 1]!)
    }
    const low = levels.get(from),
      high = levels.get(to)
    if (from > first && low) low.from.forEach((key, i) => after.set(crossing(from, key), crossing(from, low.to[i]!)))
    if (to <= last && high) high.to.forEach((key, i) => after.set(crossing(to, key), crossing(to, high.from[i]!)))
    // Only samples and the middles of four can be met more than once: elsewhere no two lines share a point.
    const nameOf = ([x, y]: [number, number]) =>
      Number.isInteger(x * 2) && Number.isInteger(y * 2) ? x * 4 * height + y * 2 : -1
    // Where flat ground at the level has no width, its two sides run back along each other: both go.
    const names = cells * 4 + 4 * height
    const sides = new Map<number, number>()
    for (const [a, b] of after) {
      const from = nameOf(pointOf(a)),
        on = from < 0 ? -1 : nameOf(pointOf(b))
      if (on < 0 || from === on) continue
      const other = sides.get(on * names + from)
      if (other === undefined) sides.set(from * names + on, a)
      else {
        const back = after.get(other)!
        sides.delete(on * names + from)
        after.set(other, b)
        after.set(a, back)
      }
    }
    const points: [number, number][] = [],
      following: number[] = [],
      before: number[] = []
    for (const start of after.keys()) {
      const head = points.length
      let id = start
      for (let next = after.get(id); next !== undefined; next = after.get(id)) {
        after.delete(id)
        id = next
        const point = pointOf(id),
          last = points[points.length - 1]
        if (points.length > head && Math.abs(point[0] - last![0]) < 1e-9 && Math.abs(point[1] - last![1]) < 1e-9)
          continue
        points.push(point)
      }
      const tail = points[points.length - 1]!
      if (
        points.length > head + 1 &&
        Math.abs(tail[0] - points[head]![0]) < 1e-9 &&
        Math.abs(tail[1] - points[head]![1]) < 1e-9
      )
        points.pop()
      if (points.length < head + 3) points.length = head
      for (let i = head; i < points.length; i++) {
        following.push(i + 1 === points.length ? head : i + 1)
        before.push(i === head ? points.length - 1 : i - 1)
      }
    }
    // Where lines meet at a point, each goes on along the side of the ground it came along, on its right.
    const meetings = new Map<number, number[]>()
    points.forEach((point, i) => {
      const name = nameOf(point)
      if (name < 0) return
      const met = meetings.get(name)
      if (met) met.push(i)
      else meetings.set(name, [i])
    })
    const onward = [...following]
    const towards = (i: number, to: number) =>
      Math.atan2(points[to]![1] - points[i]![1], points[to]![0] - points[i]![0])
    for (const met of meetings.values()) {
      if (met.length < 2) continue
      for (const i of met) {
        const back = towards(i, before[i]!)
        let least = Infinity
        for (const j of met) {
          let turn = back - towards(j, following[j]!)
          while (turn <= 1e-12) turn += 2 * Math.PI
          if (turn < least) {
            least = turn
            onward[i] = following[j]!
          }
        }
      }
    }
    const rings: [number, number][][] = []
    const done = new Uint8Array(points.length)
    const close = (ring: [number, number][]) => {
      if (ring.length < 3) return
      const placed = ring.map(([x, y]): [number, number] => [place(x, grid.width), place(y, grid.height)])
      rings.push([...placed, [...placed[0]!]])
    }
    for (let start = 0; start < points.length; start++) {
      const line: [number, number][] = []
      const met = new Map<number, number>()
      for (let i = start; !done[i]; i = onward[i]!) {
        done[i] = 1
        const point = points[i]!,
          name = nameOf(point)
        const earlier = name < 0 ? undefined : met.get(name)
        if (earlier === undefined) {
          if (name >= 0) met.set(name, line.length)
          line.push(point)
          continue
        }
        // Ground that meets itself at a point has a hole there.
        const loop = line.splice(earlier + 1)
        for (const each of loop) met.delete(nameOf(each))
        close([point, ...loop])
      }
      close(line)
    }
    return nestRings(rings)
  }
  const found: ContourPolygon[] = []
  for (let k = first; k <= last; k++) {
    const from = type === 'shell' ? first : k,
      to = type === 'shell-up' ? last : k
    const polygons = area(from, to === last ? end + 1 : to + 1)
    if (!polygons.length) continue
    found.push({
      min: from === first ? min : base + from * interval,
      max: to === last ? max : base + (to + 1) * interval,
      polygons,
    })
  }
  return found
}
