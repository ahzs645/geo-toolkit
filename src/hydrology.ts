import { haversineKm } from './calculations/geo.js'

// Portable schema. Lines always run downstream. Do not infer a station/segment
// relationship from proximity, or generate a return period from the discharge.
export type StreamSegment = GeoJSON.Feature<
  GeoJSON.LineString,
  {
    id: string
    name: string
    order: number | null
    lengthM: number | null
    gradientPct: number | null
    upstreamKm2: number | null
    group: string | null
    routeId: string | null
    downstreamMeasureM: number | null
  }
>
export type FlowGauge = GeoJSON.Feature<
  GeoJSON.Point,
  {
    id: string
    name: string
    dischargeM3s: number | null
    levelM: number | null
    returnPeriod: string | null
    updatedAt: string | null
  }
>
export type HydrologyFeature = StreamSegment | FlowGauge
export function isStreamSegment(item: HydrologyFeature): item is StreamSegment {
  return item.geometry.type === 'LineString'
}

const number = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const nonnegative = (v: unknown) => (number(v) !== null && Number(v) >= 0 ? Number(v) : null)
const label = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const identifier = (v: unknown) => (number(v) === null ? label(v) : String(v))
const validPoint = (p: unknown): p is GeoJSON.Position =>
  Array.isArray(p) &&
  p.length >= 2 &&
  p.length <= 3 &&
  p.every(Number.isFinite) &&
  Math.abs(p[0]) <= 180 &&
  Math.abs(p[1]) <= 90

function timestamp(v: unknown) {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const date = new Date(v)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

type Fields = Record<string, unknown>
export function createStreamSegment(coordinates: unknown, p: Fields): StreamSegment | null {
  const id = identifier(p.id)
  if (!id || !Array.isArray(coordinates) || coordinates.length < 2 || !coordinates.every(validPoint)) return null
  const order = nonnegative(p.order)
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates },
    properties: {
      id,
      name: label(p.name) || 'Unnamed stream',
      order: order && Number.isInteger(order) ? order : null,
      lengthM: nonnegative(p.lengthM),
      gradientPct: number(p.gradientPct),
      upstreamKm2: nonnegative(p.upstreamKm2),
      group: label(p.group) || null,
      routeId: identifier(p.routeId) || null,
      downstreamMeasureM: nonnegative(p.downstreamMeasureM),
    },
  }
}

export function createFlowGauge(coordinates: unknown, p: Fields): FlowGauge | null {
  const id = identifier(p.id)
  if (!id || !validPoint(coordinates)) return null
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates },
    properties: {
      id,
      name: label(p.name) || id,
      levelM: number(p.levelM),
      dischargeM3s: number(p.dischargeM3s),
      returnPeriod: label(p.returnPeriod) || null,
      updatedAt: timestamp(p.updatedAt),
    },
  }
}

export function parseHydrologyGeoJSON(json: unknown) {
  const collection = json as GeoJSON.FeatureCollection
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features) || !collection.features.length)
    throw new Error('Choose a non-empty GeoJSON FeatureCollection.')
  const streams: StreamSegment[] = []
  const gauges: FlowGauge[] = []
  const seen = new Set<string>()
  for (const [i, f] of collection.features.entries()) {
    const p = f?.properties ?? {}
    const fields = { ...p, id: p.id ?? f?.id }
    const feature =
      f?.geometry?.type === 'LineString'
        ? createStreamSegment(f.geometry.coordinates, fields)
        : f?.geometry?.type === 'Point'
          ? createFlowGauge(f.geometry.coordinates, fields)
          : null
    if (!feature) throw new Error(`Feature ${i + 1} needs an ID and valid WGS84 LineString or Point coordinates.`)
    const key = hydrologyKey(feature)
    if (seen.has(key)) throw new Error(`Duplicate ID on feature ${i + 1}. Each layer needs unique IDs.`)
    seen.add(key)
    if (isStreamSegment(feature)) streams.push(feature)
    else gauges.push(feature)
  }
  return { streams, gauges }
}

export const hydrologyKey = (feature: HydrologyFeature) => feature.geometry.type + ':' + feature.properties.id
export function hydrologyLocation(item: HydrologyFeature): [number, number] {
  const c = isStreamSegment(item)
    ? item.geometry.coordinates[Math.floor(item.geometry.coordinates.length / 2)]
    : item.geometry.coordinates
  return [c[0], c[1]]
}

export function streamElevationProfile(line: StreamSegment) {
  const points = line.geometry.coordinates
  if (!points.every((p) => Number.isFinite(p[2]))) return null
  let length = 0
  const elevations = points.map((point, i) => {
    if (i) length += 1000 * haversineKm(points[i - 1][1], points[i - 1][0], point[1], point[0])
    return { distanceM: length, elevationM: point[2] }
  })
  if (length === 0) return null
  return { lengthM: length, samples: elevations }
}
