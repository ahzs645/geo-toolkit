/**
 * The geometry questions QgsGeometry asks of the page, answered by JSTS (the engine GEOS was ported from, so shapes agree
 * with the desktop's to within how each places its vertices). GeoJSON in, GeoJSON out; planar, in the input's own units.
 */
import type { Geometry, GeometryCollection, Position } from 'geojson'
import GeoJSONReader from 'jsts/org/locationtech/jts/io/GeoJSONReader.js'
import GeoJSONWriter from 'jsts/org/locationtech/jts/io/GeoJSONWriter.js'
import GeometryFactory from 'jsts/org/locationtech/jts/geom/GeometryFactory.js'
import Coordinate from 'jsts/org/locationtech/jts/geom/Coordinate.js'
import Envelope from 'jsts/org/locationtech/jts/geom/Envelope.js'
import OverlayOp from 'jsts/org/locationtech/jts/operation/overlay/OverlayOp.js'
import SnapIfNeededOverlayOp from 'jsts/org/locationtech/jts/operation/overlay/snap/SnapIfNeededOverlayOp.js'
import GeometrySnapper from 'jsts/org/locationtech/jts/operation/overlay/snap/GeometrySnapper.js'
import UnaryUnionOp from 'jsts/org/locationtech/jts/operation/union/UnaryUnionOp.js'
import Polygonizer from 'jsts/org/locationtech/jts/operation/polygonize/Polygonizer.js'
import LineMerger from 'jsts/org/locationtech/jts/operation/linemerge/LineMerger.js'
import BufferOp from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js'
import BufferParameters from 'jsts/org/locationtech/jts/operation/buffer/BufferParameters.js'
import OffsetCurveBuilder from 'jsts/org/locationtech/jts/operation/buffer/OffsetCurveBuilder.js'
import PrecisionModel from 'jsts/org/locationtech/jts/geom/PrecisionModel.js'
import RelateOp from 'jsts/org/locationtech/jts/operation/relate/RelateOp.js'
import DistanceOp from 'jsts/org/locationtech/jts/operation/distance/DistanceOp.js'
import IsSimpleOp from 'jsts/org/locationtech/jts/operation/IsSimpleOp.js'
import IsValidOp from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js'
import InteriorPoint from 'jsts/org/locationtech/jts/algorithm/InteriorPoint.js'
import MaximumInscribedCircle from 'jsts/org/locationtech/jts/algorithm/construct/MaximumInscribedCircle.js'
import DiscreteHausdorffDistance from 'jsts/org/locationtech/jts/algorithm/distance/DiscreteHausdorffDistance.js'
import TopologyPreservingSimplifier from 'jsts/org/locationtech/jts/simplify/TopologyPreservingSimplifier.js'
import DelaunayTriangulationBuilder from 'jsts/org/locationtech/jts/triangulate/DelaunayTriangulationBuilder.js'
import VoronoiDiagramBuilder from 'jsts/org/locationtech/jts/triangulate/VoronoiDiagramBuilder.js'

// JSTS ships no types; these are the members used here.
type Shape = {
  isEmpty(): boolean
  getDimension(): number
  getNumGeometries(): number
  getGeometryN(i: number): Shape
  getNumPoints(): number
  getCoordinates(): { x: number; y: number }[]
  getEnvelopeInternal(): {
    getMinX(): number
    getMaxX(): number
    getMinY(): number
    getMaxY(): number
    getWidth(): number
    getHeight(): number
  }
  getGeometryType(): string
}
type JavaList<T> = { size(): number; get(i: number): T; iterator(): { hasNext(): boolean; next(): T } }

const factory = new GeometryFactory()
const reader = new GeoJSONReader(factory)
const writer = new GeoJSONWriter()
const read = (text: string): Shape => reader.read(JSON.parse(text) as Geometry) as Shape
const written = (g: Shape): Geometry =>
  g.isEmpty()
    ? g.getGeometryType() === 'GeometryCollection'
      ? { type: 'GeometryCollection', geometries: [] }
      : ({ type: g.getGeometryType(), coordinates: [] } as unknown as Geometry)
    : (writer.write(g as never) as Geometry)
const make = (g: Geometry): Shape => reader.read(g) as Shape
const parts = (g: Shape): Shape[] => {
  const n = g.getNumGeometries()
  if (n === 1 && g.getGeometryN(0) === g) return [g]
  return Array.from({ length: n }, (_, i) => g.getGeometryN(i)).flatMap(parts)
}
const items = <T>(list: JavaList<T>): T[] => {
  const out: T[] = []
  for (const it = list.iterator(); it.hasNext(); ) out.push(it.next())
  return out
}

/** One geometry from pieces: a single or multi type when all are of a kind, a collection otherwise. */
export function gather(shapes: Geometry[]): Geometry {
  const flat = shapes
    .filter((g) => 'geometries' in g || g.coordinates.length)
    .flatMap((g): Geometry[] =>
      g.type === 'GeometryCollection'
        ? g.geometries
        : g.type.startsWith('Multi')
          ? (g as { coordinates: Position[] }).coordinates.map(
              (coordinates) => ({ type: g.type.slice(5), coordinates }) as unknown as Geometry,
            )
          : [g],
    )
  if (flat.length === 1) return flat[0]
  const kind = flat[0]?.type
  if (!kind || flat.some((g) => g.type !== kind)) return { type: 'GeometryCollection', geometries: flat }
  return {
    type: `Multi${kind}`,
    coordinates: flat.map((g) => (g as { coordinates: Position[] }).coordinates),
  } as Geometry
}

const codes = { intersection: 1, union: 2, difference: 3, symDifference: 4 } as const
const overlaid = (a: Shape, b: Shape, op: keyof typeof codes): Shape => {
  const of = (x: Shape, y: Shape) => {
    try {
      return OverlayOp.overlayOp(x as never, y as never, codes[op]) as Shape
    } catch {
      return SnapIfNeededOverlayOp.overlayOp(x as never, y as never, codes[op]) as Shape
    }
  }
  const mixed = (g: Shape) => g.getGeometryType() === 'GeometryCollection'
  if (!mixed(a) && !mixed(b)) return of(a, b)
  // The overlay takes one kind at a time: a collection is worked through dimension by dimension.
  if (op === 'union') return unioned(make(gather([written(a), written(b)])))
  if (op === 'intersection')
    return unioned(make(gather(parts(a).flatMap((x) => parts(b).map((y) => written(of(x, y)))))))
  if (op === 'difference')
    return make(gather(parts(a).map((x) => written(parts(b).reduce((left, y) => of(left, y), x)))))
  return unioned(make(gather([written(overlaid(a, b, 'difference')), written(overlaid(b, a, 'difference'))])))
}
const unioned = (g: Shape): Shape =>
  (UnaryUnionOp.union(g as never) ?? make({ type: 'GeometryCollection', geometries: [] })) as Shape

function buffered(
  g: Shape,
  distance: number,
  segments: number,
  cap: number,
  join: number,
  mitre: number,
  oneSided = false,
) {
  const how = new BufferParameters(Math.max(1, segments), cap, join, mitre)
  if (oneSided) how.setSingleSided(true)
  return BufferOp.bufferOp(g as never, distance, how) as Shape
}

function polygonized(g: Shape): Geometry[] {
  const p = new Polygonizer()
  p.add(g as never)
  return items(p.getPolygons() as JavaList<Shape>).map(written)
}

const lengthOf = (g: Shape) =>
  g.getCoordinates().reduce((sum, p, i, all) => (i ? sum + Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) : 0), 0)
/** The line `distance` to the left of each line (right when negative): the longest run that keeps that distance. */
function offset(g: Shape, distance: number, segments: number, join: number, mitre: number): Geometry {
  if (!distance) return written(g)
  const quarter = Math.max(8, segments)
  const how = new BufferParameters(quarter, 2, join, mitre)
  how.setSimplifyFactor(0)
  // A bend's chords run a little nearer than its arc: a step is at most one and a half times the even share.
  const nearest = Math.abs(distance) * Math.cos((1.5 * Math.PI) / 4 / quarter) * (1 - 1e-6)
  return gather(
    parts(g).flatMap((line) => {
      const curve = new OffsetCurveBuilder(new PrecisionModel(), how).getOffsetCurve(
        line.getCoordinates() as never,
        distance,
      ) as { x: number; y: number }[] | null
      if (!curve || curve.length < 2) return []
      const kept = new LineMerger()
      for (const piece of parts(unioned(make({ type: 'LineString', coordinates: curve.map((c) => [c.x, c.y]) })))) {
        const at = piece.getCoordinates()
        for (let i = 1; i < at.length; i++) {
          const [a, b] = [at[i - 1], at[i]]
          const middle = make({ type: 'Point', coordinates: [(a.x + b.x) / 2, (a.y + b.y) / 2] })
          if (DistanceOp.distance(middle as never, line as never) >= nearest)
            kept.add(make({ type: 'LineString', coordinates: [[a.x, a.y], [b.x, b.y]] }) as never) // prettier-ignore
        }
      }
      const merged = items(kept.getMergedLineStrings() as JavaList<Shape>)
        .map((m) => ({ c: (written(m) as { coordinates: Position[] }).coordinates, long: lengthOf(m) }))
        .sort((x, y) => y.long - x.long)[0]
      if (!merged) return []
      // Merging may turn the line round: it runs the way its own line does.
      const c = merged.c
      const start = line.getCoordinates()[0]
      const far = (p: Position) => Math.hypot(p[0] - start.x, p[1] - start.y)
      return [{ type: 'LineString', coordinates: far(c[0]) > far(c[c.length - 1]) ? c.reverse() : c }] as Geometry[]
    }),
  )
}

const ringsOf = (g: Geometry): Position[][] =>
  g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : []
function insideRings(rings: Position[][], [x, y]: Position) {
  let inside = false
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [ring[i - 1], ring[i]]
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside
    }
  return inside
}
/** Valid polygons with the same even-odd inside: crossings become corners, doubled parts drop out. */
function madeValid(g: Geometry): Geometry {
  if (g.type === 'GeometryCollection') return gather(g.geometries.map(madeValid))
  const rings = ringsOf(g)
  if (!rings.length || new IsValidOp(make(g) as never).isValid()) return g
  const lines = unioned(make({ type: 'MultiLineString', coordinates: rings.filter((r) => r.length > 1) }))
  const faces = polygonized(lines).filter((face) => {
    const at = InteriorPoint.getInteriorPoint(make(face) as never) as { x: number; y: number }
    return insideRings(rings, [at.x, at.y])
  })
  return faces.length ? written(unioned(make(gather(faces)))) : { type: 'GeometryCollection', geometries: [] }
}

function subdivided(g: Shape, limit: number, depth = 0): Geometry[] {
  if (g.isEmpty()) return []
  if (g.getNumPoints() <= Math.max(8, limit) || depth > 50) return [written(g)]
  const e = g.getEnvelopeInternal()
  const [x0, y0, x1, y1] = [e.getMinX(), e.getMinY(), e.getMaxX(), e.getMaxY()]
  const wide = e.getWidth() >= e.getHeight()
  const half = wide ? (x0 + x1) / 2 : (y0 + y1) / 2
  const box = (a: number, b: number, c: number, d: number) =>
    make({ type: 'Polygon', coordinates: [[[a, b], [c, b], [c, d], [a, d], [a, b]]] }) // prettier-ignore
  const halves = wide ? [box(x0, y0, half, y1), box(half, y0, x1, y1)] : [box(x0, y0, x1, half), box(x0, half, x1, y1)]
  const kind = g.getDimension()
  return halves.flatMap((h) =>
    parts(overlaid(g, h, 'intersection'))
      .filter((p) => p.getDimension() === kind)
      .flatMap((p) => subdivided(p, limit, depth + 1)),
  )
}

/** The pieces a line leaves of a polygon or a line; one piece when it doesn't cut right through. */
function split(g: Shape, blade: Shape): Geometry[] {
  if (g.getDimension() === 1) return parts(overlaid(g, blade, 'difference')).map(written)
  return parts(g).flatMap((polygon) => {
    const edges = make({ type: 'MultiLineString', coordinates: ringsOf(written(polygon)) })
    const faces = polygonized(unioned(make(gather([written(edges), written(blade)]))))
    return faces.filter((face) => {
      const at = InteriorPoint.getInteriorPoint(make(face) as never) as { x: number; y: number }
      return insideRings(ringsOf(written(polygon)), [at.x, at.y])
    })
  })
}

/**
 * A hull that follows its points: the triangles between them are taken off from the outside, largest first, while the
 * shape stays in one piece and keeps every point. `ratio` 0 takes off all it can, 1 leaves the convex hull.
 */
function hull(g: Shape, ratio: number, holes: boolean): Geometry {
  type Spot = { x: number; y: number }
  const triangles = new DelaunayTriangulationBuilder()
  triangles.setSites(g as never)
  const faces = parts(triangles.getTriangles(factory) as Shape).map((t) => t.getCoordinates().slice(0, 3) as Spot[])
  if (!faces.length) return written(g)
  const name = (p: Spot) => `${p.x} ${p.y}`
  const sides = faces.map((t) =>
    t.map((p, i) => {
      const q = t[(i + 1) % 3]
      const ends = [name(p), name(q)].sort()
      return { key: ends.join('|'), ends, long: Math.hypot(p.x - q.x, p.y - q.y), across: name(t[(i + 2) % 3]) }
    }),
  )
  let [short, long] = [Infinity, 0]
  for (const s of sides.flat()) [short, long] = [Math.min(short, s.long), Math.max(long, s.long)]
  const most = short + Math.min(1, Math.max(0, ratio)) * (long - short)
  const owners = new Map<string, Set<number>>()
  sides.forEach((three, t) => three.forEach((s) => owners.set(s.key, (owners.get(s.key) ?? new Set<number>()).add(t))))
  const open = (key: string) => owners.get(key)!.size === 1
  const size = (t: number) => Math.max(0, ...sides[t].map((s) => (open(s.key) ? s.long : 0)))
  const edge = new Set(sides.flat().flatMap((s) => (open(s.key) ? s.ends : [])))
  const kept = new Set(faces.keys())
  const waiting = sides.flatMap((three, t) => (three.some((s) => open(s.key)) ? [t] : []))
  const longest = (t: number) => Math.max(...sides[t].map((s) => s.long))
  const work = (loose: (t: number) => boolean) => {
    while (waiting.length) {
      const at = waiting.reduce((best, t, i) => (size(t) > size(waiting[best]) ? i : best), 0)
      const [t] = waiting.splice(at, 1)
      if (!kept.has(t) || !loose(t)) continue
      kept.delete(t)
      for (const s of sides[t]) {
        owners.get(s.key)!.delete(t)
        s.ends.forEach((p) => edge.add(p))
        waiting.push(...owners.get(s.key)!)
      }
    }
  }
  const outer = (t: number) => {
    const free = sides[t].filter((s) => open(s.key))
    return free.length === 1 && free[0].long >= most && !edge.has(free[0].across)
  }
  work(outer)
  if (holes)
    for (const t of [...kept].sort((a, b) => longest(b) - longest(a)))
      if (kept.has(t) && longest(t) >= most && !sides[t].some((s) => open(s.key) || edge.has(s.across))) {
        waiting.push(t)
        work((i) => i === t || outer(i))
      }
  const ring = (t: number) => [...faces[t], faces[t][0]].map((p) => [p.x, p.y])
  return written(unioned(make({ type: 'MultiPolygon', coordinates: [...kept].map((t) => [ring(t)]) })))
}

const asks: Record<string, (a: Shape, b: Shape) => boolean> = {
  intersects: (a, b) => RelateOp.relate(a as never, b as never).isIntersects(),
  disjoint: (a, b) => RelateOp.relate(a as never, b as never).isDisjoint(),
  contains: (a, b) => RelateOp.relate(a as never, b as never).isContains(),
  within: (a, b) => RelateOp.relate(a as never, b as never).isWithin(),
  covers: (a, b) => RelateOp.relate(a as never, b as never).isCovers(),
  touches: (a, b) => RelateOp.relate(a as never, b as never).isTouches(a.getDimension(), b.getDimension()),
  crosses: (a, b) => RelateOp.relate(a as never, b as never).isCrosses(a.getDimension(), b.getDimension()),
  overlaps: (a, b) => RelateOp.relate(a as never, b as never).isOverlaps(a.getDimension(), b.getDimension()),
  equals: (a, b) => RelateOp.relate(a as never, b as never).isEquals(a.getDimension(), b.getDimension()),
}
/** A relation between shapes that may be collections: JSTS relates one kind at a time. */
function related(op: string, a: Shape, b: Shape): boolean {
  const mixed = [a, b].some((g) => g.getGeometryType() === 'GeometryCollection')
  if (!mixed) return asks[op](a, b)
  if (op === 'disjoint') return !related('intersects', a, b)
  if (op === 'intersects') return parts(a).some((x) => parts(b).some((y) => asks.intersects(x, y)))
  if (op === 'contains' || op === 'covers') return parts(b).every((y) => parts(a).some((x) => asks[op](x, y)))
  if (op === 'within') return related('contains', b, a)
  throw new Error(`"${op}" does not take a collection of different kinds of geometry`)
}

/** Answers `QgsGeometry`: GeoJSON text for a shape, null for none, or a plain value for a question. */
export function geometry(
  op: string,
  aText: string,
  bText: string | null,
  ...more: unknown[]
): string | boolean | number | null {
  const a = read(aText)
  const b = bText ? read(bText) : null
  const [n0, n1, n2, n3, n4] = more.map(Number)
  const out = (g: Geometry) => JSON.stringify(g)
  if (op in asks) return related(op, a, b!)
  switch (op) {
    case 'intersection':
    case 'union':
    case 'difference':
    case 'symDifference':
      return out(written(overlaid(a, b!, op)))
    case 'unaryUnion':
    case 'node':
      return out(written(unioned(a)))
    case 'polygonize':
      return out({ type: 'GeometryCollection', geometries: polygonized(a) })
    case 'buffer':
      return out(written(buffered(a, n0, n1, n2, n3, n4)))
    case 'singleSidedBuffer':
      return out(written(buffered(a, n2 ? -n0 : n0, n1, 2, n3, n4, true)))
    case 'offsetCurve':
      return out(offset(a, n0, n1, n2, n3))
    case 'makeValid':
      return out(madeValid(written(a)))
    case 'concaveHull':
      return out(hull(a, n0, Boolean(more[1])))
    case 'delaunay': {
      const d = new DelaunayTriangulationBuilder()
      d.setSites(a as never)
      d.setTolerance(n0)
      return out(written((more[1] ? d.getEdges(factory) : d.getTriangles(factory)) as Shape))
    }
    case 'voronoi': {
      const v = new VoronoiDiagramBuilder()
      v.setSites(a as never)
      v.setTolerance(n0)
      // The cells reach as far past the points as the points are wide, or to the extent asked for.
      const e = a.getEnvelopeInternal()
      const wide = Math.max(e.getWidth(), e.getHeight())
      const box = b?.getEnvelopeInternal()
      const x0 = Math.min(e.getMinX() - wide, box?.getMinX() ?? Infinity)
      const y0 = Math.min(e.getMinY() - wide, box?.getMinY() ?? Infinity)
      const x1 = Math.max(e.getMaxX() + wide, box?.getMaxX() ?? -Infinity)
      const y1 = Math.max(e.getMaxY() + wide, box?.getMaxY() ?? -Infinity)
      v.setClipEnvelope(new Envelope(new Coordinate(x0, y0), new Coordinate(x1, y1)))
      const ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] // prettier-ignore
      const frame = make({ type: 'Polygon', coordinates: [ring] })
      const cells: Geometry = {
        type: 'GeometryCollection',
        geometries: parts(v.getDiagram(factory) as Shape).map((c) => written(overlaid(c, frame, 'intersection'))),
      }
      if (!more[1]) return out(cells)
      const rings = (cells as GeometryCollection).geometries.flatMap(ringsOf)
      return out(written(unioned(make({ type: 'MultiLineString', coordinates: rings }))))
    }
    case 'snap':
      return out(written(new GeometrySnapper(a as never).snapTo(b as never, n0) as Shape))
    case 'subdivide':
      return out(gather(subdivided(a, n0)))
    case 'split':
      return out({ type: 'GeometryCollection', geometries: split(a, b!) })
    case 'simplify':
      return out(written(TopologyPreservingSimplifier.simplify(a as never, n0) as Shape))
    case 'pointOnSurface': {
      const at = InteriorPoint.getInteriorPoint(a as never) as { x: number; y: number }
      return out({ type: 'Point', coordinates: [at.x, at.y] })
    }
    case 'pole':
      return out(written(MaximumInscribedCircle.getCenter(a as never, n0) as Shape))
    case 'isValid':
      return new IsValidOp(a as never).isValid() as boolean
    case 'isSimple':
      return new IsSimpleOp(a as never).isSimple() as boolean
    case 'why': {
      const error = new IsValidOp(a as never).getValidationError() as {
        getMessage(): string
        getCoordinate(): { x: number; y: number } | null
      } | null
      const at = error?.getCoordinate()
      return error ? JSON.stringify([[error.getMessage(), at?.x ?? null, at?.y ?? null]]) : null
    }
    case 'relate':
      return String(RelateOp.relate(a as never, b as never))
    case 'hausdorffDistance':
      return DiscreteHausdorffDistance.distance(a as never, b as never) as number
    default:
      throw new Error(`The geometry engine has no "${op}"`)
  }
}
