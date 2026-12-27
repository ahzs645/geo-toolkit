import type { Geometry, Position } from 'geojson'
import { albersToLngLat, lngLatToAlbers } from '../bc-albers.js'

/** BC Albers metres, or longitude and latitude. */
export type LayerEpsg = 3005 | 4326
/** `[west, south, east, north]`, x before y in either system. */
export type Box = [number, number, number, number]

/** Where BC Albers has a place for everything, with much room round the province, in degrees. */
export const ALBERS: Box = [-150, 42, -100, 66]

/** The box in the other system that holds all of this one, whose sides turn into curves on the way. */
export function moveBox(box: Box, from: LayerEpsg, to: LayerEpsg): Box {
  if (from === to) return box
  const move = to === 3005 ? lngLatToAlbers : albersToLngLat
  const [west, south, east, north] = box
  const out: Box = [Infinity, Infinity, -Infinity, -Infinity]
  const steps = 32
  for (let i = 0; i <= steps; i++) {
    const x = west + ((east - west) * i) / steps
    const y = south + ((north - south) * i) / steps
    for (const [px, py] of [move(x, south), move(x, north), move(west, y), move(east, y)]) {
      out[0] = Math.min(out[0], px)
      out[1] = Math.min(out[1], py)
      out[2] = Math.max(out[2], px)
      out[3] = Math.max(out[3], py)
    }
  }
  return out
}

function eachPosition(geometry: Geometry, visit: (position: Position) => void) {
  const walk = (c: unknown): void => {
    if (!Array.isArray(c)) return
    if (typeof c[0] === 'number') visit(c as Position)
    else c.forEach(walk)
  }
  if (geometry.type === 'GeometryCollection') geometry.geometries.forEach((part) => eachPosition(part, visit))
  else walk(geometry.coordinates)
}

/**
 * Whether a geometry the server chose for this box is where it should be: `straight` if so, `swapped` if it is
 * only with its axes exchanged (latitude first, as some servers write EPSG:4326), `elsewhere` if neither. `beside` is
 * no more than the box's own size away: ArcGIS turns a box into the system of its layer, where it is larger.
 */
export function axisOrder(geometry: Geometry, box: Box): 'straight' | 'swapped' | 'beside' | 'elsewhere' {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity]
  eachPosition(geometry, ([x, y]) => {
    b[0] = Math.min(b[0], x)
    b[1] = Math.min(b[1], y)
    b[2] = Math.max(b[2], x)
    b[3] = Math.max(b[3], y)
  })
  // Rounding, and the slack between a box and its reprojection.
  const size = Math.max(box[2] - box[0], box[3] - box[1])
  const meets = ([minX, minY, maxX, maxY]: Box, slack = size * 0.05 + 1e-3) =>
    maxX >= box[0] - slack && minX <= box[2] + slack && maxY >= box[1] - slack && minY <= box[3] + slack
  return meets(b) ? 'straight' : meets([b[1], b[0], b[3], b[2]]) ? 'swapped' : meets(b, size) ? 'beside' : 'elsewhere'
}

export function swapAxes<G extends Geometry>(geometry: G): G {
  const swap = (c: unknown): unknown =>
    Array.isArray(c) ? (typeof c[0] === 'number' ? [c[1], c[0], ...c.slice(2)] : c.map(swap)) : c
  if (geometry.type === 'GeometryCollection') return { ...geometry, geometries: geometry.geometries.map(swapAxes) }
  return { ...geometry, coordinates: swap(geometry.coordinates) }
}

/** A geometry in degrees, in another system. */
export function moveGeometry<G extends Geometry>(geometry: G, to: LayerEpsg): G {
  if (to === 4326) return geometry
  const move = (c: unknown): unknown =>
    Array.isArray(c) ? (typeof c[0] === 'number' ? lngLatToAlbers(c[0], c[1]) : c.map(move)) : c
  if (geometry.type === 'GeometryCollection')
    return { ...geometry, geometries: geometry.geometries.map((part) => moveGeometry(part, to)) }
  return { ...geometry, coordinates: move(geometry.coordinates) }
}
