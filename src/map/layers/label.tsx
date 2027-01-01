import { useEffect, useId, useMemo } from 'react'
import type { FilterSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import {
  geoJsonSourceId,
  releaseGeoJsonSource,
  retainGeoJsonSource,
  updateGeoJsonSource,
} from '../map-shared-source.js'
import type { MapStyleExpression, MapStyleValue } from './types.js'

type SymbolLayer = Extract<LayerSpecification, { type: 'symbol' }>

export interface MapLabelLayerProps {
  data: GeoJSON.FeatureCollection | string
  /** Literal text or an expression such as ['get', 'name']. */
  textField: MapStyleValue<string>
  placement?: 'point' | 'line'
  /** Share matching data with MapLineLayer for lines, MapCircleLayer for points. */
  sourceKey?: string
  sourceTolerance?: number
  layerOrder?: number
  minZoom?: number
  /** A style with no glyphs URL uses local fonts in MapLibre 5. */
  font?: readonly string[]
  size?: MapStyleValue<number>
  /** Minimum spacing in pixels between repeated labels along a line. */
  spacing?: number
  color?: MapStyleValue<string>
  haloColor?: MapStyleValue<string>
  haloWidth?: MapStyleValue<number>
  opacity?: MapStyleValue<number>
  visible?: boolean
  filter?: MapStyleExpression | null
}

export function labelLayout({
  placement = 'point',
  textField,
  size = 12,
  spacing = 300,
  font,
  visible = true,
}: Pick<MapLabelLayerProps, 'placement' | 'textField' | 'size' | 'spacing' | 'font' | 'visible'>) {
  return {
    visibility: visible ? 'visible' : 'none',
    'symbol-placement': placement,
    ...(placement === 'line' ? { 'symbol-spacing': spacing } : {}),
    'text-field': textField,
    'text-size': size,
    ...(font?.length ? { 'text-font': [...font] } : {}),
    'text-padding': 4,
    'text-pitch-alignment': 'viewport',
  } as NonNullable<SymbolLayer['layout']>
}

export function mountLabelLayer(map: MapLibreMap, layer: SymbolLayer, tolerance?: number) {
  retainGeoJsonSource(map, layer.source, undefined, tolerance)
  try {
    map.addLayer(layer)
  } catch (error) {
    releaseGeoJsonSource(map, layer.source)
    throw error
  }
  return () => {
    if (!map.getStyle()) return
    if (map.getLayer(layer.id)) map.removeLayer(layer.id)
    releaseGeoJsonSource(map, layer.source)
  }
}

/** Non-interactive map text. Native symbol placement handles collisions and map rotation. */
export function MapLabelLayer({
  data,
  placement = 'point',
  sourceKey,
  sourceTolerance,
  layerOrder,
  minZoom = 0,
  textField,
  font,
  size,
  spacing,
  visible,
  color = '#334155',
  haloColor = '#ffffff',
  haloWidth = 1,
  opacity = 1,
  filter = null,
}: MapLabelLayerProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const id = `label-layer-${uid}`
  const source = geoJsonSourceId(placement === 'line' ? 'line' : 'circle', uid, sourceKey)
  const layout = useMemo(
    () => labelLayout({ placement, textField, font, size, spacing, visible }),
    [placement, textField, font, size, spacing, visible],
  )
  const paint = useMemo(
    () => ({
      'text-color': color,
      'text-halo-color': haloColor,
      'text-halo-width': haloWidth,
      'text-opacity': opacity,
    }),
    [color, haloColor, haloWidth, opacity],
  )

  useEffect(() => {
    if (!isLoaded || !map) return
    return mountLabelLayer(
      map,
      {
        id,
        source,
        type: 'symbol',
        minzoom: minZoom,
        layout,
        paint: paint as SymbolLayer['paint'],
        ...(filter && { filter: filter as FilterSpecification }),
      },
      sourceTolerance,
    )
    // Text, visibility, paint and filter changes are applied in place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, isLoaded, id, source, sourceTolerance, minZoom])

  useEffect(() => {
    if (isLoaded && map) updateGeoJsonSource(map, source, data)
  }, [map, isLoaded, source, sourceTolerance, minZoom, data])

  useEffect(() => {
    if (isLoaded && map) return registerMapLayerOrder(map, [id], layerOrder)
  }, [map, isLoaded, id, source, sourceTolerance, minZoom, layerOrder])

  useEffect(() => {
    if (!isLoaded || !map?.getLayer(id)) return
    if (!layout['text-font']) map.setLayoutProperty(id, 'text-font', undefined)
    for (const [name, value] of Object.entries(layout))
      map.setLayoutProperty(id, name as Parameters<MapLibreMap['setLayoutProperty']>[1], value as never)
  }, [map, isLoaded, id, layout])

  useEffect(() => {
    if (!isLoaded || !map?.getLayer(id)) return
    for (const [name, value] of Object.entries(paint))
      map.setPaintProperty(id, name as Parameters<MapLibreMap['setPaintProperty']>[1], value as never)
  }, [map, isLoaded, id, paint])

  useEffect(() => {
    if (isLoaded && map?.getLayer(id)) map.setFilter(id, filter as FilterSpecification | null)
  }, [map, isLoaded, id, filter])
  return null
}
