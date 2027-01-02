import type { Map as MapLibreMap } from 'maplibre-gl'
import { describe, expect, it, vi } from 'vitest'
import {
  geoJsonSourceId,
  releaseGeoJsonSource,
  retainGeoJsonSource,
  updateGeoJsonSource,
} from '../map-shared-source.js'
import { labelLayout, mountLabelLayer } from './label.js'

describe('map labels', () => {
  it('supports line spacing, local fonts and visibility while leaving collision detection enabled', () => {
    const textField = ['get', 'name']
    const size = ['interpolate', ['linear'], ['zoom'], 13, 10, 17, 13]
    const layout = labelLayout({ placement: 'line', textField, size, visible: false, spacing: 380, font: ['Arial'] })
    expect(layout).toMatchObject({
      visibility: 'none',
      'symbol-placement': 'line',
      'symbol-spacing': 380,
      'text-size': size,
      'text-field': textField,
      'text-font': ['Arial'],
      'text-pitch-alignment': 'viewport',
    })
    expect(layout).not.toHaveProperty('text-allow-overlap')
    const point = labelLayout({ textField: 'Park' })
    expect(point).toMatchObject({ visibility: 'visible', 'symbol-placement': 'point', 'text-field': 'Park' })
    expect(point).not.toHaveProperty('symbol-spacing')
    expect(point).not.toHaveProperty('text-font')
  })

  function fixture() {
    let live = true
    const sources = new Set<string>()
    const layers = new Set<string>()
    const setData = vi.fn()
    const target = {
      getStyle: () => (live ? {} : undefined),
      getLayer: (id: string) => layers.has(id),
      getSource: (id: string) => (sources.has(id) ? { setData } : undefined),
      addSource: vi.fn((id: string) => sources.add(id)),
      addLayer: vi.fn(({ id }: { id: string }) => layers.add(id)),
      removeLayer: (id: string) => layers.delete(id),
      removeSource: vi.fn((id: string) => {
        expect(layers.size).toBe(0)
        sources.delete(id)
      }),
    }
    const map = target as unknown as MapLibreMap
    return {
      ...target,
      map,
      setData,
      mount: (source: string) => mountLabelLayer(map, { id: 'names', type: 'symbol', source }, 0),
      drop() {
        live = false
        layers.clear()
        sources.clear()
      },
      reload() {
        live = true
      },
    }
  }

  it.each(['line', 'circle'] as const)('retains a %s source shared with geometry until the last release', (kind) => {
    const f = fixture()
    const source = geoJsonSourceId(kind, 'one', 'roads')
    expect(source).toBe(`${kind}-shared-roads`)
    expect(geoJsonSourceId(kind, 'two')).toBe(`${kind}-src-two`)
    retainGeoJsonSource(f.map, source, undefined, 0)
    const data: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }
    updateGeoJsonSource(f.map, source, data)
    const release = f.mount(geoJsonSourceId(kind, 'two', 'roads'))
    updateGeoJsonSource(f.map, source, data)
    expect(f.addSource).toHaveBeenCalledExactlyOnceWith(source, expect.objectContaining({ tolerance: 0 }))
    expect(f.setData).toHaveBeenCalledOnce()
    release()
    expect(f.getLayer('names')).toBe(false)
    expect(f.removeSource).not.toHaveBeenCalled()
    releaseGeoJsonSource(f.map, source)
    expect(f.removeSource).toHaveBeenCalledExactlyOnceWith(source)
  })

  it('repopulates a replaced style and releases resources if the layer cannot mount', () => {
    const f = fixture()
    const release = f.mount('points')
    updateGeoJsonSource(f.map, 'points', 'places.geojson')
    f.drop()
    release()
    expect(f.removeSource).not.toHaveBeenCalled()
    f.reload()
    const releaseNext = f.mount('points')
    updateGeoJsonSource(f.map, 'points', 'places.geojson')
    expect(f.setData).toHaveBeenCalledTimes(2)
    releaseNext()
    f.addLayer.mockImplementationOnce(() => {
      throw Error('Invalid style')
    })
    expect(() => f.mount('points')).toThrow('Invalid style')
    expect(f.getSource('points')).toBeUndefined()
  })
})
