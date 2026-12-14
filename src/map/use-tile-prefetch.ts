import { useEffect, useRef } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import {
  fetchForCache,
  prefetchUrls,
  rasterTileZoom,
  tilesCovering,
  tileUrl,
  type TileBounds,
} from './tile-prefetch.js'

export interface UseTilePrefetchOptions {
  /** Tile templates to warm (a timeline's next frames); null or empty does nothing. */
  templates: readonly string[] | null
  /** The raster source's tile size (default 512). */
  tileSize?: number
  minZoom?: number
  maxZoom?: number
  /** At most this many tiles a template (default 24, nearest the middle of the view first). */
  maxTiles?: number
  concurrency?: number
  /** Loads one tile URL; default a cached `fetch`. Pass the protocol's own loader for a custom scheme. */
  load?: (url: string, signal: AbortSignal) => Promise<unknown>
  /** Waits this long after the view settles or the templates change (default 300 ms), so a drag fetches nothing. */
  delayMs?: number
}

const viewOf = (map: MapLibreMap): TileBounds => {
  const b = map.getBounds()
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]
}

/**
 * Warms the tiles `templates` would need for the current view, once the map is still, so the map
 * finds them cached when it switches to them (a timeline's next frame). A new view or new templates
 * abort what is in flight. It never touches the map's sources: it only loads the same URLs first.
 */
export function useTilePrefetch(map: MapLibreMap | null, options: UseTilePrefetchOptions): void {
  const { templates, tileSize = 512, minZoom = 0, maxZoom = 22, maxTiles = 24, concurrency, delayMs = 300 } = options
  const loadRef = useRef(options.load)
  useEffect(() => {
    loadRef.current = options.load
  })
  const key = templates?.join('\n') ?? ''

  useEffect(() => {
    if (!map || !key) return
    const list = key.split('\n')
    let controller: AbortController | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const run = () => {
      controller?.abort()
      controller = new AbortController()
      const z = rasterTileZoom(map.getZoom(), tileSize, minZoom, maxZoom)
      const tiles = tilesCovering(viewOf(map), z, maxTiles)
      const urls = list.flatMap((template) => tiles.map((tile) => tileUrl(template, tile)))
      void prefetchUrls(urls, { load: loadRef.current ?? fetchForCache, concurrency, signal: controller.signal })
    }
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(run, delayMs)
    }
    const moving = () => {
      if (timer) clearTimeout(timer)
      controller?.abort()
    }
    map.on('movestart', moving)
    map.on('moveend', schedule)
    if (!map.isMoving()) schedule()
    return () => {
      map.off('movestart', moving)
      map.off('moveend', schedule)
      if (timer) clearTimeout(timer)
      controller?.abort()
    }
  }, [map, key, tileSize, minZoom, maxZoom, maxTiles, concurrency, delayMs])
}
