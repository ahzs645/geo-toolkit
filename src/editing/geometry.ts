import type { Polygon, MultiPolygon, LineString, MultiLineString, Position, Point } from 'geojson'
import * as clipping from 'polyclip-ts'
type Coordinates = ReturnType<typeof clipping.union>
import GeoJSONReader from 'jsts/org/locationtech/jts/io/GeoJSONReader.js'
import GeoJSONWriter from 'jsts/org/locationtech/jts/io/GeoJSONWriter.js'
import GeometryFactory from 'jsts/org/locationtech/jts/geom/GeometryFactory.js'
import Polygonizer from 'jsts/org/locationtech/jts/operation/polygonize/Polygonizer.js'
import UnaryUnionOp from 'jsts/org/locationtech/jts/operation/union/UnaryUnionOp.js'
import IsValidOp from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js'
import BufferOp from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js'
import InteriorPointArea from 'jsts/org/locationtech/jts/algorithm/InteriorPointArea.js'
import inside from '@turf/boolean-point-in-polygon'

export type Surface = Polygon | MultiPolygon
export type Path = LineString | MultiLineString
const reader = new GeoJSONReader(new GeometryFactory())
const writer = new GeoJSONWriter()
const polygons = (g: Surface) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates)
const coordinates = (g: Surface) => polygons(g) as Coordinates
const lines = (g: Path) => (g.type === 'LineString' ? [g.coordinates] : g.coordinates)

export function explode(g: Surface): Polygon[] {
  return polygons(g).map((coordinates) => ({ type: 'Polygon', coordinates }))
}

function checkLine(ring: Position[], closed = false) {
  if (ring.length < (closed ? 4 : 2) || ring.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1])))
    throw Error('Incomplete line or invalid coordinates.')
  const first = ring[0],
    last = ring[ring.length - 1]
  if (closed && (first[0] !== last[0] || first[1] !== last[1])) throw Error('Close the polygon ring.')
  if (ring.every(([x, y]) => x === first[0] && y === first[1])) throw Error('The line has no length.')
}

/** Planar area in squared input units. Translate before summing to retain small slivers on large grids. */
export function planarArea(g: Surface | null) {
  let total = 0
  if (g)
    for (const rings of polygons(g))
      rings.forEach((ring, index) => {
        const [x, y] = ring[0]
        let twice = 0
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1],
            b = ring[i]
          twice += (a[0] - x) * (b[1] - y) - (b[0] - x) * (a[1] - y)
        }
        total += ((index === 0 ? 1 : -1) * Math.abs(twice)) / 2
      })
  return total
}

export function invalidSurface(g: Surface): { message: string; location?: Point } | null {
  try {
    if (!polygons(g).length) throw Error('Empty polygon.')
    for (const rings of polygons(g)) {
      if (!rings.length) throw Error('Missing outer ring.')
      rings.forEach((r) => checkLine(r, true))
    }
    const error = new IsValidOp(reader.read(g)).getValidationError()
    if (error) {
      const p = error.getCoordinate()
      return { message: error.getMessage(), location: p ? { type: 'Point', coordinates: [p.x, p.y] } : undefined }
    }
    if (!(planarArea(g) > 0)) throw Error('Polygon has no area.')
    return null
  } catch (error) {
    return { message: error instanceof Error ? error.message : 'Invalid polygon.' }
  }
}

function checked<T extends Surface>(g: T): T {
  const issue = invalidSurface(g)
  if (issue) throw Error(issue.message)
  return g
}
function result(coords: Coordinates): Surface | null {
  if (!coords.length) return null
  return coords.length === 1
    ? { type: 'Polygon', coordinates: coords[0] }
    : { type: 'MultiPolygon', coordinates: coords }
}

/** Inputs must share a planar CRS. Empty intersections/differences are null. Topology failures propagate. */
export function clip(a: Surface, b: Surface) {
  return result(clipping.intersection(coordinates(a), coordinates(b)))
}
export function subtract(a: Surface, b: Surface) {
  return result(clipping.difference(coordinates(a), coordinates(b)))
}
export function dissolve(parts: Surface[]): Surface {
  if (!parts.length) throw Error('Select at least one polygon.')
  const joined = result(clipping.union(coordinates(parts[0]), ...parts.slice(1).map(coordinates)))
  if (!joined) throw Error('No area remains.')
  return joined
}
/** Round caps and joins with eight segments per quadrant. Distance is per side in input units. */
export function bufferLines(paths: Path[], distance: number): Surface {
  if (!Number.isFinite(distance) || distance <= 0) throw Error('Enter a positive buffer distance.')
  const parts = paths.flatMap(lines)
  if (!parts.length) throw Error('Choose at least one line.')
  parts.forEach((line) => checkLine(line))
  const buffered = BufferOp.bufferOp(reader.read({ type: 'MultiLineString', coordinates: parts }), distance, 8)
  return checked(writer.write(buffered) as Surface)
}

/** Polygonize only the supplied linework. With a mask, include its rings and discard exterior faces and holes. */
export function buildFaces(paths: Path[], mask?: Surface): Polygon[] {
  const parts = paths.flatMap(lines)
  parts.forEach((line) => checkLine(line))
  if (mask) parts.push(...polygons(checked(mask)).flat())
  if (!parts.length) return []
  const polygonizer = new Polygonizer()
  polygonizer.add(UnaryUnionOp.union(reader.read({ type: 'MultiLineString', coordinates: parts })))
  const iter = polygonizer.getPolygons().iterator()
  const faces: Polygon[] = []
  while (iter.hasNext()) {
    const polygon = iter.next()
    const p = InteriorPointArea.getInteriorPoint(polygon)
    if (mask && (!p || !inside({ type: 'Point', coordinates: [p.x, p.y] }, mask))) continue
    faces.push(writer.write(polygon) as Polygon)
  }
  return faces
}

export function splitSurface(g: Surface, paths: Path[]) {
  const pieces = buildFaces(paths, g)
  if (pieces.length <= polygons(g).length)
    throw Error('The cutter does not split the polygon. Extend it across the polygon boundary.')
  return pieces
}

export type NamedSurface = { id: string; geometry: Surface }
export type GeometryIssue = {
  kind: 'invalid' | 'overlap' | 'gap' | 'spill'
  ids: string[]
  geometry: Surface | Point
  area?: number
  message?: string
}

/** Check peers, and optionally require an exact partition of a parent. No gap/overlap cancellation. */
export function checkCoverage(peers: NamedSurface[], parent?: Surface, areaTolerance = 0): GeometryIssue[] {
  if (!Number.isFinite(areaTolerance) || areaTolerance < 0) throw Error('Invalid area tolerance.')
  if (parent) checked(parent)
  const issues: GeometryIssue[] = []
  const report = (kind: GeometryIssue['kind'], ids: string[], geometry: Surface | null) => {
    const area = planarArea(geometry)
    if (geometry && area > areaTolerance) issues.push({ kind, ids, geometry, area })
  }
  const valid = peers.filter(({ id, geometry }) => {
    const error = invalidSurface(geometry)
    if (error) issues.push({ kind: 'invalid', ids: [id], geometry: error.location ?? geometry, message: error.message })
    return !error
  })
  const bounds = valid.map(({ geometry }) => reader.read(geometry).getEnvelopeInternal())
  for (let i = 0; i < valid.length; i++) {
    const a = valid[i]
    for (let j = 0; j < i; j++) {
      const b = valid[j]
      if (bounds[i].intersects(bounds[j])) report('overlap', [a.id, b.id], clip(a.geometry, b.geometry))
    }
    if (parent) report('spill', [a.id], subtract(a.geometry, parent))
  }
  if (parent && valid.length === peers.length)
    report('gap', [], valid.length ? subtract(parent, dissolve(valid.map((p) => p.geometry))) : parent)
  return issues
}
