import { useEffect, useId, useRef } from 'react'
import { useMap, dispatchMobileMapFeatureClick } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { SELECTION_WIDTH, BORDER_COLOR } from '../map-styles.js'
import { useSelectionColor } from '../selection-color.js'
import {
  EMPTY_SELECTED_IDS,
  type MapStyleExpression,
  type MapStyleValue,
  type MapFeatureId,
  type MapFeatureModifiers,
} from './types.js'
import {
  ensurePmtilesProtocol,
  registerPmtilesHoverLayer,
  isPmtilesClickOutranked,
  isTopPmtilesHoverLayer,
  showPmtilesTooltip,
  removePmtilesTooltip,
} from './pmtiles-runtime.js'
import type * as MapLibreGL from 'maplibre-gl'

export type MapPmtilesFillLayerProps = {
  url: string
  sourceLayer: string
  /** Line mode streams road/utility networks and attaches picking to their stroke. */
  geometry?: 'polygon' | 'line'
  layerOrder?: number
  /**
   * Where this layer overlaps others that answer the pointer, the higher priority shows its hover card and takes the
   * click; a layer outranked under the pointer shows no card and its click does not fire. Default 0, and layers of
   * equal priority behave as before (the topmost card shows, every layer gets the click). Give a large area that holds
   * smaller things, such as a study area, a lower one, so what sits inside it answers first.
   */
  pickPriority?: number
  fillColor: MapStyleValue<string>
  fillOpacity?: MapStyleValue<number>
  lineColor?: MapStyleValue<string>
  lineWidth?: MapStyleValue<number>
  lineOpacity?: MapStyleValue<number>
  idProperty?: string
  /** Read the vector tile feature ID instead of an attribute for selection. */
  idSource?: 'property' | 'feature'
  selectedId?: string | number | null
  selectedIds?: readonly MapFeatureId[]
  selectionColor?: string
  selectionWidth?: number
  visible?: boolean
  onFeatureClick?: (
    id: string,
    event: MapFeatureModifiers,
    properties: Record<string, unknown>,
    lngLat: { lng: number; lat: number } | null,
  ) => void
  hoverHtml?: (properties: Record<string, unknown>) => string | null
  /** Optional MapLibre filter applied to the vector fill and border layers. */
  filter?: MapStyleExpression | null
}

export function MapPmtilesFillLayer({
  layerOrder,
  pickPriority = 0,
  url,
  sourceLayer,
  geometry = 'polygon',
  fillColor,
  fillOpacity = 0.72,
  lineColor = BORDER_COLOR,
  lineWidth = 0.4,
  lineOpacity = 0.35,
  idProperty = 'id',
  idSource = 'property',
  selectedId = null,
  selectedIds = EMPTY_SELECTED_IDS,
  selectionColor: selectionColorProp,
  selectionWidth = SELECTION_WIDTH,
  visible = true,
  onFeatureClick,
  hoverHtml,
  filter,
}: MapPmtilesFillLayerProps) {
  const { map, isLoaded } = useMap()
  const selectionColor = useSelectionColor(selectionColorProp)
  const uid = useId().replace(/:/g, '')
  const sourceId = `pmtiles-src-${uid}`
  const fillLayerId = `pmtiles-fill-${uid}`
  const lineLayerId = `pmtiles-line-${uid}`
  const hitLayerId = geometry === 'line' ? lineLayerId : fillLayerId
  const selectedLayerId = `pmtiles-sel-${uid}`
  const onClickRef = useRef(onFeatureClick)
  const pickPriorityRef = useRef(pickPriority)
  const hoverHtmlRef = useRef(hoverHtml)
  const idPropRef = useRef(idProperty)
  const idSourceRef = useRef(idSource)
  const filterRef = useRef(filter)
  const boxZoomWasEnabledRef = useRef(false)
  const doubleClickZoomWasEnabledRef = useRef(false)

  useEffect(() => {
    onClickRef.current = onFeatureClick
  }, [onFeatureClick])

  useEffect(() => {
    pickPriorityRef.current = pickPriority
  }, [pickPriority])

  useEffect(() => {
    hoverHtmlRef.current = hoverHtml
  }, [hoverHtml])

  useEffect(() => {
    idPropRef.current = idProperty
  }, [idProperty])

  useEffect(() => {
    idSourceRef.current = idSource
  }, [idSource])

  useEffect(() => {
    filterRef.current = filter
  }, [filter])

  // Creation reads the latest style through a ref so recreating the source
  // (url change) keeps current paint without depending on per-render
  // expression identities; live updates flow through the effects below.
  const styleRef = useRef({
    fillColor,
    fillOpacity: geometry === 'line' ? 0 : fillOpacity,
    lineColor,
    lineWidth,
    lineOpacity,
    selectionColor,
    selectionWidth,
    visible,
  })
  useEffect(() => {
    styleRef.current = {
      fillColor,
      fillOpacity: geometry === 'line' ? 0 : fillOpacity,
      lineColor,
      lineWidth,
      lineOpacity,
      selectionColor,
      selectionWidth,
      visible,
    }
  })

  useEffect(() => {
    if (!isLoaded || !map || !url) return
    ensurePmtilesProtocol()
    const style = styleRef.current

    map.addSource(sourceId, {
      type: 'vector',
      url: `pmtiles://${url}`,
    })

    map.addLayer({
      id: fillLayerId,
      type: 'fill',
      source: sourceId,
      'source-layer': sourceLayer,
      ...(filterRef.current && { filter: filterRef.current as never }),
      paint: {
        'fill-color': style.fillColor as never,
        'fill-opacity': style.fillOpacity as never,
      },
      layout: {
        visibility: style.visible ? 'visible' : 'none',
      },
    })

    map.addLayer({
      id: lineLayerId,
      type: 'line',
      source: sourceId,
      'source-layer': sourceLayer,
      ...(filterRef.current && { filter: filterRef.current as never }),
      paint: {
        'line-color': style.lineColor as never,
        'line-width': style.lineWidth as never,
        'line-opacity': style.lineOpacity as never,
      },
      layout: {
        visibility: style.visible ? 'visible' : 'none',
      },
    })

    map.addLayer({
      id: selectedLayerId,
      type: 'line',
      source: sourceId,
      'source-layer': sourceLayer,
      filter: ['==', ['get', idPropRef.current], ''] as never,
      paint: {
        'line-color': style.selectionColor,
        'line-width': style.selectionWidth,
        'line-opacity': 1,
      },
      layout: {
        visibility: style.visible ? 'visible' : 'none',
      },
    })

    const unregisterHoverLayer = registerPmtilesHoverLayer(map, hitLayerId, {
      clickable: () => !!onClickRef.current,
      priority: () => pickPriorityRef.current,
      hoverHtml: () => hoverHtmlRef.current,
    })

    const removeTooltip = () => {
      removePmtilesTooltip(map, hitLayerId)
    }

    const handleClick = (event: unknown) => {
      const e = event as {
        features?: Array<{ id?: string | number; properties?: Record<string, unknown> }>
        lngLat?: { lng: number; lat: number }
        originalEvent?: Event & {
          shiftKey?: boolean
          altKey?: boolean
          ctrlKey?: boolean
          metaKey?: boolean
        }
        preventDefault?: () => void
        point?: MapLibreGL.PointLike
      }
      if (isPmtilesClickOutranked(map, e.point, hitLayerId)) return
      const feature = e.features?.[0]
      const properties = feature?.properties
      const id = idSourceRef.current === 'feature' ? feature?.id : properties?.[idPropRef.current]
      if (id != null && properties) {
        // The click acts on the feature, so its hover card comes down rather than sitting under whatever it opens.
        if (onClickRef.current) removeTooltip()
        e.preventDefault?.()
        e.originalEvent?.preventDefault()
        dispatchMobileMapFeatureClick(map)
        const originalEvent = e.originalEvent
        onClickRef.current?.(
          String(id),
          {
            shiftKey: originalEvent?.shiftKey === true,
            altKey: originalEvent?.altKey === true,
            ctrlKey: originalEvent?.ctrlKey === true,
            metaKey: originalEvent?.metaKey === true,
          },
          properties,
          e.lngLat ?? null,
        )
      }
    }

    const handleMouseEnter = () => {
      map.getCanvas().style.cursor = 'pointer'
      boxZoomWasEnabledRef.current = map.boxZoom.isEnabled()
      if (boxZoomWasEnabledRef.current) map.boxZoom.disable()
      doubleClickZoomWasEnabledRef.current = map.doubleClickZoom.isEnabled()
      if (doubleClickZoomWasEnabledRef.current) map.doubleClickZoom.disable()
    }

    const handleMouseMove = (event: unknown) => {
      const formatter = hoverHtmlRef.current
      if (!formatter) return
      const e = event as {
        features?: Array<{ properties?: Record<string, unknown> }>
        lngLat?: MapLibreGL.LngLatLike
        point?: MapLibreGL.PointLike
      }
      if (e.point && !isTopPmtilesHoverLayer(map, e.point, hitLayerId)) {
        removeTooltip()
        return
      }
      const properties = e.features?.[0]?.properties
      const html = properties ? formatter(properties) : null
      if (!html || !e.lngLat) {
        removeTooltip()
        return
      }
      showPmtilesTooltip(map, hitLayerId, e.lngLat, html)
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
      removeTooltip()
    }

    map.on('click', hitLayerId, handleClick as never)
    map.on('mouseenter', hitLayerId, handleMouseEnter)
    map.on('mousemove', hitLayerId, handleMouseMove as never)
    map.on('mouseleave', hitLayerId, handleMouseLeave)

    const releaseOrder = registerMapLayerOrder(map, [fillLayerId, lineLayerId, selectedLayerId], layerOrder)

    return () => {
      releaseOrder()
      try {
        map.off('click', hitLayerId, handleClick as never)
        map.off('mouseenter', hitLayerId, handleMouseEnter)
        map.off('mousemove', hitLayerId, handleMouseMove as never)
        map.off('mouseleave', hitLayerId, handleMouseLeave)
        if (boxZoomWasEnabledRef.current) {
          map.boxZoom.enable()
          boxZoomWasEnabledRef.current = false
        }
        if (doubleClickZoomWasEnabledRef.current) {
          map.doubleClickZoom.enable()
          doubleClickZoomWasEnabledRef.current = false
        }
        removeTooltip()
        unregisterHoverLayer()
        if (map.getLayer(selectedLayerId)) map.removeLayer(selectedLayerId)
        if (map.getLayer(lineLayerId)) map.removeLayer(lineLayerId)
        if (map.getLayer(fillLayerId)) map.removeLayer(fillLayerId)
        if (map.getSource(sourceId)) map.removeSource(sourceId)
      } catch {
        // Map already destroyed during unmount
      }
    }
  }, [fillLayerId, hitLayerId, isLoaded, layerOrder, lineLayerId, map, selectedLayerId, sourceId, sourceLayer, url])

  useEffect(() => {
    if (!isLoaded || !map) return
    const visibility = visible ? 'visible' : 'none'
    if (map.getLayer(fillLayerId)) map.setLayoutProperty(fillLayerId, 'visibility', visibility)
    if (map.getLayer(lineLayerId)) map.setLayoutProperty(lineLayerId, 'visibility', visibility)
    if (map.getLayer(selectedLayerId)) map.setLayoutProperty(selectedLayerId, 'visibility', visibility)
  }, [fillLayerId, isLoaded, lineLayerId, map, selectedLayerId, visible])

  useEffect(() => {
    if (!isLoaded || !map) return
    if (map.getLayer(fillLayerId)) {
      map.setPaintProperty(fillLayerId, 'fill-color', fillColor as never)
      map.setPaintProperty(fillLayerId, 'fill-opacity', (geometry === 'line' ? 0 : fillOpacity) as never)
    }
    if (map.getLayer(lineLayerId)) {
      map.setPaintProperty(lineLayerId, 'line-color', lineColor as never)
      map.setPaintProperty(lineLayerId, 'line-width', lineWidth as never)
      map.setPaintProperty(lineLayerId, 'line-opacity', lineOpacity as never)
    }
    if (map.getLayer(selectedLayerId)) {
      map.setPaintProperty(selectedLayerId, 'line-color', selectionColor)
      map.setPaintProperty(selectedLayerId, 'line-width', selectionWidth)
    }
  }, [
    fillColor,
    fillLayerId,
    fillOpacity,
    geometry,
    isLoaded,
    lineColor,
    lineLayerId,
    lineOpacity,
    lineWidth,
    map,
    selectedLayerId,
    selectionColor,
    selectionWidth,
  ])

  useEffect(() => {
    if (!isLoaded || !map) return
    const nextFilter = filter ? (filter as never) : null
    if (map.getLayer(fillLayerId)) map.setFilter(fillLayerId, nextFilter)
    if (map.getLayer(lineLayerId)) map.setFilter(lineLayerId, nextFilter)
  }, [fillLayerId, filter, isLoaded, lineLayerId, map])

  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(selectedLayerId)) return
    const selectedValues = Array.from(new Set([selectedId, ...selectedIds].filter((id) => id != null)))
    map.setFilter(
      selectedLayerId,
      selectedValues.length > 0
        ? (['in', idSource === 'feature' ? ['id'] : ['get', idProperty], ['literal', selectedValues]] as never)
        : (['==', idSource === 'feature' ? ['id'] : ['get', idProperty], ''] as never),
    )
  }, [idProperty, idSource, isLoaded, map, selectedId, selectedIds, selectedLayerId])

  return null
}
