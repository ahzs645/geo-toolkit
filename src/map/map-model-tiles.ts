'use client'

import { useEffect, useRef } from 'react'
import { Tile3DLayer } from '@deck.gl/geo-layers'
import type { ModelTiles } from '../model3d/tileset.js'
import { useMap } from './map-context.js'
import { useDeckOverlay } from './map-deck.js'

export interface MapModelTilesProps {
  id: string
  /** Keep this object stable until the dataset changes. */
  tiles: ModelTiles
  enabled?: boolean
  /** Number of unique leaf tiles requested successfully during this attachment. */
  onProgress?: (loaded: number, total: number) => void
  onError?: (message: string) => void
}

/** A private address space for loaders.gl. Only registered files can be read.
 * Nothing is posted or fetched from the network, even if a URI is malformed. */
export function modelTileReader({ tileset, files }: ModelTiles) {
  const base = 'https://tiles.invalid/model/'
  const url = base + 'tileset.json'
  const read = async (resource: string) => {
    const encode = resource.startsWith(base) ? files.get(resource.slice(base.length)) : undefined
    const manifest = resource === url
    if (!manifest && !encode) throw Error('Unknown 3D Tiles resource')
    const response = new Response(manifest ? JSON.stringify(tileset) : new Uint8Array(encode!()), {
      headers: { 'Content-Type': manifest ? 'application/json' : 'model/gltf-binary' },
    })
    // loaders.gl uses the response URL both for type detection and to resolve the children.
    Object.defineProperty(response, 'url', { value: resource })
    return response
  }
  return { url, read }
}

/** A 3D Tiles 1.1 overlay, encoded on demand from local meshes. Import this entry
 * only in maps using deck.gl. The map's existing camera and controls stay in charge. */
export function MapModelTiles({ id, tiles, enabled = true, onProgress, onError }: MapModelTilesProps) {
  const { map, isLoaded } = useMap()
  const overlay = useDeckOverlay({ enabled })
  const events = useRef({ onProgress, onError })
  useEffect(() => {
    events.current = { onProgress, onError }
  })
  useEffect(() => {
    const control = overlay.current
    if (!enabled || !isLoaded || !map || !control) return
    let active = true
    const { url, read } = modelTileReader(tiles)
    const loaded = new Set<string>()
    const report = (message: string) => {
      if (active) events.current.onError?.(message)
    }
    const progress = () => {
      if (active) events.current.onProgress?.(loaded.size, tiles.files.size)
    }
    const layer = new Tile3DLayer({
      id,
      data: url,
      loadOptions: {
        core: { fetch: read },
        tileset: { throttleRequests: true, maxRequests: 4, maximumMemoryUsage: 64 },
      },
      onTilesetLoad: (tileset) => {
        if (!active) return
        progress()
        // deck.gl 9.3 can consume the first viewport while the manifest is
        // loading. Its initial selection then receives an empty list and an
        // unchanged camera never triggers another selection.
        const { activeViewports, lastUpdatedViewports } = layer.state
        if (Object.keys(activeViewports).length || !lastUpdatedViewports) return
        const viewports = Object.values(lastUpdatedViewports)
        if (viewports.length)
          void tileset.selectTiles(viewports).catch(() => report('The initial model tiles could not be selected.'))
      },
      onTileLoad: (tile) => {
        loaded.add(tile.id)
        progress()
      },
      onTileError: () => report('A model tile could not be decoded.'),
      onError: (error) => {
        report(error.message)
        return true
      },
    })
    control.setProps({ layers: [layer] })
    return () => {
      active = false
      // Removing layers first also resets a same-ID layer when the dataset changes.
      control.setProps({ layers: [] })
    }
  }, [enabled, map, isLoaded, id, tiles, overlay])
  return null
}
