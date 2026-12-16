import type { Map } from 'maplibre-gl'

/** Display limits, independent of the source's tile zoom levels. */
export interface MapLayerZoomRange {
  /** Inclusive lower bound. */
  minZoom?: number
  /** Exclusive upper bound. */
  maxZoom?: number
}

export function inLayerZoomRange(zoom: number, { minZoom, maxZoom }: MapLayerZoomRange) {
  return (minZoom == null || zoom >= minZoom) && (maxZoom == null || zoom < maxZoom)
}

/** Use renderer limits so hit tests and selection outlines change with the base geometry. */
export function syncLayerZoomRange(map: Map, ids: readonly string[], { minZoom, maxZoom }: MapLayerZoomRange) {
  for (const id of ids) {
    const layer = map.getLayer(id)
    if (!layer) continue
    // MapLibre ignores null bounds on update. Restore its style defaults when a prop is removed.
    const min = minZoom ?? 0
    const max = maxZoom ?? 24
    if ((layer.minzoom ?? 0) !== min || (layer.maxzoom ?? 24) !== max) map.setLayerZoomRange(id, min, max)
  }
}
