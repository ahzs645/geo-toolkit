import { useEffect, useId, useMemo, useRef } from 'react'
import { useMap } from './map-context.js'
import { retainMapImage } from './map-images.js'
import { registerMapLayerOrder } from './map-layer-order.js'
import { releaseGeoJsonSource, retainGeoJsonSource, updateGeoJsonSource } from './map-shared-source.js'
import { effectSums, type DrawMarker, type SymbolLayer } from '../layout/symbol-layers.js'
import { MapCircleLayer } from './layers/circle.js'
import { MapFillLayer } from './layers/fill.js'
import { MapLineLayer } from './layers/line.js'
import type { MapFeatureClickHandler, MapStyleExpression } from './layers/types.js'
import { syncLayerZoomRange, type MapLayerZoomRange } from './layers/zoom.js'
import {
  markerPlaces,
  symbolImage,
  symbolPlan,
  withBandLimits,
  type PlannedLayer,
  type SizeStops,
  type SymbolGeometry,
} from './symbol-plan.js'

export type MapSymbolLayersProps = MapLayerZoomRange & {
  data: GeoJSON.FeatureCollection
  geometry: SymbolGeometry
  /** The symbol's layers, the first on top. */
  layers: readonly SymbolLayer[]
  /** Stable map-local shared source key. */
  sourceKey?: string
  layerOrder?: number
  /** The order of one layer of the symbol, in place of `layerOrder` and its place in the list: joins symbols by layer. */
  orderOf?: (index: number) => number
  /** Draws a marker of the host's own about 0, 0, in points. */
  draw?: DrawMarker
  /** How much of the symbol's own strength is left, 0 to 1. */
  strength?: number
  stops?: SizeStops
  /** A point inside an area, for a marker at its centre. */
  inside?: (geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon) => GeoJSON.Position | null
  filter?: MapStyleExpression | null
  visible?: boolean
  /** Whether features answer the pointer, wherever the symbol has gaps too. */
  interactive?: boolean
  pickPriority?: number
  onFeatureClick?: MapFeatureClickHandler
}
/** So close that a map's other layers do not come between them. */
const step = 0.000002

/**
 * Draws features with a symbol of several layers: strokes with their ends, dashes and offsets, fills, hatching, and
 * markers on points, along lines and in areas. The same description draws a patch with `symbolLayerMarks` of `/layout`.
 */
export function MapSymbolLayers({
  data,
  geometry,
  layers,
  sourceKey,
  layerOrder = 0,
  orderOf,
  draw,
  strength = 1,
  stops,
  inside,
  filter,
  visible = true,
  interactive = true,
  pickPriority,
  onFeatureClick,
  minZoom,
  maxZoom,
}: MapSymbolLayersProps) {
  const said = JSON.stringify([layers, geometry, strength, stops])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const plan = useMemo(() => symbolPlan(layers, geometry, { strength, stops, draw }), [said, draw])
  const bands = layers.some((l) => l.kind === 'fill' && !l.off && effectSums(l.effects).band !== undefined)
  const drawn = useMemo(() => (bands ? withBandLimits(data) : data), [data, bands])
  const common = { filter, visible, minZoom, maxZoom }
  const key = sourceKey ? sourceKey + (bands ? '-bands' : '') : undefined
  const width = Math.max(1, ...layers.map((l) => (l.kind === 'stroke' ? l.width : l.kind === 'marker' ? l.size : 0))) * (96 / 72) // prettier-ignore
  const touch = { ...common, data, sourceKey, layerOrder: layerOrder - step * layers.length, interactive, pickPriority, onFeatureClick } // prettier-ignore
  const seen = new Map<string, number>()
  return (
    <>
      {interactive && geometry === 'polygon' && <MapFillLayer {...touch} fillColor="#ffffff" fillOpacity={0} lineColor="#ffffff" lineWidth={0} lineOpacity={0} />}
      {interactive && geometry === 'line' && <MapLineLayer {...touch} opacity={0} color="#ffffff" width={width} />}
      {interactive && geometry === 'point' && <MapCircleLayer {...touch} opacity={0} color="#ffffff" radius={width / 2} strokeWidth={0} />}
      {plan.map((each) => {
        const nth = seen.get(`${each.index}${each.type}`) ?? 0
        seen.set(`${each.index}${each.type}`, nth + 1)
        const order = orderOf?.(each.index) ?? layerOrder - each.index * step
        return <Planned key={`${each.index}-${each.type}-${nth}`} plan={each} data={drawn} sourceKey={key} order={order + nth * step * 0.1} inside={inside} {...common} />
      })}
    </>
  ) // prettier-ignore
}

type PlannedProps = Pick<MapSymbolLayersProps, 'data' | 'sourceKey' | 'inside' | 'filter' | 'visible' | 'minZoom' | 'maxZoom'> & { plan: PlannedLayer; order: number } // prettier-ignore
const none: Record<string, unknown> = {}
function Planned({ plan, data, sourceKey, order, inside, filter, visible, minZoom, maxZoom }: PlannedProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const { type, image } = plan
  const placement = JSON.stringify(plan.places)
  const shown = useMemo(
    () => (plan.places ? markerPlaces(data, plan.places, inside) : data),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, placement, inside],
  )
  const sourceId = sourceKey && !plan.places ? `symbols-shared-${sourceKey}` : `symbols-src-${uid}`
  const layerId = `symbols-layer-${uid}`
  const layout: Record<string, unknown> = { visibility: visible ? 'visible' : 'none', ...plan.layout }
  const latest = useRef({ layout, paint: plan.paint, filter })
  latest.current = { layout, paint: plan.paint, filter }
  const painted = useRef({ layout: none, paint: none })
  const held = useRef(image)
  held.current = image

  // The image goes in before the layer that names it, and a new one before the old one leaves.
  useEffect(() => {
    if (isLoaded && map && held.current) return retainMapImage(map, symbolImage(held.current))
  }, [isLoaded, map, image?.id])
  useEffect(() => {
    if (!isLoaded || !map) return
    retainGeoJsonSource(map, sourceId)
    const { layout, paint, filter } = latest.current
    map.addLayer({ id: layerId, type, source: sourceId, ...(filter ? { filter } : {}), layout, paint } as never)
    painted.current = { layout, paint }
    const releaseOrder = registerMapLayerOrder(map, [layerId], order)
    return () => {
      releaseOrder()
      try {
        if (!map.getStyle()) return
        if (map.getLayer(layerId)) map.removeLayer(layerId)
        releaseGeoJsonSource(map, sourceId)
      } catch {
        // The map is already gone.
      }
    }
  }, [isLoaded, map, sourceId, layerId, type, order])
  useEffect(() => {
    if (isLoaded && map) syncLayerZoomRange(map, [layerId], { minZoom, maxZoom })
  }, [isLoaded, map, layerId, type, order, sourceId, minZoom, maxZoom])
  useEffect(() => {
    if (isLoaded && map) updateGeoJsonSource(map, sourceId, shown)
  }, [shown, isLoaded, map, sourceId, type, order])
  useEffect(() => {
    if (isLoaded && map?.getLayer(layerId)) map.setFilter(layerId, (filter ?? null) as never)
  }, [filter, isLoaded, layerId, map])
  const drawing = JSON.stringify([layout, plan.paint])
  useEffect(() => {
    if (!isLoaded || !map?.getLayer(layerId)) return
    const { layout, paint } = latest.current
    const before = painted.current
    // What is no longer said goes back to its default.
    const changes = (was: Record<string, unknown>, now: Record<string, unknown>) =>
      [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((key) => JSON.stringify(was[key]) !== JSON.stringify(now[key])) // prettier-ignore
    for (const key of changes(before.layout, layout)) map.setLayoutProperty(layerId, key as never, layout[key] as never)
    for (const key of changes(before.paint, paint)) map.setPaintProperty(layerId, key as never, paint[key] as never)
    painted.current = { layout, paint }
  }, [drawing, isLoaded, layerId, map])
  return null
}
