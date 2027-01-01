import { metersPerDegree, polygonBounds, polygonParts, type PolygonGeometry } from '../calculations/polygon.js'
import { dateTimeInZone as resolveWallTime } from '../terrain/viewshed.js'

export { solarPosition } from '../terrain/viewshed.js'

export interface SolarPosition {
  /** Degrees clockwise from true north. */
  azimuth: number
  /** Degrees above the geometric horizon. */
  altitude: number
}

/** Resolve a wall-clock date/time with the zone's offset on that date, including DST. */
export function dateTimeInZone(date: string, minutes: number, timeZone: string): Date | null {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) return null
  const target = Date.parse(`${date}T00:00:00Z`) + minutes * 60000
  if (!Number.isFinite(target) || new Date(target).toISOString().slice(0, 10) !== date) return null
  return resolveWallTime(date, minutes, timeZone)
}

type Position = [number, number]

export interface ShadowSweep {
  /** Roof-edge displacement in metres on level ground, before clipping. */
  lengthM: number
  /** Individual WGS84 polygon coordinate arrays. Faces can overlap. */
  faces: Position[][][]
}

/**
 * Project the down-sun walls of a constant-height vertical extrusion onto flat
 * ground. Every ray from shaded ground to the sun first meets one of these
 * walls. Sweep courtyard edges too, without bridging gaps or concavities.
 * Union the faces and remove footprint interiors before measuring open shade.
 */
export function shadowSweep(geometry: PolygonGeometry, heightM: number, sun: SolarPosition): ShadowSweep {
  if (!Number.isFinite(heightM) || heightM <= 0) throw new RangeError('Use a positive building height in metres.')
  if (!Number.isFinite(sun.azimuth) || !(sun.altitude > 0 && sun.altitude <= 90))
    throw new RangeError('Use a finite azimuth and a sun elevation above 0° and at most 90°.')
  const [west, south, east, north] = polygonBounds(geometry)
  if (!(east > west && north > south && east - west < 180))
    throw new RangeError('Use a local, nonempty footprint away from the antimeridian.')
  const r = Math.PI / 180
  const angle = ((sun.azimuth % 360) + 360) % 360
  const lengthM = sun.altitude === 90 ? 0 : heightM / Math.tan(sun.altitude * r)
  const scale = metersPerDegree((south + north) / 2)
  // Cardinal bearings should never add a sliver parallel to a wall.
  const dx = angle % 180 === 0 ? 0 : (-lengthM * Math.sin(angle * r)) / scale.lng
  const dy = angle % 180 === 90 ? 0 : (-lengthM * Math.cos(angle * r)) / scale.lat
  if (![dx, dy].every(Number.isFinite) || west + dx < -180 || east + dx > 180 || south + dy < -90 || north + dy > 90)
    throw new RangeError('Projected shade crosses the date line or pole.')

  const faces: ShadowSweep['faces'] = []
  for (const polygon of polygonParts(geometry)) {
    for (const [index, ring] of polygon.entries()) {
      const last = ring[ring.length - 1]
      if (ring.length < 4 || ring[0][0] !== last[0] || ring[0][1] !== last[1])
        throw new RangeError('Use closed polygon rings with at least three corners.')
      // Calculate winding relative to the first point to retain precision for
      // small footprints. The solid lies on the opposite side of a hole.
      const [x, y] = ring[0]
      let twiceArea = 0
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = ring[i - 1]
        const [c, d] = ring[i]
        twiceArea += (a - x) * (d - y) - (b - y) * (c - x)
      }
      if (!twiceArea) throw new RangeError('Use a footprint with nonzero ring areas.')
      const interior = Math.sign(twiceArea) * (index === 0 ? 1 : -1)
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = ring[i - 1]
        const [c, d] = ring[i]
        const cross = (c - a) * dy - (d - b) * dx
        if (cross * interior >= 0) continue
        const p: Position = [a, b]
        const face: Position[] = [p, [c, d], [c + dx, d + dy], [a + dx, b + dy], p]
        faces.push([cross < 0 ? face.reverse() : face])
      }
    }
  }
  return { lengthM, faces }
}
