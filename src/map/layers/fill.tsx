import { useEffect, useId, useRef } from 'react'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { retainGeoJsonSource, updateGeoJsonSource, releaseGeoJsonSource } from '../map-shared-source.js'
import { syncFeatureState, type MapFeatureStateById } from '../map-feature-state.js'
import { SELECTION_COLOR, SELECTION_WIDTH, BORDER_COLOR } from '../map-styles.js'
import { useFeaturePointer } from './feature-pointer.js'
import {
  EMPTY_SELECTED_IDS,
  type MapStyleExpression,
  type MapStyleValue,
  type MapFeatureId,
  type MapFeatureClickHandler,
  type MapFeatureHtml,
} from './types.js'

export type MapFillLayerProps = {
  /** Disable pointer, hover and click handling for background or drawing layers. */
  interactive?: boolean
  /**
   * GeoJSON FeatureCollection data or a URL MapLibre can fetch. A new object
   * re-sends and re-tiles every shape, so keep it the same object (or pass a
   * URL, which the map's worker fetches itself) while only values change, and
   * give those values through `featureState`.
   */
  data: GeoJSON.FeatureCollection | string
  /** Opt-in sharing for layers with identical data and feature identity. */
  sourceKey?: string
  /** Fill color — static string or MapLibre expression (e.g. ['get', 'color']) */
  layerOrder?: number
  fillColor: MapStyleValue<string>
  /** Fill opacity (default: 0.72) — number or MapLibre expression */
  fillOpacity?: MapStyleValue<number>
  /** Border line color — static string or MapLibre expression (default: '#0f172a') */
  lineColor?: MapStyleValue<string>
  /** Border line width (default: 0.7) — number or MapLibre expression */
  lineWidth?: MapStyleValue<number>
  /** Border line opacity (default: 0.45) */
  lineOpacity?: number
  /** Feature property used for identification and selection (default: 'id') */
  idProperty?: string
  /** Currently selected feature ID — drives the selection highlight */
  selectedId?: string | number | null
  /** Multiple selected feature IDs — combined with selectedId for the selection highlight */
  selectedIds?: readonly MapFeatureId[]
  /** Selection highlight color (default: SELECTION_COLOR) */
  selectionColor?: string
  /** Selection highlight line width (default: SELECTION_WIDTH) */
  selectionWidth?: number
  /** Selection visual style — 'line' for border highlight, 'fill' for higher-opacity fill (default: 'line') */
  selectionStyle?: 'line' | 'fill'
  /** Fill opacity when selectionStyle='fill' (default: 0.5) */
  selectionFillOpacity?: number
  /** Whether the layer is visible (default: true) */
  visible?: boolean
  /**
   * Crossfade duration in ms for visibility changes. When set, hiding fades
   * fill/line opacity to 0 and only then flips layout visibility, and showing
   * fades back in — instead of the instant on/off pop.
   */
  fadeMs?: number
  /** Callback when a feature is clicked — receives its ID, modifier keys with the clicked `lngLat`, and properties */
  onFeatureClick?: MapFeatureClickHandler
  /** Optional HTML tooltip for hoverable feature properties. Return null to hide. */
  hoverHtml?: (properties: Record<string, unknown>) => string | null
  /** Popup HTML opened at the clicked position. Escape any data you interpolate. */
  clickHtml?: MapFeatureHtml
  /**
   * Fill opacity applied to the feature under the pointer. Off by default;
   * setting it enables MapLibre feature-state hover highlighting, which needs
   * `idProperty` to identify features uniquely.
   */
  hoverFillOpacity?: number
  /** Optional MapLibre filter applied to the base fill and border layers. */
  filter?: MapStyleExpression | null
  /**
   * Per-feature values keyed by `idProperty`, applied as MapLibre feature
   * state: read them in paint expressions with ['feature-state', key]. Changing
   * them recolours the existing shapes; only features whose values changed are
   * touched. Decide at mount whether a layer uses it (it keys the source by
   * `idProperty`). Feature state cannot drive filters or layout properties.
   * Layers sharing a `sourceKey` share one state.
   */
  featureState?: MapFeatureStateById
}

export function MapFillLayer({
  interactive = true,
  layerOrder,
  data,
  sourceKey,
  fillColor,
  fillOpacity = 0.72,
  lineColor = BORDER_COLOR,
  lineWidth = 0.7,
  lineOpacity = 0.45,
  idProperty = 'id',
  selectedId = null,
  selectedIds = EMPTY_SELECTED_IDS,
  selectionColor = SELECTION_COLOR,
  selectionWidth = SELECTION_WIDTH,
  selectionStyle = 'line',
  selectionFillOpacity = 0.5,
  visible = true,
  fadeMs,
  onFeatureClick,
  hoverHtml,
  clickHtml,
  hoverFillOpacity,
  filter,
  featureState,
}: MapFillLayerProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const sourceId = sourceKey ? `fill-shared-${sourceKey}` : `fill-src-${uid}`
  const fillLayerId = `fill-layer-${uid}`
  const lineLayerId = `fill-line-${uid}`
  const selectedLayerId = `fill-sel-${uid}`

  const appliedStateRef = useRef<MapFeatureStateById | undefined>(undefined)

  const hoverEnabled = hoverFillOpacity !== undefined
  const promoteId = hoverEnabled || featureState !== undefined ? idProperty : undefined
  // Wrapping the caller's opacity in a feature-state case leaves their
  // expression intact for every feature that is not hovered.
  const resolvedFillOpacity: MapStyleValue<number> =
    interactive && hoverEnabled
      ? ['case', ['boolean', ['feature-state', 'hover'], false], hoverFillOpacity, fillOpacity]
      : fillOpacity
  const fadeEnabled = typeof fadeMs === 'number' && fadeMs > 0
  // With fade enabled, a hidden layer's target opacity is 0; layout visibility
  // only flips after the opacity transition has finished.
  const effectiveFillOpacity: MapStyleValue<number> = fadeEnabled && !visible ? 0 : resolvedFillOpacity
  const effectiveLineOpacity = fadeEnabled && !visible ? 0 : lineOpacity

  // Mount: create source + layers
  useEffect(() => {
    if (!isLoaded || !map) return

    retainGeoJsonSource(map, sourceId, promoteId)
    appliedStateRef.current = undefined

    map.addLayer({
      id: fillLayerId,
      type: 'fill',
      source: sourceId,
      ...(filter && { filter: filter as never }),
      paint: {
        'fill-color': fillColor as never,
        'fill-opacity': effectiveFillOpacity as never,
        ...(fadeEnabled && { 'fill-opacity-transition': { duration: fadeMs } }),
      },
    })

    map.addLayer({
      id: lineLayerId,
      type: 'line',
      source: sourceId,
      ...(filter && { filter: filter as never }),
      paint: {
        'line-color': lineColor as never,
        'line-width': lineWidth as never,
        'line-opacity': effectiveLineOpacity as never,
        ...(fadeEnabled && { 'line-opacity-transition': { duration: fadeMs } }),
      },
    })

    if (selectionStyle === 'line') {
      map.addLayer({
        id: selectedLayerId,
        type: 'line',
        source: sourceId,
        filter: ['==', ['get', idProperty], ''] as never,
        paint: {
          'line-color': selectionColor,
          'line-width': selectionWidth,
          'line-opacity': 1,
        },
      })
    } else {
      map.addLayer({
        id: selectedLayerId,
        type: 'fill',
        source: sourceId,
        filter: ['==', ['get', idProperty], -1] as never,
        paint: {
          'fill-color': fillColor as never,
          'fill-opacity': selectionFillOpacity,
        },
      })
    }

    return () => {
      try {
        if (!map.getStyle()) return
        if (map.getLayer(selectedLayerId)) map.removeLayer(selectedLayerId)
        if (map.getLayer(lineLayerId)) map.removeLayer(lineLayerId)
        if (map.getLayer(fillLayerId)) map.removeLayer(fillLayerId)
        releaseGeoJsonSource(map, sourceId)
      } catch {
        // Map already destroyed during unmount
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, map, sourceId, promoteId])

  useEffect(() => {
    if (isLoaded && map) return registerMapLayerOrder(map, [fillLayerId, lineLayerId, selectedLayerId], layerOrder)
  }, [isLoaded, map, sourceId, promoteId, fillLayerId, lineLayerId, selectedLayerId, layerOrder])

  useFeaturePointer(
    isLoaded && visible && interactive ? map : null,
    fillLayerId,
    { data, filter, idProperty, onFeatureClick, hoverHtml, clickHtml, fill: true },
    hoverEnabled ? sourceId : undefined,
  )

  // Update source data
  useEffect(() => {
    if (!isLoaded || !map) return
    updateGeoJsonSource(map, sourceId, data)
  }, [data, isLoaded, map, sourceId, promoteId])

  // Update per-feature values without re-sending the shapes. Runs after the
  // mount effect, which clears the record when the source is rebuilt.
  useEffect(() => {
    if (!isLoaded || !map || !featureState || !map.getSource(sourceId)) return
    syncFeatureState(map, sourceId, appliedStateRef.current, featureState)
    appliedStateRef.current = featureState
  }, [featureState, isLoaded, map, sourceId, promoteId])

  // Update the optional base-layer filter without rebuilding the source.
  useEffect(() => {
    if (!isLoaded || !map) return
    if (map.getLayer(fillLayerId)) map.setFilter(fillLayerId, filter as never)
    if (map.getLayer(lineLayerId)) map.setFilter(lineLayerId, filter as never)
  }, [filter, fillLayerId, isLoaded, lineLayerId, map])

  // Update visibility
  useEffect(() => {
    if (!isLoaded || !map) return
    const setVis = (ids: string[], vis: 'visible' | 'none') => {
      for (const id of ids) {
        if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis)
      }
    }
    if (visible || !fadeEnabled) {
      setVis([fillLayerId, lineLayerId, selectedLayerId], visible ? 'visible' : 'none')
      return
    }
    // Fading out: the selection highlight hides at once, but the base layers
    // stay rendered until the opacity transition has finished.
    setVis([selectedLayerId], 'none')
    const timer = setTimeout(() => setVis([fillLayerId, lineLayerId], 'none'), fadeMs)
    return () => clearTimeout(timer)
  }, [visible, fadeEnabled, fadeMs, isLoaded, map, fillLayerId, lineLayerId, selectedLayerId, sourceId, promoteId])

  // Update paint when caller changes choropleth styling without remounting the layer.
  useEffect(() => {
    if (!isLoaded || !map) return
    if (map.getLayer(fillLayerId)) {
      map.setPaintProperty(fillLayerId, 'fill-color', fillColor as never)
      map.setPaintProperty(fillLayerId, 'fill-opacity', effectiveFillOpacity as never)
    }
    if (map.getLayer(lineLayerId)) {
      map.setPaintProperty(lineLayerId, 'line-color', lineColor as never)
      map.setPaintProperty(lineLayerId, 'line-width', lineWidth as never)
      map.setPaintProperty(lineLayerId, 'line-opacity', effectiveLineOpacity as never)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- effectiveFillOpacity/effectiveLineOpacity are derived from interactive + fillOpacity + hoverFillOpacity + lineOpacity + visible + fadeMs
  }, [
    interactive,
    fillColor,
    fillOpacity,
    hoverFillOpacity,
    fillLayerId,
    isLoaded,
    lineColor,
    lineLayerId,
    lineOpacity,
    lineWidth,
    map,
    visible,
    fadeEnabled,
  ])

  // Update selection filter
  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(selectedLayerId)) return
    const selectedValues = Array.from(new Set([selectedId, ...selectedIds].filter((id) => id != null)))
    map.setFilter(
      selectedLayerId,
      selectedValues.length > 0
        ? (['in', ['get', idProperty], ['literal', selectedValues]] as never)
        : (['==', ['get', idProperty], ''] as never),
    )
  }, [isLoaded, map, selectedLayerId, selectedId, selectedIds, idProperty, sourceId, promoteId])

  return null
}
