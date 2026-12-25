import type * as MapLibreGL from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import { useMap } from '../map-context.js'
import { lowestOrderedLayer, registerMapLayerOrder } from '../map-layer-order.js'
import { loadOpenBasemap, type OpenBasemapId, type OpenBasemapPart } from '../open-basemaps.js'

export type OpenBasemapStatus = 'loading' | 'ready' | 'failed'

export interface MapOpenBasemapProps {
  basemap: OpenBasemapId | null
  /** Which of its layers show; both by default. */
  visible?: Partial<Record<OpenBasemapPart, boolean>>
  /**
   * Where the reference layer stands among the layers with a `layerOrder`: above the data by default.
   * The base is under every one of them, and over the layers of the map's own style.
   */
  referenceOrder?: number
  /** Told when the basemap starts to load, has its first tile, or could not be read at all. */
  onStatus?: (status: OpenBasemapStatus) => void
  /** The base and reference layers' ids as they are added, for a host that frames or moves them. */
  onLayers?: (layers: Record<OpenBasemapPart, string[]> | null) => void
  /** Prefix of its layers, sources and sprite. */
  id?: string
}

/** How long the last basemap stays under the next one while that loads, ms. */
export const BASEMAP_HANDOFF_MS = 4000

type Shown = { sources: string[]; layers: Record<OpenBasemapPart, string[]>; remove: () => void }

function add(
  map: MapLibreGL.Map,
  { sources, base, reference, sprite }: Awaited<ReturnType<typeof loadOpenBasemap>>,
  visible: Partial<Record<OpenBasemapPart, boolean>>,
  referenceOrder: number,
): Shown {
  for (const [id, source] of Object.entries(sources)) map.addSource(id, source)
  if (sprite) map.addSprite(sprite.id, sprite.url)
  const place = (layers: MapLibreGL.LayerSpecification[], part: OpenBasemapPart, before?: string) => {
    for (const layer of layers) {
      const hidden = visible[part] === false ? { layout: { ...layer.layout, visibility: 'none' as const } } : {}
      map.addLayer({ ...layer, ...hidden } as MapLibreGL.LayerSpecification, before)
    }
    return layers.map((layer) => layer.id)
  }
  const layers = { base: place(base, 'base', lowestOrderedLayer(map)), reference: place(reference, 'reference') }
  const release = layers.reference.length ? registerMapLayerOrder(map, layers.reference, referenceOrder) : () => {}
  return {
    sources: Object.keys(sources),
    layers,
    remove: () => {
      release()
      try {
        for (const id of [...layers.base, ...layers.reference]) if (map.getLayer(id)) map.removeLayer(id)
        for (const id of Object.keys(sources)) if (map.getSource(id)) map.removeSource(id)
        if (sprite && map.getSprite().some((s) => s.id === sprite.id)) map.removeSprite(sprite.id)
      } catch {
        // The map was removed first.
      }
    },
  }
}

/**
 * One of the open world basemaps (`OPEN_BASEMAPS`) in the map that is open. Choosing another keeps
 * the layers of the host and the last basemap until the new one has loaded. Without a network the
 * map stays as it is and `onStatus` says so; the basemap is asked for again once there is one.
 * Show the basemap's `credits` beside the map. The style needs `glyphs` that have Noto Sans, such
 * as `OPEN_BASEMAP_GLYPHS` or `glyphsFrom`.
 */
export function MapOpenBasemap({
  basemap,
  visible,
  referenceOrder = 1000,
  onStatus,
  onLayers,
  id = 'open-basemap',
}: MapOpenBasemapProps) {
  const { map, isLoaded } = useMap()
  const shown = useRef<Shown | null>(null)
  const turn = useRef(0)
  const [attempt, setAttempt] = useState(0)
  const latest = useRef({ visible, onStatus, onLayers })
  // Before the effects that read it.
  useEffect(() => {
    latest.current = { visible, onStatus, onLayers }
  })

  useEffect(() => {
    if (!map || !isLoaded) return
    let live = true
    let last = shown.current
    let mine: Shown | null = null
    let failed = false
    const clear = () => {
      last?.remove()
      last = null
    }
    const status = (now: OpenBasemapStatus) => {
      failed = now === 'failed'
      latest.current.onStatus?.(now)
    }
    if (!basemap) {
      clear()
      shown.current = null
      latest.current.onLayers?.(null)
      return
    }
    let read = false
    const loaded = (event: { sourceId?: string; tile?: unknown }) => {
      if (!mine || !event.sourceId || !mine.sources.includes(event.sourceId)) return
      if (event.tile && !read) {
        read = true
        status('ready')
      }
    }
    const idle = () => mine && read && clear()
    const error = (event: { sourceId?: string }) => {
      if (mine && event.sourceId && mine.sources.includes(event.sourceId) && !read && !failed) status('failed')
    }
    const again = () => failed && setAttempt((n) => n + 1)
    map.on('sourcedata', loaded)
    map.on('idle', idle)
    map.on('error', error as never)
    window.addEventListener('online', again)
    status('loading')
    const timer = setTimeout(clear, BASEMAP_HANDOFF_MS)
    loadOpenBasemap(basemap, `${id}-${turn.current++}`).then(
      (layers) => {
        if (!live) return
        mine = shown.current = add(map, layers, latest.current.visible ?? {}, referenceOrder)
        latest.current.onLayers?.(mine.layers)
      },
      () => {
        if (!live) return
        clear()
        shown.current = null
        latest.current.onLayers?.(null)
        status('failed')
      },
    )
    return () => {
      live = false
      clearTimeout(timer)
      map.off('sourcedata', loaded)
      map.off('idle', idle)
      map.off('error', error as never)
      window.removeEventListener('online', again)
      // What is on show stays under the next one; what it had replaced goes now.
      if (mine) clear()
    }
  }, [map, isLoaded, basemap, attempt, referenceOrder, id])

  // Leaving the map takes the basemap along.
  useEffect(
    () => () => {
      shown.current?.remove()
      shown.current = null
    },
    [map],
  )

  const base = visible?.base !== false
  const reference = visible?.reference !== false
  useEffect(() => {
    if (!map || !isLoaded || !shown.current) return
    const { layers } = shown.current
    const set = (ids: string[], on: boolean) => {
      for (const layer of ids)
        if (map.getLayer(layer)) map.setLayoutProperty(layer, 'visibility', on ? 'visible' : 'none')
    }
    set(layers.base, base)
    set(layers.reference, reference)
  }, [map, isLoaded, base, reference])

  return null
}
