/**
 * JSTS overlays that survive real boundary files. Coordinates are planar: project longitude and
 * latitude first where areas or distances matter. JSTS can fail to node lines that nearly coincide,
 * so a failed overlay is tried again on a coarser coordinate grid. No DOM or network.
 */
import GeoJSONReader from 'jsts/org/locationtech/jts/io/GeoJSONReader.js'
import GeoJSONWriter from 'jsts/org/locationtech/jts/io/GeoJSONWriter.js'
import GeometryFactory from 'jsts/org/locationtech/jts/geom/GeometryFactory.js'
import type Geometry from 'jsts/org/locationtech/jts/geom/Geometry.js'
import OverlayOp from 'jsts/org/locationtech/jts/operation/overlay/OverlayOp.js'
import UnaryUnionOp from 'jsts/org/locationtech/jts/operation/union/UnaryUnionOp.js'
import PrecisionModel from 'jsts/org/locationtech/jts/geom/PrecisionModel.js'
import GeometryPrecisionReducer from 'jsts/org/locationtech/jts/precision/GeometryPrecisionReducer.js'

export type { Geometry }
export const factory = new GeometryFactory()
export const reader = new GeoJSONReader(factory)
export const writer = new GeoJSONWriter()

/** A 10 cm grid in metres: the usual cure for a non-noded intersection. */
export const coarse = new PrecisionModel(10)

export const geometryType = (g: Geometry) => (g as unknown as { getGeometryType(): string }).getGeometryType()

export const isEmpty = (g: Geometry) => (g as unknown as { isEmpty(): boolean }).isEmpty()

/** The polygons of a geometry: an overlay can leave lines and points beside them, and JSTS's overlay refuses mixed collections. */
export function polygonal(g: Geometry): Geometry {
  if (geometryType(g) !== 'GeometryCollection') return g
  const polys: Geometry[] = []
  const walk = (x: Geometry) => {
    const t = geometryType(x)
    if (t === 'Polygon') polys.push(x)
    else if (t === 'MultiPolygon' || t === 'GeometryCollection')
      for (let i = 0; i < x.getNumGeometries(); i++) walk(x.getGeometryN(i))
  }
  walk(g)
  return factory.createMultiPolygon(polys as never) as unknown as Geometry
}

export const isNodingFailure = (e: unknown) =>
  e instanceof Error && /non-noded|TopologyException/i.test(`${e.name} ${e.message}`)

/** Runs an overlay, and again on each coarser grid in turn while JSTS fails to node it. */
export function robustOn<T>(grids: readonly PrecisionModel[], op: (...g: Geometry[]) => T, ...inputs: Geometry[]): T {
  let failure: unknown
  for (const grid of [null, ...grids]) {
    try {
      return op(...(grid ? inputs.map((g) => GeometryPrecisionReducer.reduce(g, grid)) : inputs))
    } catch (e) {
      if (!isNodingFailure(e)) throw e
      failure = e
    }
  }
  throw failure
}

/** `robustOn` for polygons in metres: the 10 cm grid, and any stray lines and points of an earlier overlay left out. */
export const robust = <T>(op: (...g: Geometry[]) => T, ...raw: Geometry[]): T =>
  robustOn([coarse], op, ...raw.map(polygonal))

export const area = (g: Geometry | null) => (g ? g.getArea() : 0)
/** Envelopes only: the overlay that follows finds whether they really meet. */
export const intersects = (a: Geometry, b: Geometry) => a.getEnvelopeInternal().intersects(b.getEnvelopeInternal())
/** The area two shapes share, or null where they share none (touching along an edge is not sharing ground). */
export const intersection = (a: Geometry, b: Geometry): Geometry | null => {
  if (!intersects(a, b)) return null
  const g = robust((x, y) => OverlayOp.intersection(x, y), a, b)
  return g.isEmpty() || !(g.getArea() > 0) ? null : g
}
export const union = (list: Geometry[]): Geometry | null =>
  list.length === 0
    ? null
    : list.length === 1
      ? list[0]
      : robust((c) => UnaryUnionOp.union(c), factory.createGeometryCollection(list))
