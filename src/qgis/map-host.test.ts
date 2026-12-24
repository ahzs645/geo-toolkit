import type { Map as MapLibreMap } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import { createMapHost, type QgisLayerNews } from './map-host.js'

/** Just enough of a map: it holds layers and sources, and says its style isn't loaded while data comes in, as MapLibre does. */
function fakeMap() {
  const listeners = new Set<() => void>()
  const [layers, sources] = [new Map<string, { layout?: Record<string, unknown> }>(), new Map<string, unknown>()]
  const state = { loaded: false }
  const map = {
    isStyleLoaded: () => state.loaded,
    on: (_: string, f: () => void) => void listeners.add(f),
    off: (_: string, f: () => void) => void listeners.delete(f),
    once: (_: string, f: () => void) => void listeners.add(f),
    getCenter: () => ({ lng: -122, lat: 54 }),
    getStyle: () => ({ layers: [] }),
    hasImage: () => true,
    getLayer: (id: string) => layers.get(id),
    getSource: (id: string) => sources.get(id),
    addSource(id: string, s: unknown) {
      sources.set(id, s)
      state.loaded = false
    },
    addLayer: (l: { id: string }) => void layers.set(l.id, l),
    removeLayer: (id: string) => void layers.delete(id),
    removeSource: (id: string) => void sources.delete(id),
    moveLayer() {},
    setLayoutProperty(id: string, name: string, value: unknown) {
      const l = layers.get(id)!
      l.layout = { ...l.layout, [name]: value }
    },
  }
  const fire = () => [...listeners].forEach((f) => f())
  return { map: map as unknown as MapLibreMap, layers, state, fire }
}
const settle = () => new Promise((r) => setTimeout(r, 5))
const news: QgisLayerNews = {
  id: 'a',
  kind: 'vector',
  data: {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', id: 1, properties: {}, geometry: { type: 'LineString', coordinates: [[-122, 54], [-122.1, 54]] } }], // prettier-ignore
  },
  style: {
    symbols: [[{ draw: 'line', opacity: 1, color: [0, 0, 0, 255], width: 1 }]],
    use: null,
    legend: [],
  } as never,
}

describe('layers of plugins on the map', () => {
  it('follows changes in the order they were made, also while the map is still loading', async () => {
    const { map, layers, state, fire } = fakeMap()
    const host = createMapHost({ map })
    const shown = () => [...layers.values()].map((l) => l.layout?.visibility)
    host.layers({ layers: [news], order: [{ id: 'a', visible: true }] })
    await settle()
    expect(shown()).toEqual([])
    host.layers({ layers: [], order: [{ id: 'a', visible: false }] })
    state.loaded = true
    fire()
    await settle()
    expect(shown().length).toBeGreaterThan(0)
    expect(new Set(shown())).toEqual(new Set(['none']))
    // The map now says "not loaded" because data is coming in: that is no reason to wait.
    expect(state.loaded).toBe(false)
    host.layers({ layers: [], order: [{ id: 'a', visible: true }] })
    await settle()
    expect(new Set(shown())).toEqual(new Set(['visible']))
    host.layers({ layers: [{ id: 'a', removed: true }], order: [] })
    await settle()
    expect(shown()).toEqual([])
  })
})
