/** Which features lie to others in a chosen way, as ArcGIS's Select By Location. No DOM, so it runs in a worker. */
import type { Geometry, Position } from 'geojson'
import Centroid from 'jsts/org/locationtech/jts/algorithm/Centroid.js'
import Coordinate from 'jsts/org/locationtech/jts/geom/Coordinate.js'
import Envelope from 'jsts/org/locationtech/jts/geom/Envelope.js'
import PreparedGeometryFactory from 'jsts/org/locationtech/jts/geom/prep/PreparedGeometryFactory.js'
import STRtree from 'jsts/org/locationtech/jts/index/strtree/STRtree.js'
import BufferOp from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js'
import IndexedFacetDistance from 'jsts/org/locationtech/jts/operation/distance/IndexedFacetDistance.js'
import RelateOp from 'jsts/org/locationtech/jts/operation/relate/RelateOp.js'
import { reader, type Geometry as Planar } from './planar.js'
import type { Coordinates } from './units.js'

/** What every JTS geometry has, but the library's types leave to its subclasses. */
type JtsGeometry = Planar & {
  getDimension(): number
  isEmpty(): boolean
  getCoordinates(): Coordinate[]
  getCoordinate(): Coordinate
}

/** How a feature has to lie to a selecting one, by ArcGIS's names. */
export const relationships = [
  'Intersect',
  'Within a distance',
  'Contains',
  'Completely contains',
  'Within',
  'Completely within',
  'Are identical to',
  'Boundary touches',
  'Have their center in',
] as const
export type Relationship = (typeof relationships)[number]
/** Whether a search distance widens it. */
export const takesDistance = (r: Relationship) => ['Intersect', 'Within a distance', 'Have their center in'].includes(r)

export type RelateShape = { id: string; geometry: Geometry | null }
export type RelateJob = {
  coordinates: Coordinates
  relationship: Relationship
  /** In metres. */
  distance: number
  layers: { name: string; shapes: RelateShape[] }[]
  selecting: RelateShape[]
}

/** ArcGIS's default XY tolerance: closer than this, two places are the same one. */
const tolerance = 0.001
/** Rows of latitude for distances, each flattened on its own: within one, a kilometre is right to a few centimetres. */
const band = 0.005

const flatten = (c: unknown, to: (p: Position) => Position): unknown =>
  typeof (c as Position)[0] === 'number' ? to(c as Position) : (c as unknown[]).map((v) => flatten(v, to))
/** Longitude and latitude as metres around one latitude, on the WGS 1984 ellipsoid. */
function metresAt(latitude: number) {
  const e2 = 0.00669437999014
  const phi = (latitude * Math.PI) / 180
  const w = Math.sqrt(1 - e2 * Math.sin(phi) ** 2)
  const across = ((6378137 / w) * Math.cos(phi) * Math.PI) / 180
  const up = (((6378137 * (1 - e2)) / w ** 3) * Math.PI) / 180
  return ([lng, lat]: Position): Position => [lng * across, (lat - latitude) * up]
}
function read(geometry: Geometry, to?: (p: Position) => Position): JtsGeometry {
  if (geometry.type === 'GeometryCollection') throw Error('A feature with mixed geometry types cannot be compared.')
  return reader.read(
    to ? { ...geometry, coordinates: flatten(geometry.coordinates, to) } : geometry,
  ) as unknown as JtsGeometry
}
const latitudes = (c: unknown, box: [number, number]): [number, number] => {
  if (typeof (c as Position)[0] === 'number')
    return [Math.min(box[0], (c as Position)[1]), Math.max(box[1], (c as Position)[1])]
  return (c as unknown[]).reduce<[number, number]>((sum, v) => latitudes(v, sum), box)
}
const middleLatitude = (geometry: Geometry) => {
  const [low, high] =
    'coordinates' in geometry && geometry.coordinates.length
      ? latitudes(geometry.coordinates, [Infinity, -Infinity])
      : [0, 0]
  return (low + high) / 2
}

/** Runs a test, and again on cleaned shapes where a self-crossing outline stops it. */
function steady<T>(test: (a: JtsGeometry, b: JtsGeometry) => T, a: JtsGeometry, b: JtsGeometry): T {
  try {
    return test(a, b)
  } catch {
    const clean = (g: JtsGeometry) => (g.getDimension() === 2 ? (BufferOp.bufferOp(g, 0) as JtsGeometry) : g)
    return test(clean(a), clean(b))
  }
}
/** One feature with what is worked out from it once and used for many others. */
class Subject {
  private prepared?: ReturnType<typeof PreparedGeometryFactory.prepare>
  private edges?: IndexedFacetDistance
  private grown?: Subject
  private shrunk?: Subject
  constructor(readonly shape: JtsGeometry) {}
  get area() {
    return this.shape.getDimension() === 2
  }
  private get quick() {
    return (this.prepared ??= PreparedGeometryFactory.prepare(this.shape))
  }
  private get wider() {
    return (this.grown ??= new Subject(BufferOp.bufferOp(this.shape, tolerance) as JtsGeometry))
  }
  private get narrower() {
    return (this.shrunk ??= new Subject(BufferOp.bufferOp(this.shape, -tolerance) as JtsGeometry))
  }
  /** Without the tolerance. */
  meets(other: JtsGeometry): boolean {
    if (!this.shape.getEnvelopeInternal().intersects(other.getEnvelopeInternal())) return false
    // The prepared form answers areas quickly; for the rest it needs parts JSTS leaves out.
    return steady(
      (a, b) => (this.area && a === this.shape ? this.quick.intersects(b) : RelateOp.intersects(a, b)),
      this.shape,
      other,
    )
  }
  near(other: JtsGeometry, distance: number): boolean {
    const reach = Math.max(distance, tolerance)
    if (this.shape.getEnvelopeInternal().distance(other.getEnvelopeInternal()) > reach) return false
    return this.meets(other) || (this.edges ??= new IndexedFacetDistance(this.shape)).isWithinDistance(other, reach)
  }
  /** Wholly inside, away from the edge. */
  surrounds(other: JtsGeometry): boolean {
    if (this.area) return this.narrower.holds(other)
    return steady((a, b) => RelateOp.relate(a, b).matches('T**FF*FF*'), this.shape, other)
  }
  private holds(other: JtsGeometry): boolean {
    return (
      !this.shape.isEmpty() &&
      steady(
        (a, b) => (a === this.shape ? this.quick.containsProperly(b) : RelateOp.relate(a, b).matches('T**FF*FF*')),
        this.shape,
        other,
      )
    )
  }
  covers(other: JtsGeometry): boolean {
    const box = new Envelope(this.shape.getEnvelopeInternal())
    box.expandBy(tolerance)
    // A line has no width of its own, so the tolerance's strip along it stands for it.
    return box.covers(other.getEnvelopeInternal()) && this.wider.holds(other)
  }
  touches(other: Subject): boolean {
    if (!this.near(other.shape, 0)) return false
    if (this.area) return this.narrower.shape.isEmpty() || !this.narrower.meets(other.shape)
    if (other.area) return other.touches(this)
    return steady(RelateOp.touches, this.shape, other.shape)
  }
  same(other: Subject): boolean {
    return (
      this.shape.getDimension() === other.shape.getDimension() && this.covers(other.shape) && other.covers(this.shape)
    )
  }
  /** Where a line is half done; the centre of gravity of the rest. */
  centre(): JtsGeometry {
    const factory = this.shape.getFactory()
    if (this.shape.getDimension() !== 1) return factory.createPoint(Centroid.getCentroid(this.shape))
    let left = this.shape.getLength() / 2
    for (let part = 0; part < this.shape.getNumGeometries(); part++) {
      const at = (this.shape.getGeometryN(part) as JtsGeometry).getCoordinates()
      for (let i = 1; i < at.length; i++) {
        const [from, to] = [at[i - 1], at[i]]
        const step = from.distance(to)
        if (step && step >= left)
          return factory.createPoint(
            new Coordinate(from.x + ((to.x - from.x) * left) / step, from.y + ((to.y - from.y) * left) / step),
          )
        left -= step
      }
    }
    return factory.createPoint(this.shape.getCoordinate())
  }
}
const tests: Record<Relationship, (one: Subject, by: Subject, distance: number) => boolean> = {
  Intersect: (one, by, distance) => by.near(one.shape, distance),
  'Within a distance': (one, by, distance) => by.near(one.shape, distance),
  Contains: (one, by) => one.covers(by.shape),
  'Completely contains': (one, by) => one.surrounds(by.shape),
  Within: (one, by) => by.covers(one.shape),
  'Completely within': (one, by) => by.surrounds(one.shape),
  'Are identical to': (one, by) => one.same(by),
  'Boundary touches': (one, by) => by.touches(one),
  'Have their center in': (one, by, distance) => by.near(one.centre(), distance),
}

/** The ids, by layer, of the features that lie to any selecting feature as asked. Free of the page, so it runs in a worker. */
export function relate({
  coordinates,
  relationship,
  distance,
  layers,
  selecting,
}: RelateJob): Record<string, string[]> {
  const reach = takesDistance(relationship) ? distance : 0
  const by = selecting.filter((s): s is RelateShape & { geometry: Geometry } => !!s.geometry)
  const found: Record<string, Set<string>> = {}
  const bands = new Map<number, { name: string; id: string; geometry: Geometry }[]>()
  const [first] = by
  for (const { name, shapes } of layers) {
    found[name] = new Set()
    for (const { id, geometry } of shapes) {
      if (!geometry) continue
      // Flattening keeps what is inside what, so only distances need a latitude of their own.
      const at =
        coordinates === 'metres' || !first
          ? 0
          : reach
            ? Math.round(middleLatitude(geometry) / band) * band
            : middleLatitude(first.geometry)
      if (!bands.has(at)) bands.set(at, [])
      bands.get(at)!.push({ name, id, geometry })
    }
  }
  if (first)
    for (const [latitude, ones] of bands) {
      const to = coordinates === 'metres' ? undefined : metresAt(latitude)
      const tree = new STRtree()
      for (const { geometry } of by) {
        const subject = new Subject(read(geometry, to))
        if (!subject.shape.isEmpty()) tree.insert(subject.shape.getEnvelopeInternal(), subject)
      }
      for (const { name, id, geometry } of ones) {
        const one = new Subject(read(geometry, to))
        if (one.shape.isEmpty()) continue
        const box = new Envelope(one.shape.getEnvelopeInternal())
        box.expandBy(reach + tolerance)
        const close = (tree.query(box) as unknown as { toArray(): Subject[] }).toArray()
        if (close.some((subject) => tests[relationship](one, subject, reach))) found[name].add(id)
      }
    }
  return Object.fromEntries(Object.entries(found).map(([name, ids]) => [name, [...ids]]))
}
