/**
 * Geometry of an eye-level camera standing on a line over terrain: placing it along the line, the direction it
 * looks, stepping off the line, and the pitch and roll MapLibre is handed. DOM-free and MapLibre-free.
 */
import { EARTH_RADIUS_METERS } from '../terrain/terrain.js'

export type LngLat = { lng: number; lat: number }
/** A point of the line the camera stands on, with its distance along the line from the first point, metres. */
export type PathVertex = { lng: number; lat: number; distanceAlongMeters: number }
/** A station along the line (an analysis sample, say): the pose reports the nearest one's index. */
export type PathStation = { lng: number; lat: number; groundElevationMeters: number; distanceAlongMeters: number }
/** A point the camera looks at, with its elevation above sea level, metres. */
export type LookAt = { lng: number; lat: number; elevationMeters: number }

/** Great-circle distance, metres. */
export function haversineMeters(a: LngLat, b: LngLat): number {
  const rad = Math.PI / 180
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial great-circle bearing from `a` to `b`, 0–360° clockwise from north. */
export function bearingDegrees(a: LngLat, b: LngLat): number {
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

/**
 * The line's vertices with their distance along it. Repeated points are dropped; a coordinate that is not a finite
 * longitude and latitude (|lat| ≤ 85) throws, with `label` naming the line in the message.
 */
export function pathFromCoordinates(
  coordinates: ReadonlyArray<readonly [number, number]>,
  label = 'path',
): PathVertex[] {
  const result: PathVertex[] = []
  for (const [lng, lat] of coordinates) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 85)
      throw new Error(`Invalid ${label} coordinate.`)
    const previous = result[result.length - 1],
      distance = previous ? haversineMeters(previous, { lng, lat }) : 0
    if (previous && distance < 0.001) continue
    result.push({ lng, lat, distanceAlongMeters: (previous?.distanceAlongMeters ?? 0) + distance })
  }
  return result
}

/** The point `distance` metres along the line (clamped to it), with the bearing of the segment it is on. */
export function placeAlongPath(path: readonly PathVertex[], distance: number) {
  if (!path.length) return null
  const end = path[path.length - 1].distanceAlongMeters,
    d = Math.max(0, Math.min(end, distance))
  if (path.length === 1) return { ...path[0], travelBearing: 0 }
  let lo = 1,
    hi = path.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (path[mid].distanceAlongMeters < d) lo = mid + 1
    else hi = mid
  }
  const a = path[lo - 1],
    b = path[lo],
    fraction = (d - a.distanceAlongMeters) / (b.distanceAlongMeters - a.distanceAlongMeters)
  return {
    lng: a.lng + fraction * (b.lng - a.lng),
    lat: a.lat + fraction * (b.lat - a.lat),
    distanceAlongMeters: d,
    travelBearing: bearingDegrees(a, b),
  }
}

/**
 * How far along the line the point nearest to `point` lies, in metres: a click on a plan's line seeks the eye-level
 * view there. Measured on a local flat projection per segment, which is ample for a line a few kilometres long.
 */
export function distanceAlongPath(path: readonly PathVertex[], point: LngLat): number | null {
  if (!path.length || !Number.isFinite(point.lng) || !Number.isFinite(point.lat)) return null
  const metresPerLng = 111_320 * Math.cos((point.lat * Math.PI) / 180),
    metresPerLat = 110_574
  let best = Infinity,
    along = path[0].distanceAlongMeters
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i]
    const bx = (b.lng - a.lng) * metresPerLng,
      by = (b.lat - a.lat) * metresPerLat,
      px = (point.lng - a.lng) * metresPerLng,
      py = (point.lat - a.lat) * metresPerLat
    const lengthSquared = bx * bx + by * by
    const t = lengthSquared > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / lengthSquared)) : 0
    const dx = px - t * bx,
      dy = py - t * by,
      distance = dx * dx + dy * dy
    if (distance < best) {
      best = distance
      along = a.distanceAlongMeters + t * (b.distanceAlongMeters - a.distanceAlongMeters)
    }
  }
  return along
}

/** Index of the station nearest `distance` along the line (stations sorted by distance). */
export function nearestStation(stations: readonly PathStation[], distance: number): number {
  if (stations.length < 2) return 0
  let lo = 0,
    hi = stations.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (stations[mid].distanceAlongMeters < distance) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && distance - stations[lo - 1].distanceAlongMeters <= stations[lo].distanceAlongMeters - distance
    ? lo - 1
    : lo
}

/**
 * The bearing and map pitch for an eye at `altitude` looking at `target` (or along `fallback` when there is none),
 * with the viewer's yaw and tilt on top. The pitch is held between 40° and 110°.
 */
export function viewRotation(
  position: { lng: number; lat: number; travelBearing: number },
  altitude: number,
  target: LookAt | null,
  fallback: number,
  yaw: number,
  tilt: number,
) {
  const bearing = target ? bearingDegrees(position, target) : fallback
  const rise = target
    ? (Math.atan2(target.elevationMeters - altitude, Math.max(1, haversineMeters(position, target))) * 180) / Math.PI
    : 0
  return { bearing: (((bearing + yaw) % 360) + 360) % 360, pitch: Math.max(40, Math.min(110, 90 + rise + tilt)) }
}

/** Metres east and north of the line position the walker has stepped. */
export type WalkOffset = { east: number; north: number }

export const NO_WALK: WalkOffset = { east: 0, north: 0 }

/** Walking speeds, metres a second: a stroll across a slope, and a jog to a better spot. */
export const WALK_SPEEDS = { normal: 6, fast: 30 } as const

/** How far off the line the walker is allowed, metres. */
export const MAX_WALK_METERS = 2000

/**
 * One step of walking, relative to where the camera looks: `forward` along the view bearing, `right` across it, in
 * metres, held within `MAX_WALK_METERS` of the line. Pure; the controller checks the ground is loaded at the result
 * before the walker stands on it (`EyeLevelController.canStand`).
 */
export function walkStep(offset: WalkOffset, bearing: number, forward: number, right: number): WalkOffset {
  const radians = (bearing * Math.PI) / 180
  const east = offset.east + Math.sin(radians) * forward + Math.cos(radians) * right
  const north = offset.north + Math.cos(radians) * forward - Math.sin(radians) * right
  const distance = Math.hypot(east, north)
  if (distance <= MAX_WALK_METERS) return { east, north }
  return { east: (east / distance) * MAX_WALK_METERS, north: (north / distance) * MAX_WALK_METERS }
}

/** The walker's ground position: the line position moved by the offset. */
export function offsetPosition<T extends LngLat>(point: T, offset: WalkOffset | null | undefined): T {
  if (!offset || (offset.east === 0 && offset.north === 0)) return point
  const metresPerLat = 111320,
    metresPerLng = 111320 * Math.cos((point.lat * Math.PI) / 180)
  return { ...point, lng: point.lng + offset.east / metresPerLng, lat: point.lat + offset.north / metresPerLat }
}

/** Look across a short window of the line, without moving the eye off it. */
export function lookAheadOnPath(path: readonly PathVertex[], distance: number, windowMeters = 30) {
  const before = placeAlongPath(path, distance - windowMeters)
  const after = placeAlongPath(path, distance + windowMeters)
  if (!before || !after) return null
  return { before, after, bearing: bearingDegrees(before, after), span: haversineMeters(before, after) }
}

/** Moves an angle `amount` (0–1) of the way to `next` the short way round. */
export function smoothAngle(previous: number, next: number, amount: number): number {
  const delta = ((next - previous + 540) % 360) - 180
  return (previous + delta * amount + 360) % 360
}

/**
 * How far from dead level the camera is kept. A map pitch of exactly 90° (looking straight at the horizon) crashes
 * MapLibre's GPU process with 3D terrain on: a level view from a 360° photo did it every time, and a line whose
 * look-ahead grade came out at exactly zero would too. A tenth of a degree down is invisible.
 */
export const HORIZON_MARGIN_DEGREES = 0.1

/** Every pitch handed to an eye-level map goes through this. */
export function horizonSafePitch(pitch: number): number {
  return Math.abs(pitch - 90) < HORIZON_MARGIN_DEGREES ? 90 - HORIZON_MARGIN_DEGREES : pitch
}

/**
 * The lowest map pitch a fixed look may take, degrees (0 looks straight down). A line-level look keeps
 * `viewRotation`'s 40° (50° below the horizon), but a photo from the air can look further down than that; a pitch of
 * exactly 0 would put the camera's 40 m target infinitely far below it, so it stops just short.
 */
export const FIXED_LOOK_MIN_PITCH = 2

/** A fixed look: a heading, a pitch in degrees above the horizon and a roll (positive raises the right side). */
export type FixedLook = { bearing: number; pitch: number; roll?: number }

/**
 * The camera's bearing, map pitch and map roll for a fixed look with the viewer's yaw and tilt on top. The roll is
 * MapLibre's: it turns the picture counter-clockwise for a positive value (its matrix rotates camera space by −roll
 * with y down), which is what a camera turned with its right side lowered sees. A photo's roll raises its right side,
 * so the map's is its negative (`mapRollForPhoto`).
 */
export function fixedLookRotation(look: FixedLook, yaw: number, tilt: number) {
  return {
    bearing: (((look.bearing + yaw) % 360) + 360) % 360,
    pitch: Math.max(FIXED_LOOK_MIN_PITCH, Math.min(110, 90 + look.pitch + tilt)),
    roll: mapRollForPhoto(look.roll ?? 0),
  }
}

/** MapLibre's roll for a photo's roll: opposite in sign (see `fixedLookRotation`). Never −0. */
export function mapRollForPhoto(roll: number): number {
  return Number.isFinite(roll) && roll !== 0 ? -roll : 0
}

/** Compass bearing from one point to another, 0–360° clockwise from north, on a local flat earth. */
export function bearingBetween(from: LngLat, to: LngLat): number {
  const east = (to.lng - from.lng) * 111_320 * Math.cos((from.lat * Math.PI) / 180)
  const north = (to.lat - from.lat) * 110_574
  return ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360
}

/** The point `meters` out from `origin` along a compass bearing, on a local flat earth. */
export function pointAlongBearing(origin: LngLat, bearing: number, meters: number): LngLat {
  const radians = (bearing * Math.PI) / 180
  return {
    lng: origin.lng + (Math.sin(radians) * meters) / (111_320 * Math.cos((origin.lat * Math.PI) / 180)),
    lat: origin.lat + (Math.cos(radians) * meters) / 110_574,
  }
}
