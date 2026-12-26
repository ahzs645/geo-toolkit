import { useEffect, useId, useMemo, useRef } from 'react'
import { useMap } from '../map-context.js'
import { retainMapImage, type MapStyleImage } from '../map-images.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { releaseGeoJsonSource, retainGeoJsonSource, updateGeoJsonSource } from '../map-shared-source.js'
import { type MapStyleExpression, type MapStyleValue } from './types.js'
import { syncLayerZoomRange, type MapLayerZoomRange } from './zoom.js'

/** Which side of its point a label or an icon hangs from, as MapLibre names them. */
export type MapSymbolAnchor =
  | 'center'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

export type MapSymbolLayerProps = MapLayerZoomRange & {
  data: GeoJSON.FeatureCollection
  /** Stable map-local shared source key. */
  sourceKey?: string
  layerOrder?: number
  visible?: boolean
  filter?: MapStyleExpression | null
  /** One label a point, repeated along each line, or once at a line's middle. Default `point`. */
  placement?: 'point' | 'line' | 'line-center'
  /** Pixels between the repeats along a line. Default 250. */
  spacing?: number
  /** The label: a literal or an expression such as `['get', 'label']`. Line breaks are kept. */
  text?: MapStyleValue<string>
  /** Glyph stacks the map's style serves, or an expression whose answers are such stacks. */
  font?: readonly string[] | MapStyleExpression
  textSize?: MapStyleValue<number>
  textColor?: MapStyleValue<string>
  textOpacity?: MapStyleValue<number>
  haloColor?: MapStyleValue<string>
  /** In pixels. */
  haloWidth?: MapStyleValue<number>
  textAnchor?: MapStyleValue<MapSymbolAnchor>
  /** Anchors to try in turn until the label fits; `textRadialOffset` then sets its distance. */
  textVariableAnchor?: readonly MapSymbolAnchor[]
  /** In ems. */
  textRadialOffset?: number
  /** `[right, down]` in ems, for a fixed `textAnchor`. */
  textOffset?: readonly [number, number]
  /** Degrees clockwise. */
  textRotate?: MapStyleValue<number>
  /** Where a label's own lines align. Default `auto`, towards its anchor. */
  textJustify?: 'auto' | 'left' | 'center' | 'right'
  /** Ems before a point label wraps. Default 10; a large number keeps it on one line. */
  textMaxWidth?: number
  /** Draw labels over each other rather than leaving some out. */
  allowOverlap?: boolean
  /** Turn and tilt labels with the map rather than keep them upright. */
  withMap?: boolean
  /** Lower draws and places first. */
  sortKey?: MapStyleValue<number>
  /** The id of one of `images`, or an expression choosing one. Icons always overlap. */
  icon?: MapStyleValue<string>
  images?: readonly MapStyleImage[]
  iconSize?: MapStyleValue<number>
  iconRotate?: MapStyleValue<number>
  iconOpacity?: MapStyleValue<number>
}

/**
 * Labels and marker images from GeoJSON, drawn by the map itself: collisions, text along lines
 * and thousands of features cost no DOM. Click-through; pair icons with a `MapCircleLayer` to
 * pick them. Every property can change while the layer is mounted.
 */
export function MapSymbolLayer({
  data,
  sourceKey,
  layerOrder,
  visible = true,
  filter,
  placement = 'point',
  spacing = 250,
  text,
  font,
  textSize = 13,
  textColor = '#1f2937',
  textOpacity = 1,
  haloColor = '#ffffff',
  haloWidth = 0,
  textAnchor = 'center',
  textVariableAnchor,
  textRadialOffset = 0,
  textOffset,
  textRotate = 0,
  textJustify = 'auto',
  textMaxWidth = 10,
  allowOverlap = false,
  withMap,
  sortKey,
  icon,
  images,
  iconSize = 1,
  iconRotate = 0,
  iconOpacity = 1,
  minZoom,
  maxZoom,
}: MapSymbolLayerProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const sourceId = sourceKey ? `symbol-shared-${sourceKey}` : `symbol-src-${uid}`
  const layerId = `symbol-layer-${uid}`

  const layout: Record<string, unknown> = {
    visibility: visible ? 'visible' : 'none',
    'symbol-placement': placement,
    'symbol-spacing': spacing,
    'symbol-sort-key': sortKey,
    'text-field': text ?? '',
    ...(font && { 'text-font': font }),
    'text-size': textSize,
    'text-anchor': textAnchor,
    'text-variable-anchor': textVariableAnchor,
    'text-radial-offset': textVariableAnchor ? textRadialOffset : undefined,
    'text-offset': textVariableAnchor ? undefined : textOffset,
    'text-rotate': textRotate,
    'text-rotation-alignment': withMap ? 'map' : undefined,
    'text-pitch-alignment': withMap ? 'map' : undefined,
    'text-justify': textJustify,
    'text-max-width': textMaxWidth,
    'text-allow-overlap': allowOverlap,
    'text-ignore-placement': allowOverlap,
    'icon-image': icon,
    'icon-size': iconSize,
    'icon-rotate': iconRotate,
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
  }
  const paint: Record<string, unknown> = {
    'text-color': textColor,
    'text-opacity': textOpacity,
    'text-halo-color': haloColor,
    'text-halo-width': haloWidth,
    'icon-opacity': iconOpacity,
  }
  // One string stands for every property, so a caller may pass expressions written in place.
  const drawing = JSON.stringify([layout, paint])
  const drawn = useRef<{ layout: Record<string, unknown>; paint: Record<string, unknown> }>({ layout, paint })
  const latest = useRef({ layout, paint, filter })
  latest.current = { layout, paint, filter }

  // Images go in before the layer that names them and leave after it.
  const imageIds = images?.map((image) => image.id).join(' ')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const wanted = useMemo(() => images ?? [], [imageIds])
  useEffect(() => {
    if (!isLoaded || !map) return
    const releases = wanted.map((image) => retainMapImage(map, image))
    return () => releases.forEach((release) => release())
  }, [isLoaded, map, wanted])

  useEffect(() => {
    if (!isLoaded || !map) return
    retainGeoJsonSource(map, sourceId)
    const { layout, paint, filter } = latest.current
    const given = (values: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
    map.addLayer({
      id: layerId,
      type: 'symbol',
      source: sourceId,
      ...(filter && { filter: filter as never }),
      layout: given(layout) as never,
      paint: given(paint) as never,
    })
    drawn.current = { layout, paint }
    const releaseOrder = registerMapLayerOrder(map, [layerId], layerOrder)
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
  }, [isLoaded, map, sourceId, layerId, layerOrder])

  useEffect(() => {
    if (isLoaded && map) syncLayerZoomRange(map, [layerId], { minZoom, maxZoom })
  }, [isLoaded, map, sourceId, layerOrder, layerId, minZoom, maxZoom])

  useEffect(() => {
    if (isLoaded && map) updateGeoJsonSource(map, sourceId, data)
  }, [data, isLoaded, map, sourceId, layerOrder])

  useEffect(() => {
    if (isLoaded && map?.getLayer(layerId)) map.setFilter(layerId, filter as never)
  }, [filter, isLoaded, layerId, map])

  useEffect(() => {
    if (!isLoaded || !map?.getLayer(layerId)) return
    const { layout, paint } = latest.current
    const before = drawn.current
    // Only what changed: a layout property lays every label out again.
    for (const [key, value] of Object.entries(layout))
      if (JSON.stringify(before.layout[key]) !== JSON.stringify(value))
        map.setLayoutProperty(layerId, key as never, value as never)
    for (const [key, value] of Object.entries(paint))
      if (JSON.stringify(before.paint[key]) !== JSON.stringify(value))
        map.setPaintProperty(layerId, key as never, value as never)
    drawn.current = { layout, paint }
  }, [drawing, isLoaded, layerId, map])

  return null
}
