import { useEffect, useId, useRef } from 'react'
import type { GrowingTileId } from '../../patterns/growing-hatch.js'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import {
  createGrowingInkLayer,
  type GrowingInkLayer,
  type GrowingInkStatus,
  type GrowingMarks,
  type GrowingMarksTile,
  type StampSheet,
} from './growing-ink-renderer.js'

export type MapGrowingInkLayerProps = {
  /** `strokes`: tiles of `growingHatchTile`. `stamps`: small drawings from `sheet`. */
  marks: GrowingMarks
  /**
   * Makes one tile, off the page's thread; null where it holds nothing. Called for the tiles in view
   * and one level either side, a few at a time.
   */
  load: (tile: GrowingTileId) => Promise<GrowingMarksTile | null>
  /**
   * Names the marks `load` makes. When it changes, tiles are made again and the old marks stay on
   * screen until each is replaced. A new `load` under the same version is not called for tiles held.
   */
  version: string
  /** Lower-case `#rrggbb` of the strokes. */
  color?: string
  sheet?: StampSheet | null
  opacity?: number
  visible?: boolean
  /** The first and last levels with tiles; past the last the marks grow with the ground. */
  minLevel?: number
  maxLevel?: number
  /** Tiles made at once (default 6). */
  concurrency?: number
  layerOrder?: number
  /** Stable layer id, for hosts that look it up. Generated when omitted. */
  id?: string
  onStatus?: (status: GrowingInkStatus) => void
}

/**
 * Marks that grow with the zoom, drawn on the GPU on every frame (`createGrowingInkLayer`): a hatch
 * whose strokes part and multiply as the map comes closer, or stamps that come in between those
 * already standing. Nothing is redrawn at a whole zoom and nothing blurs between two.
 */
export function MapGrowingInkLayer({
  marks,
  load,
  version,
  color = '#000000',
  sheet = null,
  opacity = 1,
  visible = true,
  minLevel = 2,
  maxLevel = 20,
  concurrency = 6,
  layerOrder,
  id,
  onStatus,
}: MapGrowingInkLayerProps) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const layerId = id ?? `growing-ink-${uid}`
  const layer = useRef<GrowingInkLayer | null>(null)
  const latest = useRef({ load, version, color, sheet, opacity, visible, onStatus })
  const shown = useRef(version)
  useEffect(() => {
    latest.current = { load, version, color, sheet, opacity, visible, onStatus }
  })

  useEffect(() => {
    if (!map || !isLoaded) return
    const now = latest.current
    shown.current = now.version
    const made = createGrowingInkLayer({ id: layerId, marks, minLevel, maxLevel, concurrency, ...now })
    layer.current = made
    map.addLayer(made)
    if (!now.visible) map.setLayoutProperty(layerId, 'visibility', 'none')
    const releaseOrder = registerMapLayerOrder(map, [layerId], layerOrder)
    return () => {
      releaseOrder()
      layer.current = null
      try {
        if (map.getStyle() && map.getLayer(layerId)) map.removeLayer(layerId)
      } catch {
        // Map already destroyed during unmount
      }
    }
  }, [map, isLoaded, layerId, marks, minLevel, maxLevel, concurrency, layerOrder])

  useEffect(() => {
    layer.current?.style({ color, opacity, sheet, onStatus })
  }, [color, opacity, sheet, onStatus])

  useEffect(() => {
    if (!layer.current || shown.current === version) return
    shown.current = version
    layer.current.reload(latest.current.load)
  }, [version])

  useEffect(() => {
    if (!map || !isLoaded || !map.getLayer(layerId)) return
    map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none')
  }, [map, isLoaded, layerId, visible])

  return null
}
