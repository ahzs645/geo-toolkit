import { syncLayerZoomRange, type MapLayerZoomRange } from './zoom.js'
import { useEffect, useId, useRef } from 'react'
import { useMap, dispatchMobileMapFeatureClick } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { retainGeoJsonSource, updateGeoJsonSource, releaseGeoJsonSource } from '../map-shared-source.js'
import { attachPointerDismiss } from '../map-pointer.js'
import { useSelectionColor } from '../selection-color.js'
import { ensurePmtilesProtocol } from './pmtiles-runtime.js'
import { isClickOutranked, isTopHoverLayer, registerHoverLayer } from './hover-arbiter.js'
import { createClickPopup, featureClickEvent } from './feature-click.js'
import {
  type MapStyleExpression,
  type MapStyleValue,
  type MapFeatureClickHandler,
  type MapFeatureHtml,
} from './types.js'
import type * as MapLibreGL from 'maplibre-gl'
import * as MapLibreGLRuntime from 'maplibre-gl'

export type MapCircleLayerProps = MapLayerZoomRange & {
  data: GeoJSON.FeatureCollection | string | { pmtilesUrl: string; sourceLayer: string }
  /** Opt-in sharing for GeoJSON layers with identical data and feature identity. */
  sourceKey?: string
  layerOrder?: number
  /**
   * Where this layer overlaps others that answer the pointer, the higher priority shows its hover card and takes the
   * click; a layer outranked under the pointer shows no card and its click does not fire. Default 0, and layers of
   * equal priority behave as before (the topmost card shows, every layer gets the click). Give a large area that holds
   * smaller things, such as a study area, a lower one, so what sits inside it answers first.
   */
  pickPriority?: number
  color: MapStyleValue<string>
  radius?: MapStyleValue<number>
  opacity?: MapStyleValue<number>
  strokeColor?: MapStyleValue<string>
  strokeWidth?: MapStyleValue<number>
  /** Default 1: `opacity` is the fill's alone. */
  strokeOpacity?: MapStyleValue<number>
  idProperty?: string
  selectedId?: string | number | null
  selectionColor?: string
  visible?: boolean
  /** Receives the feature id, modifier keys with the clicked `lngLat`, and its properties. */
  onFeatureClick?: MapFeatureClickHandler
  hoverHtml?: (properties: Record<string, unknown>) => string | null
  /** Popup HTML opened at the clicked position, inside a framed card with a close button. Escape any data you interpolate. */
  clickHtml?: MapFeatureHtml
  /** Disable and dismiss hover cards while an external interaction is active. */
  hoverEnabled?: boolean
  filter?: MapStyleExpression | null
}

export function MapCircleLayer({
  layerOrder,
  pickPriority = 0,
  data,
  sourceKey,
  color,
  radius = 5.5,
  opacity = 0.92,
  strokeColor = '#ffffff',
  strokeWidth = 1.25,
  strokeOpacity = 1,
  idProperty = 'id',
  selectedId = null,
  selectionColor: selectionColorProp,
  minZoom,
  maxZoom,
  visible = true,
  onFeatureClick,
  hoverHtml,
  clickHtml,
  hoverEnabled = true,
  filter,
}: MapCircleLayerProps) {
  const { map, isLoaded } = useMap()
  const selectionColor = useSelectionColor(selectionColorProp)
  const uid = useId().replace(/:/g, '')
  const archive = typeof data === 'object' && 'pmtilesUrl' in data ? data : undefined
  const url = archive?.pmtilesUrl
  const sourceLayer = archive?.sourceLayer
  const sourceId = url ? `circle-vector-${uid}` : sourceKey ? `circle-shared-${sourceKey}` : `circle-src-${uid}`
  const layerId = `circle-layer-${uid}`
  const selectedLayerId = `circle-sel-${uid}`
  const onClickRef = useRef(onFeatureClick)
  const hoverHtmlRef = useRef(hoverHtml)
  const clickHtmlRef = useRef(clickHtml)
  const idPropRef = useRef(idProperty)
  const filterRef = useRef(filter)
  const tooltipRef = useRef<MapLibreGLRuntime.Popup | null>(null)
  const hoverEnabledRef = useRef(hoverEnabled)
  const pickPriorityRef = useRef(pickPriority)
  pickPriorityRef.current = pickPriority

  useEffect(() => {
    hoverEnabledRef.current = hoverEnabled
    if (!hoverEnabled) tooltipRef.current?.remove()
  }, [hoverEnabled])

  onClickRef.current = onFeatureClick
  hoverHtmlRef.current = hoverHtml
  clickHtmlRef.current = clickHtml
  idPropRef.current = idProperty
  filterRef.current = filter

  useEffect(() => {
    if (!isLoaded || !map) return
    if (url) {
      ensurePmtilesProtocol()
      map.addSource(sourceId, { type: 'vector', url: 'pmtiles://' + url })
    } else retainGeoJsonSource(map, sourceId)
    const vector = sourceLayer ? { 'source-layer': sourceLayer } : {}
    map.addLayer({
      id: layerId,
      type: 'circle',
      source: sourceId,
      ...vector,
      ...(filterRef.current && { filter: filterRef.current as never }),
      paint: {
        'circle-color': color as never,
        'circle-radius': radius as never,
        'circle-opacity': opacity as never,
        'circle-stroke-color': strokeColor as never,
        'circle-stroke-width': strokeWidth as never,
        'circle-stroke-opacity': strokeOpacity as never,
      },
    })
    map.addLayer({
      id: selectedLayerId,
      type: 'circle',
      source: sourceId,
      ...vector,
      filter: ['==', ['get', idPropRef.current], ''] as never,
      paint: {
        'circle-color': 'rgba(0,0,0,0)',
        'circle-radius': typeof radius === 'number' ? radius + 4 : 10,
        'circle-stroke-color': selectionColor,
        'circle-stroke-width': 3,
      },
    })

    const removeTooltip = () => tooltipRef.current?.remove()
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
      if (isClickOutranked(map, e.point, layerId)) return
      const properties = e.features?.[0]?.properties
      // A click that does something takes the hover card down: a card the page opens from `onFeatureClick` would
      // otherwise sit over it until the pointer moves.
      if (clickHtmlRef.current || onClickRef.current) removeTooltip()
      if (clickHtmlRef.current) clickPopup.open(e)
      const id = properties?.[idPropRef.current]
      if (id == null) return
      e.preventDefault?.()
      e.originalEvent?.preventDefault()
      dispatchMobileMapFeatureClick(map)
      onClickRef.current?.(String(id), featureClickEvent(e), properties ?? {})
    }
    const handleMouseEnter = () => {
      if (!hoverEnabledRef.current || map.isMoving()) return
      map.getCanvas().style.cursor = 'pointer'
    }
    const handleMouseMove = (event: unknown) => {
      const e = event as {
        features?: Array<{ properties?: Record<string, unknown> }>
        lngLat?: MapLibreGL.LngLatLike
        point?: MapLibreGL.PointLike
        originalEvent?: MouseEvent
      }
      if (!hoverEnabledRef.current || e.originalEvent?.buttons || map.isMoving()) {
        removeTooltip()
        return
      }
      // Where layers with cards overlap, only the topmost one under the pointer shows its card.
      if (!isTopHoverLayer(map, e.point, layerId)) {
        removeTooltip()
        return
      }
      const properties = e.features?.[0]?.properties
      const html = properties && !clickPopup.shows(properties) ? hoverHtmlRef.current?.(properties) : null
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
      removeTooltip()
    }

    map.on('click', layerId, handleClick as never)
    map.on('mouseenter', layerId, handleMouseEnter)
    map.on('mousemove', layerId, handleMouseMove as never)
    map.on('mouseleave', layerId, handleMouseLeave)
    map.on('movestart', removeTooltip)
    const detachPointerDismiss = attachPointerDismiss(map, removeTooltip)
    const unregisterHover = registerHoverLayer(map, layerId, () => !!hoverHtmlRef.current, {
      clickable: () => !!onClickRef.current || !!clickHtmlRef.current,
      priority: () => pickPriorityRef.current,
      hoverHtml: () => hoverHtmlRef.current,
      clickHtml: () => clickHtmlRef.current,
    })

    const releaseOrder = registerMapLayerOrder(map, [layerId, selectedLayerId], layerOrder)

    return () => {
      releaseOrder()
      try {
        map.off('click', layerId, handleClick as never)
        map.off('mouseenter', layerId, handleMouseEnter)
        map.off('mousemove', layerId, handleMouseMove as never)
        map.off('mouseleave', layerId, handleMouseLeave)
        map.off('movestart', removeTooltip)
        detachPointerDismiss()
        unregisterHover()
        removeTooltip()
        clickPopup.dispose()
        tooltipRef.current = null
        if (!map.getStyle()) return
        if (map.getLayer(selectedLayerId)) map.removeLayer(selectedLayerId)
        if (map.getLayer(layerId)) map.removeLayer(layerId)
        if (url) {
          if (map.getSource(sourceId)) map.removeSource(sourceId)
        } else releaseGeoJsonSource(map, sourceId)
      } catch {
        // Map already destroyed during unmount.
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, map, sourceId, layerOrder, url, sourceLayer])

  useEffect(() => {
    if (isLoaded && map) syncLayerZoomRange(map, [layerId, selectedLayerId], { minZoom, maxZoom })
  }, [isLoaded, map, sourceId, layerOrder, url, sourceLayer, layerId, selectedLayerId, minZoom, maxZoom])

  useEffect(() => {
    if (!isLoaded || !map || (typeof data === 'object' && 'pmtilesUrl' in data)) return
    updateGeoJsonSource(map, sourceId, data)
    // A layerOrder change rebuilds the source, which then needs the data again.
  }, [data, isLoaded, map, sourceId, layerOrder])

  useEffect(() => {
    if (!isLoaded || !map) return
    if (map.getLayer(layerId)) map.setFilter(layerId, filter as never)
  }, [filter, isLoaded, layerId, map])

  useEffect(() => {
    if (!isLoaded || !map) return
    const visibility = visible ? 'visible' : 'none'
    if (map.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', visibility)
    if (map.getLayer(selectedLayerId)) map.setLayoutProperty(selectedLayerId, 'visibility', visibility)
  }, [isLoaded, layerId, map, selectedLayerId, visible])

  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(layerId)) return
    map.setPaintProperty(layerId, 'circle-color', color as never)
    map.setPaintProperty(layerId, 'circle-radius', radius as never)
    map.setPaintProperty(layerId, 'circle-opacity', opacity as never)
    map.setPaintProperty(layerId, 'circle-stroke-color', strokeColor as never)
    map.setPaintProperty(layerId, 'circle-stroke-width', strokeWidth as never)
    map.setPaintProperty(layerId, 'circle-stroke-opacity', strokeOpacity as never)
  }, [color, isLoaded, layerId, map, opacity, radius, strokeColor, strokeOpacity, strokeWidth])

  // The highlight follows the host theme, which can change while the layer is mounted.
  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(selectedLayerId)) return
    map.setPaintProperty(selectedLayerId, 'circle-stroke-color', selectionColor)
  }, [isLoaded, map, selectedLayerId, selectionColor])

  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(selectedLayerId)) return
    map.setFilter(
      selectedLayerId,
      selectedId != null
        ? (['==', ['get', idProperty], selectedId] as never)
        : (['==', ['get', idProperty], ''] as never),
    )
  }, [idProperty, isLoaded, map, selectedId, selectedLayerId])

  return null
}
