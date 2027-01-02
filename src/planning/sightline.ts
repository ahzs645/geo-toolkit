import { polygonParts, type PolygonGeometry } from '../calculations/polygon.js'
import { sectionSpans } from './footprint.js'
import { localPoint } from './site.js'

type Position = [number, number]
export type SightlineSpan = { fromM: number; toM: number; boundary: boolean }

// Below this tolerance, projection roundoff can put the same wall on different
// sides of a ray when the endpoints are reversed. Units are metres.
const EPS = 1e-7

/**
 * A finite, straight WGS84 section in local metres, with north at 0° and east at 90°.
 * Project once onto the ray axes, then intersect rings analytically using sectionSpans.
 * Point tangencies have no positive length. A run along a wall is returned separately
 * from an interior crossing, irrespective of ring winding and ray direction.
 */
export function sightlineSection(observer: Position, target: Position) {
  if (Math.abs(observer[0] - target[0]) >= 180) throw RangeError('Choose a local section away from the antimeridian.')
  const origin: Position = [(observer[0] + target[0]) / 2, (observer[1] + target[1]) / 2]
  const [x, y] = localPoint(origin, observer)
  const [endX, endY] = localPoint(origin, target)
  const lengthM = Math.hypot(endX - x, endY - y)
  if (lengthM <= EPS) throw RangeError('Choose two different sightline endpoints.')
  const east = (endX - x) / lengthM
  const north = (endY - y) / lengthM
  const headingDeg = ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360

  function spans(geometry: PolygonGeometry): SightlineSpan[] {
    const events: { at: number; delta: number; boundary: boolean }[] = []
    function add(left: number, right: number, boundary: boolean) {
      const from = Math.max(0, left)
      const to = Math.min(lengthM, right)
      if (to - from <= EPS) return
      events.push({ at: from, delta: 1, boundary }, { at: to, delta: -1, boundary })
    }
    const polygons = polygonParts(geometry).map((polygon) =>
      polygon.map((ring) => {
        const projected = ring.map(([lng, lat]) => {
          const [px, py] = localPoint(origin, [lng, lat])
          const along = (px - x) * east + (py - y) * north
          const across = (py - y) * east - (px - x) * north
          return [along, Math.abs(across) < EPS ? 0 : across]
        })
        for (let i = 1; i < projected.length; i++) {
          const [a, ay] = projected[i - 1]
          const [b, by] = projected[i]
          if (ay === 0 && by === 0) add(Math.min(a, b), Math.max(a, b), true)
        }
        return projected
      }),
    )
    for (const [a, b] of sectionSpans(polygons, 0)) add(a, b, false)

    // The section uses half-open edges. Give coincident wall spans priority so
    // neither ray direction counts the wall as a definite interior traversal.
    events.sort((a, b) => a.at - b.at)
    const result: SightlineSpan[] = []
    let inside = 0
    let boundary = 0
    let fromM = 0
    for (const event of events) {
      if ((inside > 0 || boundary > 0) && event.at - fromM > EPS) {
        result.push({ fromM, toM: event.at, boundary: boundary > 0 })
      }
      if (event.boundary) boundary += event.delta
      else inside += event.delta
      fromM = event.at
    }
    return result
  }

  const [lng, lat] = observer
  const dx = target[0] - lng
  const dy = target[1] - lat
  function pointAt(metres: number): Position {
    if (!Number.isFinite(metres) || metres < 0 || metres > lengthM)
      throw RangeError('Choose a distance along the sightline.')
    const fraction = metres / lengthM
    return [lng + dx * fraction, lat + dy * fraction]
  }

  return { lengthM, headingDeg, spans, pointAt }
}
