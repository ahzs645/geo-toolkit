import { useEffect, useRef } from 'react'
import type { Map as MapLibreMap, MapLayerMouseEvent } from 'maplibre-gl'
import * as MapLibreGLRuntime from 'maplibre-gl'
import { dispatchMobileMapFeatureClick } from '../map-context.js'
import { attachPointerDismiss } from '../map-pointer.js'
import { createClickPopup, featureClickEvent } from './feature-click.js'
import { isClickOutranked, isTopHoverLayer, registerHoverLayer } from './hover-arbiter.js'
import { claimPointer, highlightFeature } from './feature-hover.js'
import type { MapFeatureClickHandler, MapFeatureHtml, MapFeatureId, MapStyleExpression } from './types.js'

interface FeaturePointerOptions {
  idProperty: string
  filter?: MapStyleExpression | null
  data?: GeoJSON.FeatureCollection | string
  onFeatureClick?: MapFeatureClickHandler
  hoverHtml?: MapFeatureHtml
  clickHtml?: MapFeatureHtml
  hoverEnabled?: boolean
  fill?: boolean
  pickPriority?: number
}

// A host may recreate a collection when selecting a feature. Compare only the
// current hit, and only while a popup or hover actually needs preserving.
function sameHit(
  previous: FeaturePointerOptions,
  next: FeaturePointerOptions,
  id: MapFeatureId | null,
  popup: 'hoverHtml' | 'clickHtml',
) {
  if (previous.data === next.data) return true
  if (id === null || !previous.data || !next.data || typeof previous.data === 'string' || typeof next.data === 'string')
    return false
  const matches = (feature: GeoJSON.Feature) => feature.properties?.[next.idProperty] === id
  const before = previous.data.features.find(matches)
  const after = next.data.features.find(matches)
  if (!before || !after) return false
  if (before.geometry !== after.geometry && JSON.stringify(before.geometry) !== JSON.stringify(after.geometry))
    return false
  return (
    before.properties === after.properties ||
    previous[popup]?.(before.properties ?? {}) === next[popup]?.(after.properties ?? {})
  )
}

/**
 * Hover and click behavior shared by point markers, fills and extruded polygons.
 */
export function attachFeaturePointer(
  map: MapLibreMap,
  layerId: string,
  options: FeaturePointerOptions,
  hoverSource?: string,
) {
  const clickPopup = createClickPopup(
    map,
    () => options.clickHtml,
    () => options.idProperty,
  )
  const unregister = registerHoverLayer(map, layerId, () => options.hoverEnabled !== false && !!options.hoverHtml, {
    clickable: () => !!options.onFeatureClick || !!options.clickHtml,
    priority: () => options.pickPriority ?? 0,
    hoverHtml: () => options.hoverHtml,
    clickHtml: () => options.clickHtml,
  })
  let tooltip: MapLibreGLRuntime.Popup | null = null
  let hovered: MapFeatureId | null = null
  let clicked: MapFeatureId | null = null
  let releasePointer: (() => void) | undefined
  let releaseHighlight: (() => void) | undefined
  const highlight = (id: MapFeatureId | null) => {
    if (id === hovered) return
    releaseHighlight?.()
    releaseHighlight =
      hoverSource && id != null ? highlightFeature(map, hoverSource, id, options.fill ? 'hover' : layerId) : undefined
    hovered = id
  }
  const dismissHover = () => {
    releasePointer?.()
    releasePointer = undefined
    tooltip?.remove()
    highlight(null)
  }
  const handleClick = (event: MapLayerMouseEvent) => {
    if (isClickOutranked(map, event.point, layerId)) return
    const { idProperty, clickHtml, onFeatureClick } = options
    const properties = event.features?.[0]?.properties
    const id = properties?.[idProperty]
    if (clickHtml || onFeatureClick) tooltip?.remove()
    if (clickHtml) {
      clicked = typeof id === 'string' || typeof id === 'number' ? id : null
      clickPopup.open(event)
    }
    if (id == null) return
    event.preventDefault?.()
    event.originalEvent?.preventDefault()
    dispatchMobileMapFeatureClick(map)
    onFeatureClick?.(String(id), featureClickEvent(event), properties ?? {})
  }
  const enter = () => {
    if (options.hoverEnabled === false || map.isMoving()) return
    releasePointer ??= claimPointer(map, options.fill === true)
  }
  const move = (event: MapLayerMouseEvent) => {
    const { idProperty, hoverEnabled, hoverHtml } = options
    if (hoverEnabled === false || event.originalEvent?.buttons || map.isMoving()) {
      dismissHover()
      return
    }
    if (!releasePointer) enter()
    const properties = event.features?.[0]?.properties
    const id = properties?.[idProperty]
    highlight(typeof id === 'string' || typeof id === 'number' ? id : null)
    const html =
      properties &&
      !clickPopup.shows(properties) &&
      isTopHoverLayer(map, event.point, layerId) &&
      hoverHtml?.(properties)
    if (!html || !event.lngLat) {
      tooltip?.remove()
      return
    }
    tooltip ??= new MapLibreGLRuntime.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'mapcn-tooltip pointer-events-none',
      offset: 12,
    })
    tooltip.setLngLat(event.lngLat).setHTML(html).addTo(map)
  }

  map.on('click', layerId, handleClick)
  map.on('mouseenter', layerId, enter)
  map.on('mousemove', layerId, move)
  map.on('mouseleave', layerId, dismissHover)
  map.on('movestart', dismissHover)
  const detachDismiss = attachPointerDismiss(map, dismissHover)

  return {
    update(next: FeaturePointerOptions) {
      // MapLibre sends no mouseleave when an edit or filter hides the hit.
      // Hosts often rebuild identical filter arrays during an unrelated render.
      const changedFilter =
        options.filter !== next.filter &&
        (releasePointer || options.clickHtml) &&
        JSON.stringify(options.filter ?? null) !== JSON.stringify(next.filter ?? null)
      const invalid = options.idProperty !== next.idProperty || changedFilter
      if (invalid || next.hoverEnabled === false || (releasePointer && !sameHit(options, next, hovered, 'hoverHtml'))) {
        dismissHover()
      } else if (options.hoverHtml && !next.hoverHtml) {
        tooltip?.remove()
      }
      if (options.clickHtml && (invalid || !next.clickHtml || !sameHit(options, next, clicked, 'clickHtml'))) {
        clickPopup.dispose()
        clicked = null
      }
      options = next
    },
    dispose() {
      unregister()
      detachDismiss()
      map.off('click', layerId, handleClick)
      map.off('mouseenter', layerId, enter)
      map.off('mousemove', layerId, move)
      map.off('mouseleave', layerId, dismissHover)
      map.off('movestart', dismissHover)
      // The style may have been replaced or the map destroyed before React's cleanup.
      if (releaseHighlight && !map.getStyle()) releaseHighlight = undefined
      dismissHover()
      clickPopup.dispose()
    },
  }
}

export function useFeaturePointer(
  map: MapLibreMap | null,
  layerId: string,
  options: FeaturePointerOptions,
  hoverSource?: string,
) {
  const current = useRef(options)
  const pointer = useRef<ReturnType<typeof attachFeaturePointer> | null>(null)
  useEffect(() => {
    current.current = options
    pointer.current?.update(options)
  }, [options])
  useEffect(() => {
    if (!map) return
    const active = attachFeaturePointer(map, layerId, current.current, hoverSource)
    pointer.current = active
    return () => {
      active.dispose()
      pointer.current = null
    }
  }, [map, layerId, hoverSource, options.idProperty])
}
