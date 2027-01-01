import { geometryBounds } from '../calculations/geo.js'
import { localPoint, offsetPoint } from './site.js'
import type { SiteBuilding } from './types.js'

type LngLat = [number, number]
type Footprint = SiteBuilding['geometry']

function footprintOrigin(geometry: Footprint): LngLat {
  const box = geometryBounds(geometry)
  if (!box || box[2] === box[0] || box[3] === box[1] || box[2] - box[0] >= 180)
    throw new RangeError('Use a nonempty local footprint away from the antimeridian.')
  return [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]
}

function mapCoordinates(geometry: Footprint, transform: (point: LngLat) => LngLat): Footprint {
  const polygon = (rings: GeoJSON.Position[][]) =>
    rings.map((ring) => ring.map(([x, y, ...rest]) => [...transform([x, y]), ...rest]))
  return geometry.type === 'Polygon'
    ? { type: 'Polygon', coordinates: polygon(geometry.coordinates) }
    : { type: 'MultiPolygon', coordinates: geometry.coordinates.map(polygon) }
}

/**
 * Rotate clockwise about the footprint's bounding-box centre. Move that pivot
 * to the optional destination while preserving local dimensions at the new latitude.
 * Axes after longitude and latitude are passed through unchanged.
 */
export function transformFootprint(geometry: Footprint, clockwiseDeg: number, destination?: LngLat): Footprint {
  const origin = footprintOrigin(geometry)
  const radians = ((clockwiseDeg % 360) * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return mapCoordinates(geometry, (point) => {
    const [x, y] = localPoint(origin, point)
    return offsetPoint(destination ?? origin, cos * x + sin * y, cos * y - sin * x)
  })
}

/** Project all parts and courtyards into local metres east and north of the same geographic origin. */
export function footprintPlan(geometry: Footprint) {
  const origin = footprintOrigin(geometry)
  const plan = mapCoordinates(geometry, (point) => localPoint(origin, point))
  const [west, south, east, north] = geometryBounds(plan)!
  const polygons = plan.type === 'Polygon' ? [plan.coordinates] : plan.coordinates
  return { origin, polygons, west, south, width: east - west, depth: north - south }
}

/**
 * Interior eastings on an east–west cut through footprintPlan().polygons.
 * A crossing includes its lower endpoint only, so shared vertices count once.
 * Courtyards and gaps between parts stay open regardless of winding order.
 */
export function sectionSpans(polygons: GeoJSON.Position[][][], northing: number): [number, number][] {
  if (!Number.isFinite(northing)) throw new RangeError('Use a finite northing.')
  const spans: [number, number][] = []
  for (const polygon of polygons) {
    const crossings: number[] = []
    for (const ring of polygon) {
      for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1]
        const [bx, by] = ring[i]
        if ((ay <= northing && northing < by) || (by <= northing && northing < ay)) {
          crossings.push(ax + ((northing - ay) * (bx - ax)) / (by - ay))
        }
      }
    }
    crossings.sort((a, b) => a - b)
    for (let i = 1; i < crossings.length; i += 2) {
      if (crossings[i] > crossings[i - 1]) spans.push([crossings[i - 1], crossings[i]])
    }
  }
  return spans.sort((a, b) => a[0] - b[0])
}
