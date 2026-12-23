/**
 * Whole-layer overlays that keep attributes: clip, intersect, erase, identity, union, update and
 * dissolve, named and behaving as the ArcGIS tools of those names, on JSTS.
 *
 * Coordinates are planar and both layers share them. Give projected metres where areas matter;
 * longitude and latitude also overlay, as straight lines between vertices, with
 * `resolution: DEGREE_RESOLUTION`. Features of one layer that overlap each other are kept as they
 * are, each compared with the other layer on its own (as GeoPandas and ArcGIS's pairwise tools do),
 * where ArcGIS's classic Intersect and Union also cut a layer along its own overlaps.
 */
import type { Feature, FeatureCollection, Geometry as GeoJSONGeometry, Position } from 'geojson'
import PrecisionModel from 'jsts/org/locationtech/jts/geom/PrecisionModel.js'
import InteriorPointArea from 'jsts/org/locationtech/jts/algorithm/InteriorPointArea.js'
import STRtree from 'jsts/org/locationtech/jts/index/strtree/STRtree.js'
import OverlayOp from 'jsts/org/locationtech/jts/operation/overlay/OverlayOp.js'
import Polygonizer from 'jsts/org/locationtech/jts/operation/polygonize/Polygonizer.js'
import UnaryUnionOp from 'jsts/org/locationtech/jts/operation/union/UnaryUnionOp.js'
import IsValidOp from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js'
import GeometryPrecisionReducer from 'jsts/org/locationtech/jts/precision/GeometryPrecisionReducer.js'
import { factory, geometryType, isEmpty, reader, robustOn, writer, type Geometry } from './planar.js'

/** Coordinate grid for metres: 1 mm. */
export const METRE_RESOLUTION = 0.001
/** Coordinate grid for longitude and latitude, about 0.1 mm. */
export const DEGREE_RESOLUTION = 1e-9

export type FeatureKey = string | number
export type Row = Record<string, unknown>

export interface OverlayLayer {
  /** Names the `FID_…` column that says which feature a piece came from. */
  name: string
  features: readonly Feature<GeoJSONGeometry | null>[]
}

export interface OverlayOptions {
  /** Inputs are put on this coordinate grid; a failed overlay is retried on grids 10, 100 and 1,000 times coarser. */
  resolution?: number
  /** ArcGIS's "attributes to join": every field, every field but the source ids, or only the source ids. */
  attributes?: 'all' | 'no-fid' | 'only-fid'
}

export interface OverlayResult {
  collection: FeatureCollection<GeoJSONGeometry, Row>
  /** Polygons that crossed themselves and were rebuilt, by the area an odd number of their rings enclose. */
  repaired: { layer: string; id: FeatureKey }[]
  /** Features left out, and why. */
  skipped: { layer: string; id: FeatureKey; reason: string }[]
}

type Dimension = 0 | 1 | 2
interface Item {
  id: FeatureKey
  shape: Geometry
  row: Row
}
interface Prepared {
  name: string
  dimension: Dimension
  fields: string[]
  items: Item[]
}
interface Run {
  resolution: number
  grids: PrecisionModel[]
  repaired: OverlayResult['repaired']
  skipped: OverlayResult['skipped']
}

const DIMENSIONS: Record<string, Dimension> = {
  Point: 0,
  MultiPoint: 0,
  LineString: 1,
  MultiLineString: 1,
  LinearRing: 1,
  Polygon: 2,
  MultiPolygon: 2,
}

/** 1 / 1e-9 is a hair under 1e9, which would leave its noise in every coordinate. */
function grid(step: number): PrecisionModel {
  const perUnit = 1 / step,
    whole = Math.round(perUnit)
  return new PrecisionModel(Math.abs(perUnit - whole) < whole * 1e-9 ? whole : perUnit)
}

function start({ resolution = METRE_RESOLUTION }: OverlayOptions): Run {
  if (!(resolution > 0) || !Number.isFinite(resolution)) throw new Error('The overlay resolution must be positive.')
  const grids = [10, 100, 1000].map((times) => grid(resolution * times))
  return { resolution, grids, repaired: [], skipped: [] }
}

function collectParts(g: Geometry, dimension: Dimension, out: Geometry[]) {
  if (geometryType(g) in { GeometryCollection: 1, MultiPolygon: 1, MultiLineString: 1, MultiPoint: 1 })
    for (let i = 0; i < g.getNumGeometries(); i++) collectParts(g.getGeometryN(i), dimension, out)
  else if (!isEmpty(g) && DIMENSIONS[geometryType(g)] === dimension) out.push(g)
}

/** The parts of an overlay's answer in one dimension: polygons that only touch leave a line or a point behind. */
function keep(g: Geometry, dimension: Dimension): Geometry | null {
  const parts: Geometry[] = []
  collectParts(g, dimension, parts)
  const real = dimension === 2 ? parts.filter((p) => p.getArea() > 0) : parts
  if (!real.length) return null
  if (real.length === 1) return real[0]
  const list = real as never
  if (dimension === 2) return factory.createMultiPolygon(list) as unknown as Geometry
  if (dimension === 1) return factory.createMultiLineString(list) as unknown as Geometry
  return factory.createMultiPoint(list) as unknown as Geometry
}

function oddRings(rings: Position[][], x: number, y: number): boolean {
  let inside = false
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i],
        [xj, yj] = ring[j]
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
    }
  return inside
}

/** Rebuilds a self-crossing polygon from the faces of its own linework, so neither half of a bow tie is lost. */
function rebuild(polygons: Position[][][], run: Run): Geometry | null {
  const lines = polygons.flat().map((ring) => reader.read({ type: 'LineString', coordinates: ring }))
  const noded = robustOn(run.grids, (g) => UnaryUnionOp.union(g), factory.createGeometryCollection(lines))
  const polygonizer = new Polygonizer()
  polygonizer.add(noded as never)
  const faces: Geometry[] = []
  const found = polygonizer.getPolygons().iterator()
  while (found.hasNext()) {
    const face = found.next() as Geometry
    const p = InteriorPointArea.getInteriorPoint(face)
    if (polygons.some((rings) => oddRings(rings, p.x, p.y))) faces.push(face)
  }
  return faces.length ? unionAll(faces, run) : null
}

const finite = (c: unknown): boolean =>
  Array.isArray(c) && (typeof c[0] === 'number' ? Number.isFinite(c[0]) && Number.isFinite(c[1]) : c.every(finite))

function prepareShape(geometry: GeoJSONGeometry | null, layer: string, id: FeatureKey, run: Run): Geometry | null {
  const skip = (reason: string) => {
    run.skipped.push({ layer, id, reason })
    return null
  }
  if (!geometry) return skip('No geometry.')
  if (geometry.type === 'GeometryCollection') return skip('A mixed geometry collection.')
  if (!geometry.coordinates.length) return skip('Empty geometry.')
  if (!finite(geometry.coordinates)) return skip('A coordinate is not a number.')
  let g: Geometry
  try {
    g = reader.read(geometry) as Geometry
  } catch (e) {
    return skip(e instanceof Error ? e.message : 'The geometry could not be read.')
  }
  if (isEmpty(g)) return skip('Empty geometry.')
  if ((geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') && !IsValidOp.isValid(g)) {
    const rebuilt = rebuild(geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates, run)
    if (!rebuilt) return skip('The polygon has no area.')
    run.repaired.push({ layer, id })
    g = rebuilt
  }
  const snapped = keep(GeometryPrecisionReducer.reduce(g, grid(run.resolution)), DIMENSIONS[geometry.type])
  return snapped ?? skip('The shape is smaller than the coordinate grid.')
}

function prepare(layer: OverlayLayer, run: Run): Prepared {
  const fields = new Set<string>()
  const dimensions = new Set<Dimension>()
  const items: Item[] = []
  layer.features.forEach((feature, index) => {
    const id = feature.id ?? index + 1
    const row = feature.properties ?? {}
    for (const field of Object.keys(row)) fields.add(field)
    const shape = prepareShape(feature.geometry, layer.name, id, run)
    if (!shape) return
    dimensions.add(DIMENSIONS[feature.geometry!.type])
    items.push({ id, shape, row })
  })
  if (dimensions.size > 1)
    throw new Error(`${layer.name} mixes points, lines or polygons. Split it into one layer each.`)
  return { name: layer.name, dimension: [...dimensions][0] ?? 2, fields: [...fields], items }
}

function needPolygons(layer: Prepared, tool: string) {
  if (layer.items.length && layer.dimension !== 2) throw new Error(`${tool} needs polygons in ${layer.name}.`)
}

/** Finds the items whose boxes meet a shape's box, in layer order. */
function index(items: readonly Item[]) {
  if (!items.length) return () => [] as Item[]
  const tree = new STRtree()
  items.forEach((item, i) => tree.insert(item.shape.getEnvelopeInternal(), i as never))
  return (shape: Geometry) => {
    const hits = (tree.query(shape.getEnvelopeInternal()) as unknown as { toArray(): number[] }).toArray()
    return hits.sort((a, b) => a - b).map((i) => items[i])
  }
}

/**
 * Joins shapes. Only shapes whose boxes meet are handed to JSTS together: scattered blocks then cost
 * next to nothing, where one union of them all takes seconds.
 */
function unionAll(shapes: Geometry[], run: Run): Geometry {
  if (shapes.length === 1) return shapes[0]
  const parent = shapes.map((_, i) => i)
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i])))
  const near = index(shapes.map((shape, id) => ({ id, shape, row: {} })))
  shapes.forEach((shape, i) => {
    for (const hit of near(shape)) parent[root(hit.id as number)] = root(i)
  })
  const groups = new Map<number, Geometry[]>()
  shapes.forEach((shape, i) => {
    const key = root(i)
    groups.set(key, [...(groups.get(key) ?? []), shape])
  })
  const parts: Geometry[] = []
  const dimension = DIMENSIONS[geometryType(shapes[0])]
  for (const group of groups.values())
    collectParts(
      group.length === 1
        ? group[0]
        : robustOn(run.grids, (g) => UnaryUnionOp.union(g), factory.createGeometryCollection(group)),
      dimension,
      parts,
    )
  return keep(factory.createGeometryCollection(parts), dimension)!
}

const common = (a: Geometry, b: Geometry, dimension: Dimension, run: Run) =>
  keep(
    robustOn(run.grids, (x, y) => OverlayOp.intersection(x, y), a, b),
    dimension,
  )

/** What is left of a shape outside the others, which only need to include those near it. */
function outside(item: Item, near: Item[], dimension: Dimension, run: Run): Geometry | null {
  if (!near.length) return item.shape
  const cover = unionAll(
    near.map((n) => n.shape),
    run,
  )
  return keep(
    robustOn(run.grids, (x, y) => OverlayOp.difference(x, y), item.shape, cover),
    dimension,
  )
}

/** A field name not used yet: `NAME`, then `NAME_1`, as ArcGIS renames a second layer's field. */
function free(name: string, taken: Set<string>) {
  let answer = name
  for (let i = 1; taken.has(answer.toLowerCase()); i++) answer = `${name}_${i}`
  taken.add(answer.toLowerCase())
  return answer
}

/** Builds output rows with the same columns in every feature; a layer that gave nothing has id -1 and empty fields. */
function columns(a: Prepared, b: Prepared, attributes: NonNullable<OverlayOptions['attributes']>) {
  const taken = new Set<string>()
  const plan = [a, b].map((layer) => ({
    fid: attributes === 'no-fid' ? null : free(`FID_${layer.name}`, taken),
    fields: attributes === 'only-fid' ? [] : layer.fields.map((field) => [field, free(field, taken)] as const),
  }))
  return (first: Item | null, second: Item | null): Row => {
    const row: Row = {}
    for (const [i, item] of [first, second].entries()) {
      const { fid, fields } = plan[i]
      if (fid) row[fid] = item ? item.id : -1
      for (const [from, to] of fields) row[to] = item ? (item.row[from] ?? null) : null
    }
    return row
  }
}

class Output {
  private readonly features: Feature<GeoJSONGeometry, Row>[] = []
  constructor(private readonly run: Run) {}
  add(shape: Geometry | null, properties: Row) {
    if (shape)
      this.features.push({
        type: 'Feature',
        id: this.features.length + 1,
        properties,
        geometry: writer.write(shape) as unknown as GeoJSONGeometry,
      })
  }
  done(): OverlayResult {
    return {
      collection: { type: 'FeatureCollection', features: this.features },
      repaired: this.run.repaired,
      skipped: this.run.skipped,
    }
  }
}

const smaller = (a: Dimension, b: Dimension) => Math.min(a, b) as Dimension

/** The parts of `input` inside the polygons of `mask`, with only `input`'s attributes. */
export function clipLayer(input: OverlayLayer, mask: OverlayLayer, options: OverlayOptions = {}): OverlayResult {
  const run = start(options),
    out = new Output(run),
    a = prepare(input, run),
    b = prepare(mask, run)
  needPolygons(b, 'Clip')
  const near = index(b.items)
  for (const item of a.items) {
    const hits = near(item.shape)
    if (!hits.length) continue
    const cover = unionAll(
      hits.map((h) => h.shape),
      run,
    )
    out.add(common(item.shape, cover, a.dimension, run), { ...item.row })
  }
  return out.done()
}

/** The ground (or the line or points) two layers share: one feature per overlapping pair, with both layers' attributes. */
export function intersectLayers(
  first: OverlayLayer,
  second: OverlayLayer,
  options: OverlayOptions = {},
): OverlayResult {
  const run = start(options),
    out = new Output(run),
    a = prepare(first, run),
    b = prepare(second, run),
    row = columns(a, b, options.attributes ?? 'all'),
    near = index(b.items)
  for (const item of a.items)
    for (const hit of near(item.shape))
      out.add(common(item.shape, hit.shape, smaller(a.dimension, b.dimension), run), row(item, hit))
  return out.done()
}

/** The parts of `input` outside the polygons of `eraser`, with `input`'s attributes. */
export function eraseLayer(input: OverlayLayer, eraser: OverlayLayer, options: OverlayOptions = {}): OverlayResult {
  const run = start(options),
    out = new Output(run),
    a = prepare(input, run),
    b = prepare(eraser, run)
  needPolygons(b, 'Erase')
  const near = index(b.items)
  for (const item of a.items) out.add(outside(item, near(item.shape), a.dimension, run), { ...item.row })
  return out.done()
}

/** All of `input`, cut where `identity`'s polygons cross it; the pieces inside one also carry its attributes. */
export function identityLayers(
  input: OverlayLayer,
  identity: OverlayLayer,
  options: OverlayOptions = {},
): OverlayResult {
  const run = start(options),
    out = new Output(run),
    a = prepare(input, run),
    b = prepare(identity, run)
  needPolygons(b, 'Identity')
  const row = columns(a, b, options.attributes ?? 'all'),
    near = index(b.items)
  for (const item of a.items) {
    const hits = near(item.shape)
    for (const hit of hits) out.add(common(item.shape, hit.shape, a.dimension, run), row(item, hit))
    out.add(outside(item, hits, a.dimension, run), row(item, null))
  }
  return out.done()
}

/** All the ground either polygon layer covers, cut where they cross, with the attributes of whichever covers each piece. */
export function unionLayers(first: OverlayLayer, second: OverlayLayer, options: OverlayOptions = {}): OverlayResult {
  const run = start(options),
    out = new Output(run),
    a = prepare(first, run),
    b = prepare(second, run)
  needPolygons(a, 'Union')
  needPolygons(b, 'Union')
  const row = columns(a, b, options.attributes ?? 'all'),
    nearB = index(b.items),
    nearA = index(a.items)
  for (const item of a.items) {
    const hits = nearB(item.shape)
    for (const hit of hits) out.add(common(item.shape, hit.shape, 2, run), row(item, hit))
    out.add(outside(item, hits, 2, run), row(item, null))
  }
  for (const item of b.items) out.add(outside(item, nearA(item.shape), 2, run), row(null, item))
  return out.done()
}

/** `input` with the ground of `update` replaced by `update`'s own polygons; fields are matched by name. */
export function updateLayer(input: OverlayLayer, update: OverlayLayer, options: OverlayOptions = {}): OverlayResult {
  const run = start(options),
    out = new Output(run),
    a = prepare(input, run),
    b = prepare(update, run)
  needPolygons(a, 'Update')
  needPolygons(b, 'Update')
  const near = index(b.items)
  const names = new Map(b.fields.map((field) => [field.toLowerCase(), field]))
  for (const item of a.items)
    out.add(
      outside(item, near(item.shape), 2, run),
      Object.fromEntries(a.fields.map((field) => [field, item.row[field] ?? null])),
    )
  for (const item of b.items)
    out.add(
      item.shape,
      Object.fromEntries(a.fields.map((field) => [field, item.row[names.get(field.toLowerCase()) ?? ''] ?? null])),
    )
  return out.done()
}

export type DissolveStatistic = { field: string; kind: 'sum' | 'mean' | 'min' | 'max' | 'count' | 'first' }
export interface DissolveOptions extends Pick<OverlayOptions, 'resolution'> {
  /** Features with the same values here become one. None: the whole layer becomes one. */
  fields?: readonly string[]
  /** Extra columns, named as ArcGIS names them: `SUM_AREA_HA`. Empty values are left out. */
  statistics?: readonly DissolveStatistic[]
  /** False gives each separate part its own feature. */
  multipart?: boolean
}

function statistic(kind: DissolveStatistic['kind'], values: unknown[]): unknown {
  const present = values.filter((v) => v !== null && v !== undefined)
  if (kind === 'count') return present.length
  if (!present.length) return null
  if (kind === 'first') return present[0]
  const numbers = present.map(Number)
  if (numbers.some((n) => !Number.isFinite(n))) throw new Error(`A ${kind} needs numbers.`)
  if (kind === 'min') return numbers.reduce((x, y) => Math.min(x, y))
  if (kind === 'max') return numbers.reduce((x, y) => Math.max(x, y))
  const total = numbers.reduce((x, y) => x + y, 0)
  return kind === 'sum' ? total : total / numbers.length
}

/** Joins features that share the same values in the chosen fields. */
export function dissolveLayer(
  input: OverlayLayer,
  { fields = [], statistics = [], multipart = true, resolution }: DissolveOptions = {},
): OverlayResult {
  const run = start({ resolution }),
    out = new Output(run),
    a = prepare(input, run)
  for (const field of [...fields, ...statistics.map((s) => s.field)])
    if (a.items.length && !a.fields.includes(field)) throw new Error(`${input.name} has no field ${field}.`)
  const groups = new Map<string, Item[]>()
  for (const item of a.items) {
    const key = JSON.stringify(fields.map((field) => item.row[field] ?? null))
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  for (const items of groups.values()) {
    const row: Row = Object.fromEntries(fields.map((field) => [field, items[0].row[field] ?? null]))
    for (const { field, kind } of statistics)
      row[`${kind.toUpperCase()}_${field}`] = statistic(
        kind,
        items.map((item) => item.row[field]),
      )
    const joined = unionAll(
      items.map((item) => item.shape),
      run,
    )
    if (multipart) out.add(joined, row)
    else for (let i = 0; i < joined.getNumGeometries(); i++) out.add(joined.getGeometryN(i), { ...row })
  }
  return out.done()
}
