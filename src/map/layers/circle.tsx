import { useEffect, useId } from 'react'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import {
  geoJsonSourceId,
  retainGeoJsonSource,
  updateGeoJsonSource,
  releaseGeoJsonSource,
} from '../map-shared-source.js'
import { SELECTION_COLOR } from '../map-styles.js'
import { useFeaturePointer } from './feature-pointer.js'
import {
  type MapStyleExpression,
  type MapStyleValue,
  type MapFeatureClickHandler,
  type MapFeatureHtml,
} from './types.js'

export type MapCircleLayerProps = {
  data: GeoJSON.FeatureCollection | string
  /** Opt-in sharing for layers with identical data and feature identity. */
  sourceKey?: string
  layerOrder?: number
  color: MapStyleValue<string>
  radius?: MapStyleValue<number>
  opacity?: MapStyleValue<number>
  strokeColor?: MapStyleValue<string>
  strokeWidth?: MapStyleValue<number>
  idProperty?: string
  selectedId?: string | number | null
  selectionColor?: string
  visible?: boolean
  /** Disable pointer, hover and click handling for background markers. */
  interactive?: boolean
  /** Receives the feature id, modifier keys with the clicked `lngLat`, and its properties. */
  onFeatureClick?: MapFeatureClickHandler
  hoverHtml?: (properties: Record<string, unknown>) => string | null
  /** Popup HTML opened at the clicked position. Escape any data you interpolate. */
  clickHtml?: MapFeatureHtml
  /** Disable and dismiss hover cards while an external interaction is active. */
  hoverEnabled?: boolean
  filter?: MapStyleExpression | null
}

export function MapCircleLayer({
  layerOrder,
  data,
  sourceKey,
  color,
  radius = 5.5,
  opacity = 0.92,
  strokeColor = '#ffffff',
  strokeWidth = 1.25,
  idProperty = 'id',
  selectedId = null,
  selectionColor = SELECTION_COLOR,
  visible = true,
  interactive = true,
  onFeatureClick,
  hoverHtml,
  clickHtml,
  hoverEnabled = true,
  filter,
}: MapCircleLayerProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const sourceId = geoJsonSourceId('circle', uid, sourceKey)
  const layerId = `circle-layer-${uid}`
  const selectedLayerId = `circle-sel-${uid}`
  useEffect(() => {
    if (!isLoaded || !map) return
    retainGeoJsonSource(map, sourceId)
    map.addLayer({
      id: layerId,
      type: 'circle',
      source: sourceId,
      ...(filter && { filter: filter as never }),
      paint: {
        'circle-color': color as never,
        'circle-radius': radius as never,
        'circle-opacity': opacity as never,
        'circle-stroke-color': strokeColor as never,
        'circle-stroke-width': strokeWidth as never,
      },
    })
    map.addLayer({
      id: selectedLayerId,
      type: 'circle',
      source: sourceId,
      filter: ['==', ['get', idProperty], ''] as never,
      paint: {
        'circle-color': 'rgba(0,0,0,0)',
        'circle-radius': typeof radius === 'number' ? radius + 4 : 10,
        'circle-stroke-color': selectionColor,
        'circle-stroke-width': 3,
      },
    })

    return () => {
      try {
        if (!map.getStyle()) return
        if (map.getLayer(selectedLayerId)) map.removeLayer(selectedLayerId)
        if (map.getLayer(layerId)) map.removeLayer(layerId)
        releaseGeoJsonSource(map, sourceId)
      } catch {
        // Map already destroyed during unmount.
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoaded, map, sourceId])

  useEffect(() => {
    if (isLoaded && map) return registerMapLayerOrder(map, [layerId, selectedLayerId], layerOrder)
  }, [isLoaded, map, sourceId, layerId, selectedLayerId, layerOrder])

  useEffect(() => {
    if (!isLoaded || !map) return
    updateGeoJsonSource(map, sourceId, data)
  }, [data, isLoaded, map, sourceId])

  useEffect(() => {
    if (!isLoaded || !map) return
    if (map.getLayer(layerId)) map.setFilter(layerId, filter as never)
  }, [filter, isLoaded, layerId, map])

  useEffect(() => {
    if (!isLoaded || !map) return
    const visibility = visible ? 'visible' : 'none'
    if (map.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', visibility)
    if (map.getLayer(selectedLayerId)) map.setLayoutProperty(selectedLayerId, 'visibility', visibility)
  }, [isLoaded, layerId, map, selectedLayerId, visible, sourceId])

  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(layerId)) return
    map.setPaintProperty(layerId, 'circle-color', color as never)
    map.setPaintProperty(layerId, 'circle-radius', radius as never)
    map.setPaintProperty(layerId, 'circle-opacity', opacity as never)
    map.setPaintProperty(layerId, 'circle-stroke-color', strokeColor as never)
    map.setPaintProperty(layerId, 'circle-stroke-width', strokeWidth as never)
  }, [color, isLoaded, layerId, map, opacity, radius, strokeColor, strokeWidth])

  useEffect(() => {
    if (!isLoaded || !map || !map.getLayer(selectedLayerId)) return
    map.setFilter(
      selectedLayerId,
      selectedId != null
        ? (['==', ['get', idProperty], selectedId] as never)
        : (['==', ['get', idProperty], ''] as never),
    )
  }, [idProperty, isLoaded, map, selectedId, selectedLayerId, sourceId])

  useFeaturePointer(isLoaded && visible && interactive ? map : null, layerId, {
    data,
    filter,
    idProperty,
    onFeatureClick,
    hoverHtml,
    clickHtml,
    hoverEnabled,
  })
  return null
}
