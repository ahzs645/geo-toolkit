import type { Geometry, Position } from 'geojson'
import { alongSegment } from './segment.js'
import type { VertexAddress } from './vertices.js'

/** The positions of a shape in lines: the parts of a line, the rings of an area, each point alone. */
function linesOf(g: Geometry): Position[][] {
  switch (g.type) {
    case 'Point':
      return g.coordinates.length ? [[g.coordinates]] : []
    case 'MultiPoint':
      return g.coordinates.map((p) => [p])
    case 'LineString':
      return [g.coordinates]
    case 'Polygon':
    case 'MultiLineString':
      return g.coordinates
    case 'MultiPolygon':
      return g.coordinates.flat()
    case 'GeometryCollection':
      return g.geometries.flatMap(linesOf)
  }
}
function each<T extends Geometry>(geometry: T, change: (p: Position) => Position): T {
  const deep = (value: unknown): unknown =>
    typeof (value as Position)[0] === 'number' ? change(value as Position) : (value as unknown[]).map(deep)
  if (geometry.type === 'GeometryCollection')
    return { ...geometry, geometries: geometry.geometries.map((child) => each(child, change)) }
  return { ...geometry, coordinates: deep(geometry.coordinates) }
}

/** Whether a position of a shape has a height. */
export const hasHeights = (geometry: Geometry | null | undefined): boolean =>
  !!geometry && linesOf(geometry).some((line) => line.some((p) => p.length > 2))
/** The shape without heights. One that has none is returned as it is. */
export const withoutHeights = <T extends Geometry>(geometry: T): T =>
  hasHeights(geometry) ? each(geometry, (p) => [p[0], p[1]]) : geometry

/**
 * Gives a height to the positions that have none, as overlays, cuts and sketches leave them. A position at a corner of
 * a source gets that corner's height, one on an edge the height between its two ends, and any other `otherwise`.
 * Heights that are there stay.
 */
export function withHeights<T extends Geometry>(
  geometry: T,
  sources: readonly Geometry[],
  otherwise = 0,
  tolerance = 0,
): T {
  if (linesOf(geometry).every((line) => line.every((p) => p.length > 2))) return geometry
  const lines = sources.flatMap(linesOf).filter((line) => line.some((p) => p.length > 2))
  const corners = new Map<string, number>()
  for (const line of lines)
    for (const p of line) if (p.length > 2 && !corners.has(`${p[0]},${p[1]}`)) corners.set(`${p[0]},${p[1]}`, p[2])
  const on = ([x, y]: Position) => {
    // Where a cut meets an edge its digits are rounded: it lies beside it by some of the last ones.
    const near = Math.max(tolerance, Math.max(Math.abs(x), Math.abs(y)) * 1e-12)
    let best = { away: near, z: otherwise }
    for (const line of lines)
      for (let i = 0; i < line.length; i++) {
        const [a, b] = [line[i], line[i + 1] ?? line[i]]
        if (Math.min(a[0], b[0]) > x + near || Math.max(a[0], b[0]) < x - near) continue
        if (Math.min(a[1], b[1]) > y + near || Math.max(a[1], b[1]) < y - near) continue
        const { t, away } = alongSegment([x, y], a, b)
        const [from, to] = [a[2] ?? otherwise, b[2] ?? otherwise]
        if (away < best.away || (away === 0 && best.away > 0)) best = { away, z: from + (to - from) * t }
      }
    return best.z
  }
  return each(geometry, (p) => (p.length > 2 ? p : [p[0], p[1], corners.get(`${p[0]},${p[1]}`) ?? on(p)]))
}

/** Sets the height of one corner, or of all when no address is given. The end of a ring goes with its start. */
export function setHeight<T extends Geometry>(geometry: T, z: number, address?: VertexAddress): T {
  if (!Number.isFinite(z)) throw Error('Enter a number.')
  if (!address) return each(geometry, (p) => [p[0], p[1], z])
  const next = structuredClone(geometry)
  let at: Geometry | undefined = next
  for (const i of address.collections) at = at?.type === 'GeometryCollection' ? at.geometries[i] : undefined
  if (!at || at.type === 'GeometryCollection') throw Error('This vertex is no longer available.')
  let points: unknown = at.type === 'Point' ? [at.coordinates] : at.coordinates
  const path = at.type === 'Point' ? [0] : address.coordinates
  for (const i of path.slice(0, -1)) points = (points as unknown[] | undefined)?.[i]
  const line = points as Position[] | undefined
  const [index] = path.slice(-1)
  if (!line?.[index]) throw Error('This vertex is no longer available.')
  line[index][2] = z
  if (/Polygon$/.test(at.type) && index === 0) line[line.length - 1][2] = z
  return next
}
