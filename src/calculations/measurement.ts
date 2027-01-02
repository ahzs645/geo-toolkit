import { distanceKm } from './geo.js'
import { MEAN_EARTH_RADIUS_METERS } from './polygon.js'

type Point = [number, number]

/** Close an open [longitude, latitude] path without changing its input. */
export function closeRing(points: Point[]): Point[] {
  if (!points.length) return points
  const first = points[0]
  const last = points[points.length - 1]
  return first[0] === last[0] && first[1] === last[1] ? points : [...points, first]
}

/** A drawing affordance for an open path, not a polygon validity check. */
export function measurementCanClose(points: readonly Point[]): boolean {
  return points.length >= 3
}

/** Sum great-circle segment lengths in kilometres. Supply a closed path for a perimeter. */
export function lineLengthKm(points: readonly Point[]): number {
  let length = 0
  for (let i = 1; i < points.length; i++) length += distanceKm(points[i - 1], points[i])
  return length
}

/** Radius and circumference in kilometres, approximate planar area in square metres. */
export function circleMeasurementStats(center: Point | null, edge: Point | null) {
  if (!center || !edge) return null
  const radius = distanceKm(center, edge)
  return { radius, perimeter: 2 * Math.PI * radius, area: Math.PI * (radius * 1000) ** 2 }
}

// Draw on the mean-radius sphere used for the original measurement overlay.
// Its reported great-circle distance retains distanceKm's 6371 km convention.
const SPHERE_RADIUS_KM = MEAN_EARTH_RADIUS_METERS / 1000

/**
 * Closed [longitude, latitude] ring, clockwise from north. Radii are in km.
 * Vertices wrap to [-180, 180). Split crossing rings before planar operations.
 */
export function circleCoordinates(center: Point, radiusKm: number, steps = 96): Point[] {
  if (!(radiusKm > 0) || !Number.isFinite(radiusKm)) return []
  if (!Number.isSafeInteger(steps) || steps < 3) throw new RangeError('A circle needs at least three whole steps.')
  const latitude = (center[1] * Math.PI) / 180
  const longitude = (center[0] * Math.PI) / 180
  const arc = radiusKm / SPHERE_RADIUS_KM
  const points = Array.from({ length: steps }, (_, index): Point => {
    const bearing = (index / steps) * Math.PI * 2
    const sine = Math.sin(latitude) * Math.cos(arc) + Math.cos(latitude) * Math.sin(arc) * Math.cos(bearing)
    const lat = Math.asin(Math.max(-1, Math.min(1, sine)))
    const lng =
      longitude +
      Math.atan2(
        Math.sin(bearing) * Math.sin(arc) * Math.cos(latitude),
        Math.cos(arc) - Math.sin(latitude) * Math.sin(lat),
      )
    return [(((lng * 180) / Math.PI + 540) % 360) - 180, (lat * 180) / Math.PI]
  })
  return closeRing(points)
}
