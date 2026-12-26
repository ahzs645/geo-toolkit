import type { Geometry, LineString, MultiLineString, Point, Polygon, Position } from 'geojson'
import inside from '@turf/boolean-point-in-polygon'
import { buildFaces, dissolve, explode, planarArea, type Path, type Surface } from './geometry.js'
import type { Coordinate } from './vertices.js'

/** The corners and sides of a box that it is stretched by. */
export const boxHandles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type BoxHandle = (typeof boxHandles)[number]

const isSurface = (g: Geometry): g is Surface => g.type === 'Polygon' || g.type === 'MultiPolygon'
const isPath = (g: Geometry): g is Path => g.type === 'LineString' || g.type === 'MultiLineString'
const partsOf = (g: Path) => (g.type === 'LineString' ? [g.coordinates] : g.coordinates)
const pathOf = (parts: Position[][]): Path =>
  parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts }
const same = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1]

/** The geometry with every position changed. Heights and measures after the first two numbers stay. */
export function mapPositions<T extends Geometry>(geometry: T, change: (point: Coordinate) => Coordinate): T {
  const at = (p: Position): Position => [...change([p[0], p[1]]), ...p.slice(2)]
  const deep = (value: unknown): unknown =>
    typeof (value as Position)[0] === 'number' ? at(value as Position) : (value as unknown[]).map(deep)
  if (geometry.type === 'GeometryCollection')
    return { ...geometry, geometries: geometry.geometries.map((child) => mapPositions(child, change)) }
  return { ...geometry, coordinates: deep(geometry.coordinates) }
}
export const moveGeometry = <T extends Geometry>(geometry: T, dx: number, dy: number): T =>
  mapPositions(geometry, ([x, y]) => [x + dx, y + dy])
/** Turns counter-clockwise, as angles run in mathematics and in ArcGIS Pro's Rotate tool. */
export function rotateGeometry<T extends Geometry>(geometry: T, degrees: number, [cx, cy]: Coordinate): T {
  const angle = (degrees * Math.PI) / 180
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  return mapPositions(geometry, ([x, y]) => [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ])
}
export function scaleGeometry<T extends Geometry>(geometry: T, factor: number, [cx, cy]: Coordinate): T {
  if (!(factor > 0) || !Number.isFinite(factor)) throw Error('Enter a scale factor above 0.')
  return mapPositions(geometry, ([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor])
}
/** Grows each way by a factor of its own from a point that stays. A factor under 0 also mirrors. */
export function stretchGeometry<T extends Geometry>(geometry: T, [fx, fy]: Coordinate, [cx, cy]: Coordinate): T {
  if (![fx, fy].every((f) => f && Number.isFinite(f))) throw Error('Enter scale factors other than 0.')
  return mapPositions(geometry, ([x, y]) => [cx + (x - cx) * fx, cy + (y - cy) * fy])
}
/** The upright box round some geometries: west, south, east, north. */
export function boxOfGeometries(geometries: Geometry[]): [number, number, number, number] {
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const geometry of geometries)
    mapPositions(geometry, (p) => {
      box[0] = Math.min(box[0], p[0])
      box[1] = Math.min(box[1], p[1])
      box[2] = Math.max(box[2], p[0])
      box[3] = Math.max(box[3], p[1])
      return p
    })
  return box
}
/** The middle of the box round some geometries, which they turn and grow about. */
export function centreOf(geometries: Geometry[]): Coordinate {
  const box = boxOfGeometries(geometries)
  if (!Number.isFinite(box[0])) throw Error('Select a feature first.')
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]
}
/** What moves when one of the eight handles of a box is dragged: the factors each way and the point that stays. */
export function stretchBy(
  [west, south, east, north]: readonly [number, number, number, number],
  handle: BoxHandle,
  to: Coordinate,
  keepShape = false,
): { factors: Coordinate; about: Coordinate } {
  const left = handle.includes('w')
  const low = handle.includes('s')
  const about: Coordinate = [left ? east : west, low ? north : south]
  const share = (at: number, from: number, was: number) => (was === from ? 1 : (at - from) / (was - from) || 1e-6)
  let fx = /[ew]/.test(handle) ? share(to[0], about[0], left ? west : east) : 1
  let fy = /[ns]/.test(handle) ? share(to[1], about[1], low ? south : north) : 1
  if (keepShape) {
    const most =
      handle.length > 1 ? Math.max(Math.abs(fx), Math.abs(fy)) : /[ew]/.test(handle) ? Math.abs(fx) : Math.abs(fy)
    ;[fx, fy] = [most * Math.sign(fx), most * Math.sign(fy)]
  }
  return { factors: [fx, fy], about }
}

/** A rectangle from one side, `a` to `b`, and a point the opposite side goes through. */
export function rectangleSketch(a: Coordinate, b: Coordinate, through: Coordinate): Coordinate[] {
  const [ux, uy] = [b[0] - a[0], b[1] - a[1]]
  const length = Math.hypot(ux, uy)
  if (!length) throw Error('Choose two different points for the first side.')
  const off = ((through[0] - a[0]) * -uy + (through[1] - a[1]) * ux) / length
  if (!off) throw Error('Choose a point beside the first side.')
  const [ox, oy] = [(-uy / length) * off, (ux / length) * off]
  return [a, b, [b[0] + ox, b[1] + oy], [a[0] + ox, a[1] + oy]]
}
/** The corners that stand for a circle, `sides` of them. */
export function circleSketch(centre: Coordinate, edge: Coordinate, sides = 72): Coordinate[] {
  const radius = Math.hypot(edge[0] - centre[0], edge[1] - centre[1])
  if (!radius) throw Error('Choose a point away from the centre.')
  const start = Math.atan2(edge[1] - centre[1], edge[0] - centre[0])
  return Array.from({ length: sides }, (_, i) => {
    const angle = start + (i / sides) * 2 * Math.PI
    return [centre[0] + radius * Math.cos(angle), centre[1] + radius * Math.sin(angle)]
  })
}

/** The corners that stand for an ellipse in the box between two places, `sides` of them. */
export function ellipseSketch(a: Coordinate, b: Coordinate, sides = 72): Coordinate[] {
  const [rx, ry] = [Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2]
  if (!rx || !ry) throw Error('Choose two corners of a box.')
  return Array.from({ length: sides }, (_, i) => {
    const angle = (i / sides) * 2 * Math.PI
    return [(a[0] + b[0]) / 2 + rx * Math.cos(angle), (a[1] + b[1]) / 2 + ry * Math.sin(angle)]
  })
}

/** Where two segments meet, as shares of each. Null for parallel ones and for those that miss. */
function crossing(a: Position, b: Position, c: Position, d: Position): [number, number] | null {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]]
  const cross = rx * sy - ry * sx
  // Parallel is a matter of angle, whatever the lengths and units.
  if (Math.abs(cross) <= 1e-12 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return null
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross
  // A cutter that was snapped to the line ends on it, give or take the last digits.
  const near = (v: number) => v >= -1e-9 && v <= 1 + 1e-9
  return near(t) && near(u) ? [Math.min(1, Math.max(0, t)), Math.min(1, Math.max(0, u))] : null
}
type Meeting = { on: number; by: number; at: Coordinate }
/** Where a line meets another, in order along the first. `on` and `by` are a segment's number and the share of it. */
function meetings(line: Position[], other: Position[]): Meeting[] {
  const found: Meeting[] = []
  for (let i = 1; i < line.length; i++)
    for (let j = 1; j < other.length; j++) {
      const hit = crossing(line[i - 1], line[i], other[j - 1], other[j])
      if (!hit) continue
      const [t, u] = hit
      const [a, b] = [line[i - 1], line[i]]
      // On a corner it is the corner itself, not a sum that comes close to it.
      const at: Coordinate =
        t < 1e-9 ? [a[0], a[1]] : t > 1 - 1e-9 ? [b[0], b[1]] : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
      found.push({ on: i - 1 + t, by: j - 1 + u, at })
    }
  return found.sort((a, b) => a.on - b.on).filter((m, i, all) => !i || !same(m.at, all[i - 1].at))
}
/** The stretch of a line between two places on it, in that direction. */
function stretch(line: Position[], from: Meeting | null, to: Meeting | null): Position[] {
  const [low, high] = [from?.on ?? -Infinity, to?.on ?? Infinity]
  const between = line.filter((_, i) => i > low && i < high)
  const all = [...(from ? [from.at] : []), ...between, ...(to ? [to.at] : [])]
  return all.filter((p, i) => !i || !same(p, all[i - 1]))
}

/** Cuts a line wherever the cutter meets it. */
export function splitPath(path: Path, cutter: LineString): LineString[] {
  const pieces = partsOf(path).flatMap((part) => {
    const cuts = [null, ...meetings(part, cutter.coordinates), null]
    return cuts
      .slice(1)
      .map((cut, i) => stretch(part, cuts[i], cut))
      .filter((piece) => piece.length > 1)
  })
  if (pieces.length <= partsOf(path).length)
    throw Error('The sketch does not cut the line. Draw it across, away from the line’s ends.')
  return pieces.map((coordinates) => ({ type: 'LineString', coordinates }))
}

const outside = (face: Polygon, areas: Surface[]) => !areas.some((area) => inside(pointIn(face), area))
/** A point inside a face that `buildFaces` made: such a face has no crossings, so a sliver off one of its edges will do. */
function pointIn(face: Polygon): Point {
  const ring = face.coordinates[0]
  let best: Coordinate | null = null
  let width = 0
  const ys = [...new Set(ring.map((p) => p[1]))].sort((a, b) => a - b)
  // The widest stretch along a line half-way between two corners' heights, holes left out.
  for (let i = 1; i < ys.length; i++) {
    const y = (ys[i - 1] + ys[i]) / 2
    const xs = face.coordinates
      .flatMap((r) =>
        r.slice(1).flatMap((b, k) => {
          const a = r[k]
          return a[1] > y !== b[1] > y ? [a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])] : []
        }),
      )
      .sort((a, b) => a - b)
    for (let k = 1; k < xs.length; k += 2) {
      const size = Math.min(xs[k] - xs[k - 1], ys[i] - ys[i - 1])
      if (size > width) {
        width = size
        best = [(xs[k - 1] + xs[k]) / 2, y]
      }
    }
  }
  if (!best) throw Error('Polygon has no area.')
  return { type: 'Point', coordinates: best }
}
const ringsOf = (g: Surface): LineString[] =>
  explode(g).flatMap((p) => p.coordinates.map((coordinates) => ({ type: 'LineString' as const, coordinates })))
/**
 * A line that goes a hair past both of its ends. A point that was snapped to an edge lies beside it by the last digit,
 * so a cutter that ends there would not meet the edge. The points of the line stay where they are.
 */
export function pastEnds(path: LineString): LineString {
  const points = path.coordinates
  const beyond = (from: Position, end: Position): Position => [
    end[0] + (end[0] - from[0]) * 1e-7,
    end[1] + (end[1] - from[1]) * 1e-7,
  ]
  return {
    type: 'LineString',
    coordinates: [beyond(points[1], points[0]), ...points, beyond(points.at(-2)!, points.at(-1)!)],
  }
}
/** The faces a sketch closes beside some areas: not in them, and not there without the sketch. */
function closedBy(sketch: LineString, areas: Surface[]) {
  const rings = areas.flatMap(ringsOf)
  const before = buildFaces(rings).filter((face) => outside(face, areas))
  return buildFaces([pastEnds(sketch), ...rings]).filter((face) => {
    if (!outside(face, areas)) return false
    const at = pointIn(face)
    const whole = before.find((old) => inside(at, old))
    return !whole || planarArea(face) < planarArea(whole) * (1 - 1e-9)
  })
}
/** The polygon between a sketch and the areas that it starts and ends on, as Auto Complete Polygon makes it. */
export function completePolygon(sketch: LineString, neighbours: Surface[]): Surface {
  const faces = neighbours.length ? closedBy(sketch, neighbours) : []
  if (!faces.length) throw Error('The sketch closes no area. Start and end it on the edges of polygons that are there.')
  return dissolve(faces)
}

/**
 * Gives a line or an area the course of a sketch between the first and the last place where they meet. An area gains
 * what the sketch closes outside it. Cut in two, it keeps the larger piece.
 */
export function reshapeGeometry<T extends Path | Surface>(geometry: T, sketch: LineString): Path | Surface {
  const missed = Error('The sketch has to cross the edge of the feature at least twice.')
  if (isPath(geometry)) {
    let done = false
    const parts = partsOf(geometry).map((part) => {
      const hits = meetings(part, sketch.coordinates)
      const [first, last] = [hits[0], hits.at(-1)]
      if (hits.length < 2 || !first || !last) return part
      done = true
      const back = first.by > last.by
      const [from, to] = back ? [last, first] : [first, last]
      const course = sketch.coordinates.filter((_, i) => i > from.by && i < to.by)
      const all = [...stretch(part, null, first), ...(back ? course.reverse() : course), ...stretch(part, last, null)]
      return all.filter((p, i) => !i || !same(p, all[i - 1]))
    })
    if (!done) throw missed
    return pathOf(parts)
  }
  let done = false
  const parts = explode(geometry as Surface).map((part): Surface => {
    const [largest, ...rest] = buildFaces([pastEnds(sketch)], part).sort((a, b) => planarArea(b) - planarArea(a))
    const gained = closedBy(sketch, [part]).filter((face) => touches(face, largest))
    if (!rest.length && !gained.length) return part
    done = true
    return dissolve([largest, ...gained])
  })
  if (!done) throw missed
  return parts.length === 1 ? parts[0] : dissolve(parts)
}
/** Whether two faces have an edge in common. Faces of one set of lines meet corner to corner. */
function touches(a: Polygon, b: Polygon) {
  const key = (p: Position, q: Position) =>
    p[0] < q[0] || (p[0] === q[0] && p[1] < q[1])
      ? `${p[0]},${p[1]} ${q[0]},${q[1]}`
      : `${q[0]},${q[1]} ${p[0]},${p[1]}`
  const edges = (g: Polygon) => g.coordinates.flatMap((ring) => ring.slice(1).map((p, i) => key(ring[i], p)))
  const mine = new Set(edges(a))
  return edges(b).some((edge) => mine.has(edge))
}

/** One feature from several of a kind: areas dissolve, lines that end where another starts run on, points gather. */
export function mergeGeometries(geometries: Geometry[]): Geometry {
  if (geometries.length < 2) throw Error('Select at least two features to merge.')
  if (geometries.every(isSurface)) return dissolve(geometries)
  if (geometries.every(isPath)) {
    const parts = geometries.flatMap(partsOf).map((part) => [...part])
    for (let i = 0; i < parts.length; i++)
      for (let j = i + 1; j < parts.length; j++) {
        const [a, b] = [parts[i], parts[j]]
        if (same(a.at(-1)!, b.at(-1)!) || same(a[0], b[0])) b.reverse()
        if (same(a.at(-1)!, b[0])) parts[i] = [...a, ...b.slice(1)]
        else if (same(b.at(-1)!, a[0])) parts[i] = [...b, ...a.slice(1)]
        else continue
        parts.splice(j, 1)
        // The longer line may now meet one that was passed over.
        j = i
      }
    return pathOf(parts) as LineString | MultiLineString
  }
  if (geometries.every((g) => g.type === 'Point' || g.type === 'MultiPoint'))
    return {
      type: 'MultiPoint',
      coordinates: geometries.flatMap((g) =>
        g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates : [],
      ),
    }
  throw Error('Merge features of one kind.')
}

/** Whether a place is in an area, or on its edge. */
export const containsPoint = (area: Surface, point: Coordinate): boolean =>
  inside({ type: 'Point', coordinates: point }, area)

export const snapKinds = ['point', 'endpoint', 'vertex', 'intersection', 'edge'] as const
export type SnapKind = (typeof snapKinds)[number]
/** `from` counts the geometries: the one that the place belongs to. */
export type Snap = { point: Coordinate; kind: SnapKind; from: number }
/**
 * The nearest place to snap to within `pixels`, or null. A point, an end, a corner or a crossing in reach goes before
 * an edge, which is nearly always closer. `project` gives the screen position of a coordinate.
 */
export function findSnap(
  point: Coordinate,
  geometries: Iterable<Geometry>,
  project: (point: Coordinate) => { x: number; y: number },
  { pixels = 10, kinds = snapKinds }: { pixels?: number; kinds?: readonly SnapKind[] } = {},
): Snap | null {
  const on = (kind: SnapKind) => kinds.includes(kind)
  const origin = project(point)
  let corner: (Snap & { away: number }) | null = null
  let edge: (Snap & { away: number }) | null = null
  const near: [Position, Position][] = []
  let from = -1
  const offer = (at: Position, kind: SnapKind) => {
    const p = project([at[0], at[1]])
    const away = Math.hypot(p.x - origin.x, p.y - origin.y)
    if (away <= pixels && (!corner || away < corner.away)) corner = { point: [at[0], at[1]], kind, away, from }
  }
  const line = (points: Position[], ring: boolean) => {
    points.forEach((p, i) => {
      const end = !ring && (i === 0 || i === points.length - 1)
      if (end ? on('endpoint') || on('vertex') : on('vertex')) offer(p, end ? 'endpoint' : 'vertex')
      if (!i || !(on('edge') || on('intersection'))) return
      const [a, b] = [project([points[i - 1][0], points[i - 1][1]]), project([p[0], p[1]])]
      const [ux, uy] = [b.x - a.x, b.y - a.y]
      const size = ux * ux + uy * uy
      const t = size ? Math.min(1, Math.max(0, ((origin.x - a.x) * ux + (origin.y - a.y) * uy) / size)) : 0
      const away = Math.hypot(a.x + ux * t - origin.x, a.y + uy * t - origin.y)
      if (away > pixels) return
      near.push([points[i - 1], p])
      const q = points[i - 1]
      if (on('edge') && (!edge || away < edge.away))
        edge = { point: [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t], kind: 'edge', away, from }
    })
  }
  const visit = (g: Geometry): void => {
    if (g.type === 'GeometryCollection') return g.geometries.forEach(visit)
    if (g.type === 'Point') return on('point') ? offer(g.coordinates, 'point') : undefined
    if (g.type === 'MultiPoint') return on('point') ? g.coordinates.forEach((p) => offer(p, 'point')) : undefined
    if (isPath(g)) return partsOf(g).forEach((part) => line(part, false))
    ringsOf(g).forEach((ring) => line(ring.coordinates, true))
  }
  for (const geometry of geometries) {
    from++
    visit(geometry)
  }
  if (on('intersection'))
    for (let i = 0; i < near.length; i++)
      for (let j = i + 1; j < near.length; j++) {
        const [[a, b], [c, d]] = [near[i], near[j]]
        const hit = crossing(a, b, c, d)
        if (hit && ![a, b].some((p) => same(p, c) || same(p, d)))
          offer([a[0] + (b[0] - a[0]) * hit[0], a[1] + (b[1] - a[1]) * hit[0]], 'intersection')
      }
  const best = (corner ?? edge) as (Snap & { away: number }) | null
  return best && { point: best.point, kind: best.kind, from: best.from }
}
