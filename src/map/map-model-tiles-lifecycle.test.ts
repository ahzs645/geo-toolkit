// @vitest-environment jsdom
import { WebMercatorViewport } from '@deck.gl/core'
import type { Tile3DLayer } from '@deck.gl/geo-layers'
import type * as MapLibreGL from 'maplibre-gl'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ModelTiles } from '../model3d/tileset.js'
import { MapContext } from './map-context.js'
import { MapModelTiles } from './map-model-tiles.js'

const setProps = vi.fn<(props: { layers: Tile3DLayer[] }) => void>()
vi.mock('./map-deck.js', () => ({ useDeckOverlay: () => ({ current: { setProps } }) }))

it.each(['consumed', 'active', 'detached'])('starts tile selection only for a missed viewport (%s)', async (phase) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setProps.mockClear()
  const root = createRoot(document.createElement('div'))
  const map = { triggerRepaint: vi.fn() } as unknown as MapLibreGL.Map
  const tiles = { tileset: {}, files: new Map() } as ModelTiles
  const onProgress = vi.fn()
  try {
    await act(() =>
      root.render(
        createElement(
          MapContext.Provider,
          { value: { map, isLoaded: true } },
          createElement(MapModelTiles, { id: 'models', tiles, onProgress }),
        ),
      ),
    )
    const [layer] = setProps.mock.calls[0][0].layers
    const view = new WebMercatorViewport({ id: 'mapbox', width: 800, height: 600 })
    layer.initializeState()
    layer.state.activeViewports = { mapbox: view }
    if (phase !== 'active') {
      // Let deck.gl consume the viewport before the manifest resolves. The camera stays still.
      layer.context = { timeline: {} } as Tile3DLayer['context']
      layer.updateState({
        props: layer.props,
        oldProps: layer.props,
        changeFlags: { viewportChanged: true },
      } as Parameters<Tile3DLayer['updateState']>[0])
      expect(layer.state.activeViewports).toEqual({})
      expect(layer.state.lastUpdatedViewports?.mapbox).toBe(view)
    }
    if (phase === 'detached') await act(() => root.render(null))
    const selectTiles = vi.fn(async () => 1)
    const manifest = { selectTiles } as unknown as NonNullable<Tile3DLayer['state']['tileset3d']>
    layer.state.tileset3d = manifest
    layer.props.onTilesetLoad(manifest)
    expect(selectTiles).toHaveBeenCalledTimes(phase === 'consumed' ? 1 : 0)
    if (phase === 'consumed') expect(selectTiles).toHaveBeenCalledWith([view])
    if (phase === 'detached') expect(onProgress).not.toHaveBeenCalled()
  } finally {
    await act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
