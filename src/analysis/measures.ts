/** Sizes of shapes, on a plane of metres or on the ground. */
import type { Geometry } from 'geojson'
import { geodesicLength, geodesicRingArea, type LngLat } from '../calculations/geodesic.js'
import type { Coordinates } from './units.js'

/** Perimeter or length in metres and area in square metres, as a geodatabase shows them. Points have neither. */
export function planarMeasures(geometry: Geometry): Record<string, number> {
  if (/Point$|Collection$/.test(geometry.type)) return {}
  let length = 0,
    area = 0
  const line = (points: number[][]) => {
    let turn = 0
    // From the first vertex, so large coordinates do not swamp a small area.
    const [ox, oy] = points[0]
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i - 1],
        [u, w] = points[i]
      length += Math.hypot(u - x, w - y)
      turn += (x - ox) * (w - oy) - (u - ox) * (y - oy)
    }
    return Math.abs(turn) / 2
  }
  const polygon = (rings: number[][][]) =>
    rings.forEach((ring, i) => {
      area += (i ? -1 : 1) * line(ring)
    })
  if (geometry.type === 'LineString') line(geometry.coordinates)
  if (geometry.type === 'MultiLineString') geometry.coordinates.forEach(line)
  if (geometry.type === 'Polygon') polygon(geometry.coordinates)
  if (geometry.type === 'MultiPolygon') geometry.coordinates.forEach(polygon)
  return { Shape_Length: length, ...(geometry.type.endsWith('Polygon') ? { Shape_Area: area } : {}) }
}

/** Metres of a line or square metres of a polygon, on the ground. Points have neither. */
export function sizeOf(geometry: Geometry, coordinates: Coordinates): number {
  if (coordinates === 'metres') {
    const { Shape_Area, Shape_Length } = planarMeasures(geometry)
    return Shape_Area ?? Shape_Length ?? 0
  }
  const rings = (polygon: number[][][]) =>
    polygon.reduce((sum, ring, i) => sum + (i ? -1 : 1) * geodesicRingArea(ring.slice(0, -1) as LngLat[]), 0)
  if (geometry.type === 'Polygon') return rings(geometry.coordinates)
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.reduce((sum, polygon) => sum + rings(polygon), 0)
  if (geometry.type === 'LineString') return geodesicLength(geometry.coordinates as LngLat[])
  if (geometry.type === 'MultiLineString')
    return geometry.coordinates.reduce((sum, line) => sum + geodesicLength(line as LngLat[]), 0)
  return 0
}
