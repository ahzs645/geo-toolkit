'use client'

import { useEffect, useId, useMemo, useRef } from 'react'
import type { CustomLayerInterface } from 'maplibre-gl'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { mapSize } from '../map-size.js'
import { PointPlan, PointRenderer, type PointDrawing } from './point-cloud-renderer.js'

export interface MapPointCloudProps extends Omit<PointDrawing, 'limit' | 'zMetres'> {
  /** Metres in one unit of height. Default 1. */
  zMetres?: number
  /** The most points drawn at once. Past it the picture is thinned evenly. Default 800,000. */
  limit?: number
  /** Metres added to every height, over terrain: for a cloud whose heights are not above the sea. Default 0. */
  offset?: number
  /** Times the heights with their offset, over terrain. Default that of the terrain. */
  exaggeration?: number
  /** The side of a point in CSS pixels. Default 2. */
  size?: number
  opacity?: number
  visible?: boolean
  /** Draw-order slot shared with the other layers; higher draws on top. */
  layerOrder?: number
  /** Stable id for the layer, for hosts that look it up. */
  id?: string
  /** Told as the map comes to rest: the points drawn, and how many are in view. */
  onDrawn?: (drawn: { shown: number; inView: number }) => void
}

/**
 * A lidar cloud (`/point-clouds`), each point at its height. On a flat map seen from above the highest point shows. On a
 * tilted map without terrain the cloud stands with its lowest point on the ground; with terrain, heights are metres above
 * the sea, with `offset` and times the exaggeration. Draw it over the layers that lie on the terrain (`layerOrder`). Keep `toLngLat`, `paint` and `passes` the same objects between renders:
 * the points are put together again when one changes.
 */
export function MapPointCloud({
  cloud,
  toLngLat,
  zMetres = 1,
  paint,
  passes,
  limit = 800_000,
  offset = 0,
  exaggeration,
  size = 2,
  opacity = 1,
  visible = true,
  layerOrder,
  id: given,
  onDrawn,
}: MapPointCloudProps) {
  const { map, isLoaded } = useMap()
  const own = 'point-cloud-' + useId().replace(/:/g, '')
  const id = given ?? own
  const plan = useMemo(
    () => new PointPlan({ cloud, toLngLat, zMetres, paint, passes, limit }),
    [cloud, toLngLat, zMetres, paint, passes, limit],
  )
  const now = useRef({ plan, offset, exaggeration, size, opacity, onDrawn })
  useEffect(() => {
    now.current = { plan, offset, exaggeration, size, opacity, onDrawn }
    map?.triggerRepaint()
  })
  useEffect(() => {
    if (!map || !isLoaded) return
    let renderer: PointRenderer | null = null
    let drawn = { shown: 0, inView: 0 }
    const layer: CustomLayerInterface = {
      id,
      type: 'custom',
      renderingMode: '3d',
      onAdd(_, gl) {
        renderer = new PointRenderer(gl as WebGL2RenderingContext)
      },
      render(gl, { defaultProjectionData: data }) {
        const { plan, offset, exaggeration, size, opacity } = now.current
        const terrain = map.getTerrain()
        const ratio = gl.drawingBufferWidth / Math.max(1, mapSize(map).width)
        renderer?.show(plan)
        const { more, ...told } = renderer!.draw({
          // Close to the ground, where points are seen, a globe is as good as flat.
          matrix: data.projectionTransition > 0 ? data.fallbackMatrix : data.mainMatrix,
          terrain: terrain ? (exaggeration ?? terrain.exaggeration ?? 1) : null,
          offset,
          pitch: map.getPitch(),
          size: size * ratio,
          opacity,
        })
        drawn = told
        if (more) map.triggerRepaint()
      },
      onRemove() {
        renderer?.destroy()
        renderer = null
      },
    }
    const rest = () => now.current.onDrawn?.(drawn)
    map.addLayer(layer)
    map.on('idle', rest)
    const unregister = registerMapLayerOrder(map, [id], layerOrder)
    return () => {
      map.off('idle', rest)
      unregister()
      try {
        if (map.getStyle() && map.getLayer(id)) map.removeLayer(id)
      } catch {
        // The map was removed first.
      }
    }
  }, [map, isLoaded, id, layerOrder])
  useEffect(() => {
    if (map && isLoaded && map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none')
  }, [map, isLoaded, id, visible, layerOrder])
  return null
}
