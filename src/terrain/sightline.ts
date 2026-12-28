/** Sightlines over terrain and standing canopy. Unknown terrain is NOT an unobstructed sightline. */
import {
  EARTH_RADIUS_METERS,
  lngLatToMercator,
  mercatorToLngLat,
  type CanopySource,
  type ElevationSource,
} from './terrain.js'

export function earthCurvatureDropMeters(distance: number, refraction = 0.13): number {
  return ((1 - refraction) * distance * distance) / (2 * EARTH_RADIUS_METERS)
}
export type GeoPoint = { lng: number; lat: number }
export type GroundPoint = GeoPoint & { groundElevationMeters: number }
export type SightlineOptions = {
  observerHeightMeters: number
  targetOffsetMeters: number
  stepMeters: number
  maxDistanceMeters: number
  refractionCoefficient: number
  clearanceMeters: number
  /** Upper bound on samples per ray (default 1200); longer rays are sampled more coarsely than stepMeters. */
  maxSteps?: number
}
export const DEFAULT_SIGHTLINE_OPTIONS: SightlineOptions = {
  observerHeightMeters: 1.6,
  targetOffsetMeters: 0,
  stepMeters: 20,
  maxDistanceMeters: 12000,
  refractionCoefficient: 0.13,
  clearanceMeters: 0.5,
}
export type SightlineResult = {
  visible: boolean
  distanceMeters: number
  blockedAtMeters: number | null
  status: 'visible' | 'occluded' | 'unknown' | 'out-of-range'
  /**
   * What hides an occluded target: `terrain` when the bare ground alone crosses
   * the sightline, `canopy` when only the timber on it does and the rest of the
   * ray is known. Absent when the cause cannot be told (an unknown stretch).
   * It lets a hidden sample be reported as screened by timber rather than by
   * the shape of the ground, which is the distinction a planning note makes.
   */
  occludedBy?: 'terrain' | 'canopy'
}
/** Great-circle distance, metres. */
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial great-circle bearing from `a` to `b`, 0–360° clockwise from north. */
export function bearingDegrees(a: GeoPoint, b: GeoPoint): number {
  const r = Math.PI / 180,
    d = (b.lng - a.lng) * r
  return (
    (Math.atan2(
      Math.sin(d) * Math.cos(b.lat * r),
      Math.cos(a.lat * r) * Math.sin(b.lat * r) - Math.sin(a.lat * r) * Math.cos(b.lat * r) * Math.cos(d),
    ) /
      r +
      360) %
    360
  )
}
export function metersPerDegree(latitude: number): { lng: number; lat: number } {
  const lat = (Math.PI * EARTH_RADIUS_METERS) / 180
  return { lat, lng: lat * Math.cos((latitude * Math.PI) / 180) }
}
export function testSightline(
  source: ElevationSource,
  observer: GroundPoint,
  target: GroundPoint,
  options: SightlineOptions,
  canopy?: CanopySource,
): SightlineResult {
  const distanceMeters = haversineMeters(observer, target)
  const answer = (status: SightlineResult['status'], blockedAtMeters: number | null = null): SightlineResult => ({
    status,
    visible: status === 'visible',
    distanceMeters,
    blockedAtMeters,
  })
  if (!Number.isFinite(distanceMeters)) return answer('unknown')
  if (distanceMeters > options.maxDistanceMeters) return answer('out-of-range')
  const eye = observer.groundElevationMeters + options.observerHeightMeters
  const targetHeight = target.groundElevationMeters + options.targetOffsetMeters
  if (!Number.isFinite(eye) || !Number.isFinite(targetHeight)) return answer('unknown')
  if (distanceMeters < 1) return answer('visible')
  if (!(options.stepMeters > 0)) throw new Error('Sightline step must be positive.')
  const steps = Math.min(options.maxSteps ?? 1200, Math.max(2, Math.ceil(distanceMeters / options.stepMeters)))
  const start = lngLatToMercator(observer.lng, observer.lat),
    end = lngLatToMercator(target.lng, target.lat)
  const slope =
    (targetHeight - earthCurvatureDropMeters(distanceMeters, options.refractionCoefficient) - eye) / distanceMeters
  let unknown = false,
    terrainUnknown = false,
    screenedAt: number | null = null
  for (let i = 1; i < steps; i++) {
    const f = i / steps,
      distance = distanceMeters * f
    const x = start[0] + (end[0] - start[0]) * f,
      y = start[1] + (end[1] - start[1]) * f
    const ll = source.elevationAtMercator ? null : mercatorToLngLat(x, y)
    const ground = source.elevationAtMercator ? source.elevationAtMercator(x, y) : source.elevationAt(ll![0], ll![1])
    const height = canopy && screenedAt === null ? canopy.heightAtMercator(x, y) : 0
    if (!Number.isFinite(ground)) {
      unknown = true
      terrainUnknown = true
      continue
    }
    if (!Number.isFinite(height)) {
      unknown = true
      continue
    }
    const limit =
      eye +
      slope * distance +
      earthCurvatureDropMeters(distance, options.refractionCoefficient) +
      options.clearanceMeters
    // A known obstruction establishes occlusion even if another part of the profile is unknown.
    if (ground > limit) return { ...answer('occluded', screenedAt ?? distance), occludedBy: 'terrain' }
    // Timber hides it here. Keep walking the bare ground, which no longer
    // samples the canopy, to tell screening from terrain.
    if (screenedAt === null && ground + height > limit) screenedAt = distance
  }
  if (screenedAt !== null)
    return terrainUnknown ? answer('occluded', screenedAt) : { ...answer('occluded', screenedAt), occludedBy: 'canopy' }
  return answer(unknown ? 'unknown' : 'visible')
}
