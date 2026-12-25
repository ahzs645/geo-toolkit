import { syncLayerZoomRange, type MapLayerZoomRange } from './zoom.js'
import { useEffect, useId, useRef } from 'react'
import { useMap, dispatchMobileMapFeatureClick } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { retainGeoJsonSource, updateGeoJsonSource, releaseGeoJsonSource } from '../map-shared-source.js'
import { syncFeatureState, type MapFeatureStateById } from '../map-feature-state.js'
import { retainMapImage, type MapStyleImage } from '../map-images.js'
import { attachPointerDismiss } from '../map-pointer.js'
import { SELECTION_WIDTH, BORDER_COLOR } from '../map-styles.js'
import { useSelectionColor } from '../selection-color.js'
import { isClickOutranked, isTopHoverLayer, registerHoverLayer } from './hover-arbiter.js'
import { createClickPopup, featureClickEvent } from './feature-click.js'
import {
  EMPTY_SELECTED_IDS,
  type MapStyleExpression,
  type MapStyleValue,
  type MapFeatureId,
  type MapFeatureClickHandler,
  type MapFeatureHtml,
} from './types.js'
import type * as MapLibreGL from 'maplibre-gl'
import * as MapLibreGLRuntime from 'maplibre-gl'

export type MapFillLayerProps = MapLayerZoomRange & {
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
  /**
   * Where this layer overlaps others that answer the pointer, the higher priority shows its hover card and takes the
   * click; a layer outranked under the pointer shows no card and its click does not fire. Default 0, and layers of
   * equal priority behave as before (the topmost card shows, every layer gets the click). Give a large area that holds
   * smaller things, such as a study area, a lower one, so what sits inside it answers first.
   */
  pickPriority?: number
  fillColor: MapStyleValue<string>
  /** Fill opacity (default: 0.72) — number or MapLibre expression */
  fillOpacity?: MapStyleValue<number>
  /**
   * An image repeated across every shape in place of `fillColor` (MapLibre's `fill-pattern`), such as a hatch tile
   * from `@pgmaps/geo-toolkit/patterns`. The layer adds it to the style, keeps it through style reloads and removes
   * it when no layer uses it. Its `id` must change when its pixels do. `fillOpacity` still applies; the selection
   * fill keeps `fillColor`. An SDF image (`sdf: true`) is drawn in `fillColor`.
   */
  fillPattern?: MapStyleImage | null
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
  /** Selection highlight colour (default: SELECTION_COLOR, in the host theme's tint when it sets one) */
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
  /**
   * Called when the feature under the pointer changes: its `idProperty` value and properties, or
   * null when the pointer leaves the layer. Fires once per change, not on every move, so a page can
   * recolour the map relative to what is hovered.
   */
  onFeatureHover?: (id: string | null, properties: Record<string, unknown> | null) => void
  /** Popup HTML opened at the clicked position, inside a framed card with a close button. Escape any data you interpolate. */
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
  /**
   * Whether the layer takes pointer input (default: true). `false` registers no
   * click or hover listeners: on a 3D-terrain map every hover query is a
   * synchronous GPU readback, so a drawn-only layer should opt out. Fixed at mount.
   */
  interactive?: boolean
}

export function MapFillLayer({
  layerOrder,
  pickPriority = 0,
  data,
  sourceKey,
  fillColor,
  fillOpacity = 0.72,
  fillPattern = null,
  lineColor = BORDER_COLOR,
  lineWidth = 0.7,
  lineOpacity = 0.45,
  idProperty = 'id',
  selectedId = null,
  selectedIds = EMPTY_SELECTED_IDS,
  selectionColor: selectionColorProp,
  selectionWidth = SELECTION_WIDTH,
  selectionStyle = 'line',
  selectionFillOpacity = 0.5,
  minZoom,
  maxZoom,
  visible = true,
  fadeMs,
  onFeatureClick,
  hoverHtml,
  onFeatureHover,
  clickHtml,
  hoverFillOpacity,
  filter,
  featureState,
  interactive = true,
}: MapFillLayerProps) {
  const { map, isLoaded } = useMap()
  const selectionColor = useSelectionColor(selectionColorProp)
  const uid = useId().replace(/:/g, '')
  const sourceId = sourceKey ? `fill-shared-${sourceKey}` : `fill-src-${uid}`
  const fillLayerId = `fill-layer-${uid}`
  const lineLayerId = `fill-line-${uid}`
  const selectedLayerId = `fill-sel-${uid}`

  const onClickRef = useRef(onFeatureClick)
  onClickRef.current = onFeatureClick
  const hoverHtmlRef = useRef(hoverHtml)
  hoverHtmlRef.current = hoverHtml
  const onHoverRef = useRef(onFeatureHover)
  onHoverRef.current = onFeatureHover
  const reportedHoverRef = useRef<string | null>(null)
  const pickPriorityRef = useRef(pickPriority)
  pickPriorityRef.current = pickPriority
  const clickHtmlRef = useRef(clickHtml)
  clickHtmlRef.current = clickHtml
  const idPropRef = useRef(idProperty)
  idPropRef.current = idProperty
  const filterRef = useRef(filter)
  filterRef.current = filter
  const fillPatternRef = useRef(fillPattern)
  fillPatternRef.current = fillPattern
  const tooltipRef = useRef<MapLibreGLRuntime.Popup | null>(null)
  const boxZoomWasEnabledRef = useRef(false)
  const doubleClickZoomWasEnabledRef = useRef(false)
  const hoveredIdRef = useRef<string | number | null>(null)
  const usesFeatureStateRef = useRef(featureState !== undefined)
  const appliedStateRef = useRef<MapFeatureStateById | undefined>(undefined)

  const hoverEnabled = hoverFillOpacity !== undefined
  // Wrapping the caller's opacity in a feature-state case leaves their
  // expression intact for every feature that is not hovered.
  const resolvedFillOpacity: MapStyleValue<number> = hoverEnabled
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

    retainGeoJsonSource(map, sourceId, hoverEnabled || usesFeatureStateRef.current ? idPropRef.current : undefined)
    appliedStateRef.current = undefined

    map.addLayer({
      id: fillLayerId,
      type: 'fill',
      source: sourceId,
      ...(filterRef.current && { filter: filterRef.current as never }),
      paint: {
        'fill-color': fillColor as never,
        'fill-opacity': effectiveFillOpacity as never,
        ...(fillPatternRef.current && { 'fill-pattern': fillPatternRef.current.id }),
        ...(fadeEnabled && { 'fill-opacity-transition': { duration: fadeMs } }),
      },
    })

    map.addLayer({
      id: lineLayerId,
      type: 'line',
      source: sourceId,
      ...(filterRef.current && { filter: filterRef.current as never }),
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
        filter: ['==', ['get', idPropRef.current], ''] as never,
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
        filter: ['==', ['get', idPropRef.current], -1] as never,
        paint: {
          'fill-color': fillColor as never,
          'fill-opacity': selectionFillOpacity,
        },
      })
    }

    const clickPopup = createClickPopup(
      map,
      () => clickHtmlRef.current,
      () => idPropRef.current,
    )
    const handleClick = (event: unknown) => {
      const e = event as Parameters<typeof featureClickEvent>[0] & {
        preventDefault?: () => void
        point?: MapLibreGL.PointLike
      }
      if (isClickOutranked(map, e.point, fillLayerId)) return
      const properties = e.features?.[0]?.properties
      // A click that does something takes the hover card down: a card the page opens from `onFeatureClick` would
      // otherwise sit over it until the pointer moves.
      if (clickHtmlRef.current || onClickRef.current) tooltipRef.current?.remove()
      if (clickHtmlRef.current) clickPopup.open(e)
      const id = properties?.[idPropRef.current]
      if (id != null) {
        e.preventDefault?.()
        e.originalEvent?.preventDefault()
        dispatchMobileMapFeatureClick(map)
        onClickRef.current?.(String(id), featureClickEvent(e), properties ?? {})
      }
    }

    const handleMouseEnter = () => {
      map.getCanvas().style.cursor = 'pointer'
      boxZoomWasEnabledRef.current = map.boxZoom.isEnabled()
      if (boxZoomWasEnabledRef.current) map.boxZoom.disable()
      doubleClickZoomWasEnabledRef.current = map.doubleClickZoom.isEnabled()
      if (doubleClickZoomWasEnabledRef.current) map.doubleClickZoom.disable()
    }

    const removeTooltip = () => {
      tooltipRef.current?.remove()
    }

    const clearHoverState = () => {
      if (hoveredIdRef.current === null) return
      map.setFeatureState({ source: sourceId, id: hoveredIdRef.current }, { hover: false })
      hoveredIdRef.current = null
    }

    const handleMouseMove = (event: unknown) => {
      const e = event as {
        features?: Array<{ id?: string | number; properties?: Record<string, unknown> }>
        lngLat?: MapLibreGL.LngLatLike
        point?: MapLibreGL.PointLike
      }

      const hoveredProperties = e.features?.[0]?.properties ?? null
      const hoveredKey = hoveredProperties?.[idPropRef.current]
      const reportedId = hoveredKey == null ? null : String(hoveredKey)
      if (reportedId !== reportedHoverRef.current) {
        reportedHoverRef.current = reportedId
        onHoverRef.current?.(reportedId, hoveredProperties)
      }

      if (hoverEnabled) {
        const nextId = e.features?.[0]?.id ?? null
        if (nextId !== hoveredIdRef.current) {
          clearHoverState()
          if (nextId !== null) {
            map.setFeatureState({ source: sourceId, id: nextId }, { hover: true })
            hoveredIdRef.current = nextId
          }
        }
      }

      const formatter = hoverHtmlRef.current
      if (!formatter) return
      // Where layers with cards overlap, only the topmost one under the pointer shows its card.
      if (!isTopHoverLayer(map, e.point, fillLayerId)) {
        removeTooltip()
        return
      }
      const properties = e.features?.[0]?.properties
      const html = properties && !clickPopup.shows(properties) ? formatter(properties) : null
      if (!html || !e.lngLat) {
        removeTooltip()
        return
      }
      if (!tooltipRef.current) {
        tooltipRef.current = new MapLibreGLRuntime.Popup({
          closeButton: false,
          closeOnClick: false,
          className: 'mapcn-tooltip pointer-events-none',
          offset: 12,
        })
      }
      tooltipRef.current.setLngLat(e.lngLat).setHTML(html).addTo(map)
    }

    const handleMouseLeave = () => {
      map.getCanvas().style.cursor = ''
      if (boxZoomWasEnabledRef.current) {
        map.boxZoom.enable()
        boxZoomWasEnabledRef.current = false
      }
      if (doubleClickZoomWasEnabledRef.current) {
        map.doubleClickZoom.enable()
        doubleClickZoomWasEnabledRef.current = false
      }
      clearHoverState()
      removeTooltip()
      if (reportedHoverRef.current !== null) {
        reportedHoverRef.current = null
        onHoverRef.current?.(null, null)
      }
    }

    if (interactive) {
      map.on('click', fillLayerId, handleClick as never)
      map.on('mouseenter', fillLayerId, handleMouseEnter)
      map.on('mousemove', fillLayerId, handleMouseMove as never)
      map.on('mouseleave', fillLayerId, handleMouseLeave)
    }
    const detachPointerDismiss = interactive ? attachPointerDismiss(map, removeTooltip) : () => {}
    const unregisterHover = interactive
      ? registerHoverLayer(map, fillLayerId, () => !!hoverHtmlRef.current, {
          clickable: () => !!onClickRef.current || !!clickHtmlRef.current,
          priority: () => pickPriorityRef.current,
          hoverHtml: () => hoverHtmlRef.current,
          clickHtml: () => clickHtmlRef.current,
        })
      : () => {}

    const releaseOrder = registerMapLayerOrder(map, [fillLayerId, lineLayerId, selectedLayerId], layerOrder)

    return () => {
      releaseOrder()
      try {
        if (interactive) {
          map.off('click', fillLayerId, handleClick as never)
          map.off('mouseenter', fillLayerId, handleMouseEnter)
          map.off('mousemove', fillLayerId, handleMouseMove as never)
          map.off('mouseleave', fillLayerId, handleMouseLeave)
        }
        detachPointerDismiss()
        unregisterHover()
        if (boxZoomWasEnabledRef.current) {
          map.boxZoom.enable()
          boxZoomWasEnabledRef.current = false
        }
        if (doubleClickZoomWasEnabledRef.current) {
          map.doubleClickZoom.enable()
          doubleClickZoomWasEnabledRef.current = false
        }
        removeTooltip()
        clickPopup.dispose()
        tooltipRef.current = null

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
  }, [isLoaded, map, sourceId, layerOrder])

  useEffect(() => {
    if (isLoaded && map) syncLayerZoomRange(map, [fillLayerId, lineLayerId, selectedLayerId], { minZoom, maxZoom })
  }, [isLoaded, map, sourceId, layerOrder, fillLayerId, lineLayerId, selectedLayerId, minZoom, maxZoom])

  // Update source data
  useEffect(() => {
    if (!isLoaded || !map) return
    updateGeoJsonSource(map, sourceId, data)
    // A layerOrder change rebuilds the source, which then needs the data again.
  }, [data, isLoaded, map, sourceId, layerOrder])

  // Update per-feature values without re-sending the shapes. Runs after the
  // mount effect, which clears the record when the source is rebuilt.
  useEffect(() => {
    if (!isLoaded || !map || !featureState || !map.getSource(sourceId)) return
    syncFeatureState(map, sourceId, appliedStateRef.current, featureState)
    appliedStateRef.current = featureState
  }, [featureState, isLoaded, map, sourceId, layerOrder])

  // Keep the pattern image in the style while the layer paints with it. Declared after the mount
  // effect, so on unmount the layer is gone before its image is released.
  const fillPatternId = fillPattern?.id ?? null
  useEffect(() => {
    if (!isLoaded || !map) return
    const image = fillPatternRef.current
    const release = image ? retainMapImage(map, image) : null
    if (map.getLayer(fillLayerId))
      map.setPaintProperty(fillLayerId, 'fill-pattern', (fillPatternId ?? undefined) as never)
    return () => {
      try {
        if (map.getStyle() && map.getLayer(fillLayerId))
          map.setPaintProperty(fillLayerId, 'fill-pattern', undefined as never)
      } catch {
        // Map already destroyed during unmount
      }
      release?.()
    }
  }, [fillPatternId, fillLayerId, isLoaded, map, layerOrder])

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
  }, [visible, fadeEnabled, fadeMs, isLoaded, map, fillLayerId, lineLayerId, selectedLayerId])

  // The outline highlight follows the host theme, which can change while the layer is mounted.
  useEffect(() => {
    if (!isLoaded || !map || selectionStyle !== 'line' || !map.getLayer(selectedLayerId)) return
    map.setPaintProperty(selectedLayerId, 'line-color', selectionColor)
  }, [isLoaded, map, selectedLayerId, selectionColor, selectionStyle])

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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- effectiveFillOpacity/effectiveLineOpacity are derived from fillOpacity + hoverFillOpacity + lineOpacity + visible + fadeMs
  }, [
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
  }, [isLoaded, map, selectedLayerId, selectedId, selectedIds, idProperty])

  return null
}
