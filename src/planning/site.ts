import { geometryBounds, type BBox } from '../calculations/geo.js'
import { metersPerDegree } from '../calculations/polygon.js'
import { layoutStreetBands, type StreetBand } from './street.js'
import type { SiteBuilding, StudyBuilding } from './types.js'

type Position = [number, number]
const METRES_PER_DEGREE = metersPerDegree(0).lat

function eastScale([lng, lat]: Position) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) >= 90 || Math.abs(lng) > 180)
    throw new RangeError('Use a valid geographic origin away from the poles.')
  return metersPerDegree(lat).lng
}

/** Local equirectangular offsets for neighbourhood-scale design, with north positive. */
export function localPoint(origin: Position, point: Position): [eastM: number, northM: number] {
  const east = (point[0] - origin[0]) * eastScale(origin)
  const north = (point[1] - origin[1]) * METRES_PER_DEGREE
  if (
    !Number.isFinite(east) ||
    !Number.isFinite(north) ||
    Math.abs(point[1]) >= 90 ||
    Math.abs(point[0]) > 180 ||
    Math.abs(point[0] - origin[0]) > 180
  )
    throw new RangeError('Local coordinates require a finite, non-wrapping extent.')
  return [east, north]
}

/** Inverse of localPoint for the same origin. Does not wrap the antimeridian. */
export function offsetPoint(origin: Position, eastM: number, northM: number): Position {
  const lng = origin[0] + eastM / eastScale(origin)
  const lat = origin[1] + northM / METRES_PER_DEGREE
  if (
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    Math.abs(lng) > 180 ||
    Math.abs(lat) >= 90 ||
    Math.abs(lng - origin[0]) > 180
  )
    throw new RangeError('Local offset leaves the geographic extent.')
  return [lng, lat]
}

/** A closed counter-clockwise rectangle. Bearing rotates the north edge clockwise. */
export function siteRectangle(center: Position, widthM: number, heightM: number, bearingDeg = 0): GeoJSON.Polygon {
  if (!(widthM > 0 && heightM > 0) || ![widthM, heightM, bearingDeg].every(Number.isFinite))
    throw new RangeError('Use positive site dimensions and a finite bearing.')
  const radians = (bearingDeg * Math.PI) / 180
  const c = Math.cos(radians),
    s = Math.sin(radians)
  const corner = (x: number, y: number) =>
    offsetPoint(center, (x * widthM * c + y * heightM * s) / 2, (y * heightM * c - x * widthM * s) / 2)
  const ring = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]
  return { type: 'Polygon', coordinates: [[...ring, ring[0]]] }
}

/**
 * Drapes an occupied cross section along a straight segment. Looking from
 * start to end, the first band is on the left. Shared edges are identical.
 * Unused right-of-way is not silently distributed to any band.
 */
export function streetBandPolygons(
  start: Position,
  end: Position,
  bands: readonly Pick<StreetBand, 'width'>[],
): GeoJSON.Polygon[] {
  const [east, north] = localPoint(start, end)
  const length = Math.hypot(east, north)
  if (length <= 0) throw new RangeError('The street endpoints must be distinct.')
  const { width, positions } = layoutStreetBands(bands)
  const edge = (distance: number, along: 0 | 1) => {
    const offset = (distance - width / 2) / length
    return offsetPoint(start, along * east + north * offset, along * north - east * offset)
  }
  return positions.map(({ start: left, end: right }) => {
    if (right === left) throw new RangeError('A mapped band must have positive width.')
    const ring = [edge(left, 0), edge(right, 0), edge(right, 1), edge(left, 1)]
    return { type: 'Polygon', coordinates: [[...ring, ring[0]]] }
  })
}

export type BuildingChange = 'added' | 'removed' | 'edited' | 'unchanged'

/** Pair records by ID before calling. Derived study areas do not constitute an edit. */
export function buildingChange(before?: SiteBuilding, after?: SiteBuilding): BuildingChange {
  if (!before && !after) throw new Error('Provide a building in at least one scenario.')
  if (!before) return 'added'
  if (!after) return 'removed'
  if (before.id !== after.id) throw new Error('Compare records for the same building.')
  if (before === after) return 'unchanged'
  return before.heightM === after.heightM &&
    before.floors === after.floors &&
    before.name === after.name &&
    before.use === after.use &&
    (before.floorUses === after.floorUses ||
      JSON.stringify(before.floorUses ?? []) === JSON.stringify(after.floorUses ?? [])) &&
    before.source === after.source &&
    (before.groundM ?? null) === (after.groundM ?? null) &&
    (before.year ?? null) === (after.year ?? null) &&
    (before.geometry === after.geometry ||
      (before.geometry.type === after.geometry.type &&
        JSON.stringify(before.geometry.coordinates) === JSON.stringify(after.geometry.coordinates)))
    ? 'unchanged'
    : 'edited'
}

/** Prefer a measured height. A per-floor assumption never fills a record lacking both values. */
export function buildingHeightM(building: Pick<SiteBuilding, 'heightM' | 'floors'>, floorHeightM: number) {
  const { heightM, floors } = building
  if (heightM !== null && Number.isFinite(heightM) && heightM > 0) return heightM
  if (
    floors === null ||
    !Number.isInteger(floors) ||
    floors <= 0 ||
    !Number.isFinite(floorHeightM) ||
    floorHeightM <= 0
  )
    return null
  const height = floors * floorHeightM
  return Number.isFinite(height) ? height : null
}

export type FootprintArea = (geometry: SiteBuilding['geometry'], site: GeoJSON.Polygon, siteBounds: BBox) => number

/**
 * Filter by positive intersection, retaining whole geometries for edits.
 * The caller supplies the polygon engine, coordinate system and area policy.
 * Keep the resulting footprint sum separate from a union of overlapping sites.
 */
export function clipFootprints(
  buildings: readonly SiteBuilding[],
  site: GeoJSON.Polygon,
  intersectionAreaM2: FootprintArea,
): StudyBuilding[] {
  const extent = geometryBounds(site)
  if (!extent) throw new Error('Missing study area.')
  const included: StudyBuilding[] = []
  for (const building of buildings) {
    const box = geometryBounds(building.geometry)
    if (!box || box[2] <= extent[0] || box[0] >= extent[2] || box[3] <= extent[1] || box[1] >= extent[3]) continue
    const footprintM2 = intersectionAreaM2(building.geometry, site, extent)
    if (!Number.isFinite(footprintM2) || footprintM2 < 0) throw new Error('Invalid footprint intersection area.')
    if (footprintM2 > 0) included.push({ ...building, footprintM2 })
  }
  return included
}

/**
 * Reuse intersections across immutable inventory snapshots. Keep one instance
 * per measurement policy. Replace the array and each changed geometry or site
 * on edit. Cached results belong to the caller and must be treated as immutable.
 */
export function createFootprintClipper(measure: FootprintArea) {
  const sites = new WeakMap<
    GeoJSON.Polygon,
    {
      areas: WeakMap<SiteBuilding['geometry'], number>
      inventories: WeakMap<readonly SiteBuilding[], StudyBuilding[]>
    }
  >()
  return (buildings: readonly SiteBuilding[], site: GeoJSON.Polygon): StudyBuilding[] => {
    let cache = sites.get(site)
    if (!cache) {
      cache = { areas: new WeakMap(), inventories: new WeakMap() }
      sites.set(site, cache)
    }
    const { areas, inventories } = cache
    const previous = inventories.get(buildings)
    if (previous) return previous
    const records = clipFootprints(buildings, site, (geometry, boundary, siteBounds) => {
      const value = areas.get(geometry)
      if (value !== undefined) return value
      const area = measure(geometry, boundary, siteBounds)
      // clipFootprints rejects invalid results. A retried measurement must be able to recover.
      if (Number.isFinite(area) && area >= 0) areas.set(geometry, area)
      return area
    })
    inventories.set(buildings, records)
    return records
  }
}
