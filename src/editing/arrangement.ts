import type { Geometry, Position } from 'geojson'
import Envelope from 'jsts/org/locationtech/jts/geom/Envelope.js'
import STRtree from 'jsts/org/locationtech/jts/index/strtree/STRtree.js'
import type { Coordinate } from './vertices.js'

/** A line or a ring as the places it goes through, those where others touch or cross it included. */
export type Course = { owner: number; part: number; ring: number; closed: boolean; area: boolean; at: number[] }
/** One pass along an edge: which course, from which of its places, and whether from the edge's lower place to its higher. */
export type Use = { course: number; step: number; up: boolean }
/** One pass through a place. `end` marks the first or last place of a line. */
export type Visit = { course: number; step: number; end: boolean }
/**
 * Geometries cut at every place where they meet. Positions within the tolerance of each other are one place, and a
 * line that passes a place within the tolerance goes through it, as topology in ArcGIS cracks and clusters vertices.
 * What two shapes have in common is then the same edge or place in both, and needs no measuring.
 */
export type Arrangement = {
  places: Coordinate[]
  courses: Course[]
  /** The points, by place. */
  dots: { owner: number; at: number }[]
  edges: Map<number, Use[]>
  visits: Map<number, Visit[]>
  edgeKey: (a: number, b: number) => number
}

const linesOf = (g: Geometry): { lines: Position[][][]; area: boolean } =>
  g.type === 'LineString'
    ? { lines: [[g.coordinates]], area: false }
    : g.type === 'MultiLineString'
      ? { lines: g.coordinates.map((line) => [line]), area: false }
      : g.type === 'Polygon'
        ? { lines: [g.coordinates], area: true }
        : g.type === 'MultiPolygon'
          ? { lines: g.coordinates, area: true }
          : { lines: [], area: false }

/** Numbers places, giving one that lies within the tolerance of another the other's number. */
export function placesWithin(tolerance: number) {
  const places: Coordinate[] = []
  const size = tolerance * 1000
  const columns = new Map<number, Map<number, number[]>>()
  const near = (x: number, y: number) => {
    let best = -1
    let least = tolerance
    const [i, j] = [Math.floor(x / size), Math.floor(y / size)]
    // Only close to the side of a cell can the next one hold a place in reach.
    const [left, right] = [x - i * size <= tolerance ? -1 : 0, (i + 1) * size - x <= tolerance ? 1 : 0]
    const [low, high] = [y - j * size <= tolerance ? -1 : 0, (j + 1) * size - y <= tolerance ? 1 : 0]
    for (let a = left; a <= right; a++) {
      const column = columns.get(i + a)
      if (!column) continue
      for (let b = low; b <= high; b++)
        for (const k of column.get(j + b) ?? []) {
          const away = Math.hypot(places[k][0] - x, places[k][1] - y)
          if (away <= least) {
            least = away
            best = k
          }
        }
    }
    return best
  }
  const add = (x: number, y: number) => {
    const known = near(x, y)
    if (known >= 0) return known
    const [i, j] = [Math.floor(x / size), Math.floor(y / size)]
    let column = columns.get(i)
    if (!column) columns.set(i, (column = new Map()))
    const cell = column.get(j)
    if (cell) cell.push(places.length)
    else column.set(j, [places.length])
    places.push([x, y])
    return places.length - 1
  }
  return { places, near, add }
}

/** How far along a segment, from 0 to 1, the place nearest to a point is, and how far the point is from it. */
export function alongSegment(p: Coordinate, a: Position, b: Position): { t: number; away: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
  return { t, away: Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) }
}

/** Boxes with a number each, found by a box that meets them. */
export function boxTree() {
  const tree = new STRtree()
  let count = 0
  return {
    add(west: number, south: number, east: number, north: number, item: number) {
      tree.insert(new Envelope(west, east, south, north), item as never)
      count++
    },
    query(west: number, south: number, east: number, north: number): number[] {
      if (!count) return []
      return (tree.query(new Envelope(west, east, south, north)) as unknown as { toArray(): number[] }).toArray()
    },
  }
}

/** All geometries need one planar coordinate system, or degrees throughout, and a tolerance above 0 in its units. */
export function arrange(geometries: readonly Geometry[], tolerance: number): Arrangement {
  if (!(tolerance > 0)) throw Error('Enter a tolerance above 0.')
  const { places, add } = placesWithin(tolerance)
  const courses: Course[] = []
  const dots: Arrangement['dots'] = []
  geometries.forEach((whole, owner) => {
    const take = (g: Geometry) => {
      if (g.type === 'GeometryCollection') return g.geometries.forEach(take)
      if (g.type === 'Point') return void dots.push({ owner, at: add(g.coordinates[0], g.coordinates[1]) })
      if (g.type === 'MultiPoint') return g.coordinates.forEach((p) => dots.push({ owner, at: add(p[0], p[1]) }))
      const { lines, area } = linesOf(g)
      lines.forEach((rings, part) =>
        rings.forEach((line, ring) => {
          const at: number[] = []
          for (const [x, y] of line) {
            const place = add(x, y)
            if (place !== at.at(-1)) at.push(place)
          }
          courses.push({ owner, part, ring, area, closed: at.length > 2 && at[0] === at.at(-1), at })
        }),
      )
    }
    take(whole)
  })

  const starts: number[] = []
  let total = 0
  for (const { at } of courses) {
    starts.push(total)
    total += Math.max(0, at.length - 1)
  }
  const [from, to] = [new Int32Array(total), new Int32Array(total)]
  const tree = boxTree()
  const box = (i: number) => {
    const [a, b] = [places[from[i]], places[to[i]]]
    return [Math.min(a[0], b[0]) - tolerance, Math.min(a[1], b[1]) - tolerance, Math.max(a[0], b[0]) + tolerance, Math.max(a[1], b[1]) + tolerance] as const // prettier-ignore
  }
  courses.forEach(({ at }, c) => {
    for (let s = 1; s < at.length; s++) {
      const i = starts[c] + s - 1
      from[i] = at[s - 1]
      to[i] = at[s]
      tree.add(...box(i), i)
    }
  })
  const cuts = new Map<number, number[]>()
  const cut = (i: number, place: number) => {
    if (place === from[i] || place === to[i]) return
    const list = cuts.get(i)
    if (list) list.push(place)
    else cuts.set(i, [place])
  }
  /** Cuts a segment at a place that lies on it. */
  const touch = (place: number, i: number) => {
    if (place === from[i] || place === to[i]) return true
    if (alongSegment(places[place], places[from[i]], places[to[i]]).away > tolerance) return false
    cut(i, place)
    return true
  }
  for (let i = 0; i < total; i++)
    for (const j of tree.query(...box(i))) {
      if (j <= i) continue
      const met = [touch(from[j], i), touch(to[j], i), touch(from[i], j), touch(to[i], j)]
      if (met.includes(true)) continue
      const [a, b, c, d] = [places[from[i]], places[to[i]], places[from[j]], places[to[j]]]
      const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]]
      const cross = rx * sy - ry * sx
      if (!cross) continue
      const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross
      const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue
      const place = add(a[0] + rx * t, a[1] + ry * t)
      cut(i, place)
      cut(j, place)
    }
  for (const { at } of dots) {
    const [x, y] = places[at]
    for (const i of tree.query(x - tolerance, y - tolerance, x + tolerance, y + tolerance)) touch(at, i)
  }
  courses.forEach((course, c) => {
    const whole: number[] = course.at.slice(0, 1)
    for (let s = 1; s < course.at.length; s++) {
      const i = starts[c] + s - 1
      const along = (cuts.get(i) ?? []).map((place) => ({
        place,
        t: alongSegment(places[place], places[from[i]], places[to[i]]).t,
      }))
      for (const { place } of along.sort((p, q) => p.t - q.t)) if (place !== whole.at(-1)) whole.push(place)
      if (to[i] !== whole.at(-1)) whole.push(to[i])
    }
    course.at = whole
  })

  const count = places.length
  const edgeKey = (a: number, b: number) => (a < b ? a * count + b : b * count + a)
  const edges = new Map<number, Use[]>()
  const visits = new Map<number, Visit[]>()
  const put = <T>(map: Map<number, T[]>, key: number, item: T) => {
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  courses.forEach(({ at, closed, area }, course) => {
    at.forEach((place, step) => {
      if (step) put(edges, edgeKey(at[step - 1], place), { course, step: step - 1, up: at[step - 1] < place })
      // A ring has no ends, and is at its first place once.
      if (area && closed && step === at.length - 1) return
      put(visits, place, { course, step, end: !area && (step === 0 || step === at.length - 1) })
    })
  })
  return { places, courses, dots, edges, visits, edgeKey }
}
