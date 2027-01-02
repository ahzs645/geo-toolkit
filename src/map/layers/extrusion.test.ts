import type { Map as MapLibreMap } from 'maplibre-gl'
import { describe, expect, it, vi } from 'vitest'
import { updateGeoJsonSource } from '../map-shared-source.js'
import { extrusionColor, mountExtrusion } from './extrusion.js'

describe('extrusion paint', () => {
  it('keeps the supplied style when neither selection nor hover is used', () => {
    const color = ['get', 'useColor'] as const
    expect(extrusionColor(color, 'code', [], 'red', 'layer')).toBe(color)
  })

  it('resolves numeric and string click ids in the same selection, ahead of per-layer hover', () => {
    const color = ['get', 'useColor'] as const
    expect(extrusionColor(color, 'code', [0, '0', 'A'], 'red', 'layer', 'blue')).toEqual([
      'case',
      ['all', ['!=', ['get', 'code'], null], ['in', ['to-string', ['get', 'code']], ['literal', ['0', 'A']]]],
      'red',
      ['boolean', ['feature-state', 'layer'], false],
      'blue',
      color,
    ])
  })

  it('preserves the top-level zoom curve and only decorates its outputs', () => {
    const highlight = (color: string) => ['case', ['boolean', ['feature-state', 'roof'], false], 'yellow', color]
    const step = ['step', ['zoom'], '#fff', 14, '#aaa']
    const ramp = ['interpolate', ['linear'], ['zoom'], 13, '#fff', 14, '#aaa']
    expect(extrusionColor(step, 'id', [], 'red', 'roof', 'yellow')).toEqual([
      'step',
      ['zoom'],
      highlight('#fff'),
      14,
      highlight('#aaa'),
    ])
    expect(extrusionColor(ramp, 'id', [], 'red', 'roof', 'yellow')).toEqual([
      'interpolate',
      ['linear'],
      ['zoom'],
      13,
      highlight('#fff'),
      14,
      highlight('#aaa'),
    ])
  })
})

describe('extrusion layer lifetime', () => {
  function fixture() {
    let style = true
    const layers = new Set<string>()
    const sources = new Set<string>()
    const setData = vi.fn()
    const target = {
      getStyle: () => (style ? {} : undefined),
      getSource: (id: string) => (sources.has(id) ? { setData } : undefined),
      getLayer: (id: string) => layers.has(id),
      addLayer: ({ id }: { id: string }) => layers.add(id),
      addSource: vi.fn((id: string) => sources.add(id)),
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
      mount: (id: string) => mountExtrusion(map, { id, type: 'fill-extrusion', source: 'blocks' }, 'code'),
      dropStyle: () => {
        style = false
        sources.clear()
        layers.clear()
      },
      replaceStyle: () => {
        style = true
      },
    }
  }

  it('promotes the chosen ID and keeps a shared source until both layers release it', () => {
    const f = fixture()
    const a = f.mount('plan')
    const b = f.mount('proposals')
    const data: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }
    updateGeoJsonSource(f.map, 'blocks', data)
    updateGeoJsonSource(f.map, 'blocks', data)
    expect(f.addSource).toHaveBeenCalledOnce()
    expect(f.addSource).toHaveBeenCalledWith('blocks', expect.objectContaining({ promoteId: 'code' }))
    expect(f.setData).toHaveBeenCalledOnce()
    a()
    expect(f.getLayer('plan')).toBe(false)
    expect(f.getLayer('proposals')).toBe(true)
    expect(f.removeSource).not.toHaveBeenCalled()
    b()
    expect(f.removeSource).toHaveBeenCalledWith('blocks')
  })

  it('tolerates a destroyed style and repopulates data after replacement', () => {
    const f = fixture()
    const release = f.mount('plan')
    const url = 'footprints.geojson'
    updateGeoJsonSource(f.map, 'blocks', url)
    f.dropStyle()
    release()
    expect(f.removeSource).not.toHaveBeenCalled()
    f.replaceStyle()
    const next = f.mount('plan')
    updateGeoJsonSource(f.map, 'blocks', url)
    expect(f.setData).toHaveBeenCalledTimes(2)
    next()
    expect(f.removeSource).toHaveBeenCalledOnce()
  })
})
