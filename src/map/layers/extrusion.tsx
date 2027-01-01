import { useEffect, useId, useMemo } from 'react'
import type { ExpressionSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { releaseGeoJsonSource, retainGeoJsonSource, updateGeoJsonSource } from '../map-shared-source.js'
import { SELECTION_COLOR } from '../map-styles.js'
import { useFeaturePointer } from './feature-pointer.js'
import {
  EMPTY_SELECTED_IDS,
  type MapFeatureClickHandler,
  type MapFeatureHtml,
  type MapFeatureId,
  type MapStyleExpression,
  type MapStyleValue,
} from './types.js'

export interface MapExtrusionLayerProps {
  /** Polygon or MultiPolygon footprints. Other geometry in a mixed collection is ignored. */
  data: GeoJSON.FeatureCollection | string
  /** Share a source across extrusion layers with identical data and feature identity. */
  sourceKey?: string
  layerOrder?: number
  /** Roof and wall colour. MapLibre shades each face using the map light. */
  color: MapStyleValue<string>
  /** Top in metres above ground. The host supplies measured or estimated heights. */
  height: MapStyleValue<number>
  /** Bottom in metres above ground, no higher than the top (default 0). */
  base?: MapStyleValue<number>
  /** Layer-wide opacity in [0, 1]. MapLibre ignores individual colour alpha values. */
  opacity?: number
  verticalGradient?: boolean
  visible?: boolean
  filter?: MapStyleExpression | null
  /** Unique property for selection, hover and click (default 'id'). */
  idProperty?: string
  selectedId?: MapFeatureId | null
  selectedIds?: readonly MapFeatureId[]
  selectionColor?: string
  /** Optional hover highlight. Selection takes precedence. */
  hoverColor?: string
  hoverEnabled?: boolean
  /** Set false to let the pointer pass through to other tools. */
  interactive?: boolean
  onFeatureClick?: MapFeatureClickHandler
  /** Escape any data interpolated into these HTML strings. */
  hoverHtml?: MapFeatureHtml
  clickHtml?: MapFeatureHtml
}

type ExtrusionLayer = Extract<LayerSpecification, { type: 'fill-extrusion' }>
const polygons: ExpressionSpecification = ['in', ['geometry-type'], ['literal', ['Polygon', 'MultiPolygon']]]

/** Keep selection on the one rendered solid, without drawing coincident faces. */
export function extrusionColor(
  color: MapStyleValue<string>,
  idProperty: string,
  selected: readonly MapFeatureId[],
  selectionColor: string,
  hoverKey: string,
  hoverColor?: string,
): MapStyleValue<string> {
  if (!selected.length && !hoverColor) return color
  const cases: unknown[] = ['case']
  if (selected.length) {
    const ids = Array.from(new Set(selected.map(String)))
    const id = ['get', idProperty]
    cases.push(['all', ['!=', id, null], ['in', ['to-string', id], ['literal', ids]]], selectionColor)
  }
  if (hoverColor) cases.push(['boolean', ['feature-state', hoverKey], false], hoverColor)
  // MapLibre only accepts zoom as the input to a top-level step/interpolate.
  // Decorate each output in that case, leaving the stops and input untouched.
  if (Array.isArray(color)) {
    const step = color[0] === 'step'
    const input = color[step ? 1 : 2]
    if (Array.isArray(input) && input[0] === 'zoom') {
      return color.map((value, i) => (i >= (step ? 2 : 4) && i % 2 === 0 ? [...cases, value] : value))
    }
  }
  return [...cases, color]
}

/** A single map-local source lease. Release paint first so siblings can retain their own layers. */
export function mountExtrusion(map: MapLibreMap, layer: ExtrusionLayer, idProperty: string) {
  retainGeoJsonSource(map, layer.source, idProperty)
  map.addLayer(layer)
  return () => {
    if (!map.getStyle()) return
    if (map.getLayer(layer.id)) map.removeLayer(layer.id)
    releaseGeoJsonSource(map, layer.source)
  }
}

export function MapExtrusionLayer({
  data,
  sourceKey,
  layerOrder,
  color,
  height,
  base = 0,
  opacity = 1,
  verticalGradient = true,
  visible = true,
  filter,
  idProperty = 'id',
  selectedId,
  selectedIds = EMPTY_SELECTED_IDS,
  selectionColor = SELECTION_COLOR,
  hoverColor,
  hoverEnabled = true,
  interactive = true,
  onFeatureClick,
  hoverHtml,
  clickHtml,
}: MapExtrusionLayerProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const layerId = `extrusion-layer-${uid}`
  const sourceId = sourceKey ? `extrusion-shared-${sourceKey}` : `extrusion-src-${uid}`
  const paint = useMemo(
    () => ({
      'fill-extrusion-color': extrusionColor(
        color,
        idProperty,
        selectedId == null ? selectedIds : [selectedId, ...selectedIds],
        selectionColor,
        layerId,
        hoverColor,
      ),
      'fill-extrusion-height': height,
      'fill-extrusion-base': base,
      'fill-extrusion-opacity': opacity,
      'fill-extrusion-vertical-gradient': verticalGradient,
    }),
    [
      base,
      color,
      height,
      hoverColor,
      idProperty,
      layerId,
      opacity,
      selectedId,
      selectedIds,
      selectionColor,
      verticalGradient,
    ],
  )
  const polygonFilter = useMemo<ExpressionSpecification>(
    () => (filter ? ['all', polygons, filter as ExpressionSpecification] : polygons),
    [filter],
  )
  const visibility = visible ? 'visible' : 'none'

  useEffect(() => {
    if (!isLoaded || !map) return
    return mountExtrusion(
      map,
      {
        id: layerId,
        type: 'fill-extrusion',
        source: sourceId,
        filter: polygonFilter,
        layout: { visibility },
        paint: paint as ExtrusionLayer['paint'],
      },
      idProperty,
    )
    // Paint, visibility and filter changes are applied in place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, isLoaded, layerId, sourceId, idProperty])

  useEffect(() => {
    if (isLoaded && map) updateGeoJsonSource(map, sourceId, data)
  }, [map, isLoaded, sourceId, idProperty, data])

  useEffect(() => {
    if (isLoaded && map) return registerMapLayerOrder(map, [layerId], layerOrder)
  }, [map, isLoaded, layerId, sourceId, idProperty, layerOrder])

  useEffect(() => {
    if (!isLoaded || !map?.getLayer(layerId)) return
    for (const [name, value] of Object.entries(paint))
      map.setPaintProperty(layerId, name as Parameters<MapLibreMap['setPaintProperty']>[1], value as never)
  }, [map, isLoaded, layerId, paint])

  useEffect(() => {
    if (isLoaded && map?.getLayer(layerId)) map.setFilter(layerId, polygonFilter)
  }, [map, isLoaded, layerId, polygonFilter])

  useEffect(() => {
    if (isLoaded && map?.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', visibility)
  }, [map, isLoaded, layerId, visibility])

  useFeaturePointer(
    isLoaded && visible && interactive ? map : null,
    layerId,
    { data, filter, idProperty, onFeatureClick, hoverHtml, clickHtml, hoverEnabled },
    hoverColor ? sourceId : undefined,
  )
  return null
}
