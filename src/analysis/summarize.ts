/** What lies inside each polygon: how many, how much, and statistics of its fields, as ArcGIS's Summarize Within. */
import type { Feature, Geometry } from 'geojson'
import { fieldNames, freeName } from './fields.js'
import { sizeOf } from './measures.js'
import {
  DEGREE_RESOLUTION,
  intersectLayers,
  METRE_RESOLUTION,
  type OverlayLayer,
  type OverlayResult,
  type Row,
} from './overlay.js'
import {
  areaUnits,
  isAreaUnit,
  isLinearUnit,
  linearUnits,
  unitKeyword,
  type AreaUnit,
  type Coordinates,
  type LinearUnit,
} from './units.js'

export type SummaryStatistic = 'sum' | 'mean' | 'min' | 'max'
export interface SummarizeOptions {
  coordinates: Coordinates
  /** Keep polygons with nothing inside; true unless set. */
  keepAll?: boolean
  /** Sums and means count a line or polygon by the share of it that is inside. */
  fields?: readonly { field: string; statistic: SummaryStatistic }[]
  /** Adds the length or area inside, in this unit, where the items have one. Points are only counted. */
  unit?: LinearUnit | AreaUnit
}
export interface SummarizeResult extends OverlayResult {
  /** Polygons in the result with nothing inside. */
  empty: number
}
const kinds = ['Point', 'Polyline', 'Polygon'] as const
export function summarizeWithin(
  zones: OverlayLayer,
  items: OverlayLayer,
  { coordinates, keepAll = true, fields = [], unit }: SummarizeOptions,
): SummarizeResult {
  const number = (layer: OverlayLayer, name: string) => ({
    name,
    features: layer.features.map((f, id) => ({ ...f, id, properties: {} })),
  })
  const pieces = intersectLayers(number(zones, 'zone'), number(items, 'item'), {
    resolution: coordinates === 'metres' ? METRE_RESOLUTION : DEGREE_RESOLUTION,
    attributes: 'only-fid',
  })
  const type = items.features.find((f) => f.geometry)?.geometry?.type ?? 'Point'
  const kind = type.endsWith('Polygon') ? 2 : type.endsWith('LineString') ? 1 : 0
  const inside = new Map<number, { item: number; size: number }[]>()
  for (const { geometry, properties } of pieces.collection.features) {
    const zone = Number(properties.FID_zone)
    const list = inside.get(zone) ?? []
    if (!list.length) inside.set(zone, list)
    list.push({ item: Number(properties.FID_item), size: sizeOf(geometry, coordinates) })
  }
  const whole = new Map<number, number>()
  /** The share of a line or polygon that is inside; a point is all there. */
  const share = ({ item, size }: { item: number; size: number }) => {
    if (!kind) return 1
    let all = whole.get(item)
    if (all === undefined) whole.set(item, (all = sizeOf(items.features[item].geometry!, coordinates)))
    return all ? Math.min(1, size / all) : 0
  }
  const taken = fieldNames(zones.features)
  const column = (name: string) => {
    const answer = freeName(name, taken)
    taken.push(answer)
    return answer
  }
  const per =
    kind === 2 && isAreaUnit(unit) ? areaUnits[unit] : kind === 1 && isLinearUnit(unit) ? linearUnits[unit] : 0
  const total = per ? column(`sum_${kind === 2 ? 'Area' : 'Length'}_${unitKeyword(unit!)}`) : null
  const count = column(kinds[kind] + '_Count')
  const summaries = fields.map((f) => ({ ...f, column: column(`${f.statistic}_${f.field}`) }))
  const features = zones.features.flatMap((zone, n): Feature<Geometry, Row>[] => {
    const found = inside.get(n) ?? []
    if (!zone.geometry || (!found.length && !keepAll)) return []
    const row: Row = { ...zone.properties }
    if (total) row[total] = found.reduce((sum, piece) => sum + piece.size, 0) / per
    row[count] = found.length
    for (const { field, statistic, column } of summaries) {
      const values = found.flatMap((piece) => {
        const value = items.features[piece.item].properties?.[field]
        if (value === null || value === undefined || value === '') return []
        if (typeof value !== 'number') throw Error(`${field} does not hold numbers.`)
        return [{ value, share: share(piece) }]
      })
      const sum = values.reduce((all, v) => all + v.value * v.share, 0)
      const weight = values.reduce((all, v) => all + v.share, 0)
      row[column] = !values.length
        ? null
        : statistic === 'sum'
          ? sum
          : statistic === 'mean'
            ? weight
              ? sum / weight
              : null
            : values.reduce(
                (best, { value }) => (statistic === 'min' ? Math.min(best, value) : Math.max(best, value)),
                values[0].value,
              )
    }
    return [{ type: 'Feature', geometry: zone.geometry, properties: row }]
  })
  return {
    ...pieces,
    collection: { type: 'FeatureCollection', features },
    empty: features.filter((f) => !f.properties[count]).length,
  }
}
