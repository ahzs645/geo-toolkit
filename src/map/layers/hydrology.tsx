import { useEffect, useId, useMemo } from 'react'
import type { FlowGauge, HydrologyFeature, StreamSegment } from '../../hydrology.js'
import { mapTooltipHtml } from '../../ui/map-tooltip-card.js'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { retainGeoJsonSource, releaseGeoJsonSource } from '../map-shared-source.js'
import { MapCircleLayer } from './circle.js'
import { MapLineLayer } from './line.js'
import type { MapStyleExpression } from './types.js'

const COLOR = ['get', 'color']
const WIDTH = ['interpolate', ['linear'], ['coalesce', ['get', 'order'], 1], 1, 1.25, 4, 2, 7, 3.4, 11, 5.5]
function arrow(color: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 32
  const context = canvas.getContext('2d')!
  context.beginPath()
  context.moveTo(3, 2)
  context.lineTo(31, 16)
  context.lineTo(3, 30)
  context.lineTo(10, 16)
  context.closePath()
  context.fillStyle = color
  context.fill()
  return context.getImageData(0, 0, 32, 32)
}

// Keep the line geometry in one source. Each mounted layer has an independent
// name and image set, even if two stream networks share the same map.
function FlowArrows({
  sourceKey,
  colors,
  layerOrder,
  filter,
}: {
  sourceKey: string
  colors: readonly string[]
  layerOrder: number
  filter: MapStyleExpression | null
}) {
  const { map, isLoaded } = useMap()
  const id = 'flow-arrows-' + sourceKey
  useEffect(() => {
    if (!map || !isLoaded) return
    const source = 'line-shared-' + sourceKey
    retainGeoJsonSource(map, source)
    colors.forEach((color, index) => map.addImage(id + '-' + index, arrow(color), { pixelRatio: 2 }))
    map.addLayer({
      id,
      type: 'symbol',
      source,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 92,
        'icon-image': ['concat', id + '-', ['to-string', ['get', 'swatch']]],
        'icon-size': ['interpolate', ['linear'], ['coalesce', ['get', 'order'], 1], 1, 0.53, 6, 0.8, 10, 1.05],
        'icon-rotation-alignment': 'map',
        'icon-keep-upright': false,
        'icon-ignore-placement': true,
      },
    })
    const unregister = registerMapLayerOrder(map, [id], layerOrder)
    return () => {
      unregister()
      if (!map.getStyle()) return
      if (map.getLayer(id)) map.removeLayer(id)
      releaseGeoJsonSource(map, source)
      colors.forEach((_, index) => {
        const image = id + '-' + index
        if (map.hasImage(image)) map.removeImage(image)
      })
    }
  }, [colors, id, map, isLoaded, sourceKey, layerOrder])
  useEffect(() => {
    if (isLoaded && map?.getLayer(id)) map.setFilter(id, filter as never)
  }, [filter, id, isLoaded, map, colors, layerOrder])
  return null
}

export interface HydrologyLayerProps {
  streams: readonly StreamSegment[]
  gauges: readonly FlowGauge[]
  /** First colour is order one. The final colour also covers higher orders. */
  orderColors: readonly string[]
  unknownColor: string
  gaugeColor: (gauge: FlowGauge) => string
  minOrder?: number
  arrows?: boolean
  selected?: HydrologyFeature | null
  onSelect: (feature: HydrologyFeature, point: [number, number] | null) => void
  /** First of four consecutive drawing slots. */
  layerOrder?: number
}

export function HydrologyLayer({
  streams,
  gauges,
  orderColors,
  unknownColor,
  gaugeColor,
  minOrder = 1,
  arrows = true,
  selected,
  onSelect,
  layerOrder = 1,
}: HydrologyLayerProps) {
  const key = useId().replace(/:/g, '')
  const colors = useMemo(() => [unknownColor, ...orderColors], [orderColors, unknownColor])
  const lines = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: streams.map(({ geometry, properties: { order, id } }) => {
        const swatch = Math.min(order ?? 0, colors.length - 1)
        return { type: 'Feature', geometry, properties: { id, order, swatch, color: colors[swatch] } }
      }),
    }),
    [streams, colors],
  )
  const points = useMemo<GeoJSON.FeatureCollection>(
    () => ({
      type: 'FeatureCollection',
      features: gauges.map((f) => ({
        type: 'Feature',
        geometry: f.geometry,
        properties: { id: f.properties.id, name: f.properties.name, color: gaugeColor(f) },
      })),
    }),
    [gauges, gaugeColor],
  )
  const filter = useMemo(() => (minOrder > 1 ? ['>=', ['coalesce', ['get', 'order'], 0], minOrder] : null), [minOrder])
  const selectedLine = selected?.geometry.type === 'LineString' ? selected.properties.id : null
  return (
    <>
      {/* A wide nearly transparent line makes thin headwaters easier to pick. */}
      <MapLineLayer
        data={lines}
        sourceKey={key}
        filter={filter}
        layerOrder={layerOrder}
        color="#ffffff"
        opacity={0.01}
        width={11}
        selectedId={selectedLine}
        selectionWidth={10}
        selectionColor="#162e48"
        onFeatureClick={(id, event) => {
          const item = streams.find((f) => f.properties.id === id)
          if (item) onSelect(item, event.lngLat)
        }}
      />
      <MapLineLayer
        data={lines}
        sourceKey={key}
        filter={filter}
        layerOrder={layerOrder + 1}
        interactive={false}
        color={COLOR}
        width={WIDTH}
        opacity={0.95}
        selectedId={selectedLine}
        selectionWidth={6}
      />
      {arrows && <FlowArrows sourceKey={key} colors={colors} filter={filter} layerOrder={layerOrder + 2} />}
      <MapCircleLayer
        data={points}
        layerOrder={layerOrder + 3}
        pickPriority={1}
        radius={8}
        strokeWidth={2.5}
        color={COLOR}
        opacity={1}
        selectedId={selected?.geometry.type === 'Point' ? selected.properties.id : null}
        hoverHtml={(p) => mapTooltipHtml({ title: String(p.name), subtitle: String(p.id) })}
        onFeatureClick={(id) => {
          const item = gauges.find((f) => f.properties.id === id)
          if (item) onSelect(item, null)
        }}
      />
    </>
  )
}
