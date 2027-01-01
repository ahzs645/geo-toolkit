import { EARTH_RADIUS_KM, haversineKm, type BBox } from './geo.js'
import { metersPerDegree, pointInPolygon, polygonParts, type GeoPoint, type PolygonGeometry } from './polygon.js'

/**
 * Shortest distance in metres to occupied polygon area, zero on or inside it.
 * Project onto each finite edge in an east/north frame at the query latitude,
 * including courtyard boundaries. This local model is for neighbourhood-scale
 * non-wrapping WGS84 polygons. The default retains the planar forestry metric.
 * 'haversine' measures to the projected edge point on the toolkit's sphere,
 * treating sub-micrometre interpolation noise at a boundary as zero.
 */
export function distanceToPolygon(
  point: GeoPoint,
  geometry: PolygonGeometry,
  metric: 'local' | 'haversine' = 'local',
): number {
  if (pointInPolygon(geometry, point.lng, point.lat)) return 0
  const scale = metersPerDegree(point.lat)
  let distance = Infinity
  for (const rings of polygonParts(geometry))
    for (const ring of rings)
      for (let i = 1; i < ring.length; i++) {
        const a = ring[i - 1],
          b = ring[i]
        const ax = (a[0] - point.lng) * scale.lng,
          ay = (a[1] - point.lat) * scale.lat
        const bx = (b[0] - point.lng) * scale.lng,
          by = (b[1] - point.lat) * scale.lat
        const dx = bx - ax,
          dy = by - ay,
          length2 = dx * dx + dy * dy
        const t = length2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0
        const metres =
          metric === 'local'
            ? Math.hypot(ax + t * dx, ay + t * dy)
            : haversineKm(point.lat, point.lng, a[1] + t * (b[1] - a[1]), a[0] + t * (b[0] - a[0])) * 1000
        distance = Math.min(distance, metres)
      }
  return metric === 'haversine' && distance < 1e-6 ? 0 : distance
}

const WORLD_M = Math.PI * EARTH_RADIUS_KM * 1000

/** A spherical search cap. If it crosses the date line or a pole, include all longitudes. */
function searchBounds({ lng, lat }: GeoPoint, metres: number): BBox {
  const rad = Math.PI / 180
  const angle = metres / (EARTH_RADIUS_KM * 1000)
  const south = Math.max(-90, lat - angle / rad)
  const north = Math.min(90, lat + angle / rad)
  const span = Math.asin(Math.min(1, Math.sin(angle) / Math.cos(lat * rad))) / rad
  if (south === -90 || north === 90 || lng - span < -180 || lng + span > 180) return [-180, south, 180, north]
  return [lng - span, south, lng + span, north]
}

/**
 * Find the closest point or polygon in metres. Accept a list or an index
 * callback returning all features whose bounds intersect the supplied box.
 * A box hit is only a candidate. Stop once the measured best lies within
 * the searched radius, so features outside cannot beat it.
 */
export function nearestFeature<F extends GeoJSON.Feature<GeoJSON.Point | PolygonGeometry>>(
  point: GeoPoint,
  source: readonly F[] | ((bounds: BBox) => readonly F[]),
) {
  if (!(Math.abs(point.lng) <= 180 && Math.abs(point.lat) <= 90)) return null
  let best: { feature: F; metres: number } | null = null
  const seen = new Set<F>()
  let radius = typeof source === 'function' ? 50 : WORLD_M
  for (;;) {
    const candidates = typeof source === 'function' ? source(searchBounds(point, radius)) : source
    for (const feature of candidates) {
      if (seen.has(feature)) continue
      seen.add(feature)
      const g = feature.geometry
      const metres =
        g.type === 'Point'
          ? haversineKm(point.lat, point.lng, g.coordinates[1], g.coordinates[0]) * 1000
          : distanceToPolygon(point, g, 'haversine')
      if (Number.isFinite(metres) && (!best || metres < best.metres)) best = { feature, metres }
      if (metres === 0) return best
    }
    if (radius >= WORLD_M || (best && best.metres <= radius)) return best
    // Roughly double the search area per pass. Cap it at the best hit so
    // sparse areas beside dense clusters avoid evaluating the whole cluster.
    radius = Math.min(WORLD_M, radius * Math.SQRT2, best?.metres ?? Infinity)
  }
}
