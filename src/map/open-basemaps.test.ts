import { describe, expect, it, vi } from 'vitest'
import type { StyleSpecification } from 'maplibre-gl'
import { glyphUrls } from './map-glyphs'
import {
  loadOpenBasemap,
  nearestOpenBasemap,
  OPEN_BASEMAPS,
  openBasemapLayers,
  openBasemapStyleUrl,
} from './open-basemaps'

const style = {
  version: 8,
  sprite: 'https://tiles.example/sprite',
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.example/planet' }, unused: { type: 'vector' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#eee' } },
    {
      id: 'wetland',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landcover',
      paint: { 'fill-pattern': 'reeds' },
    },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': '#00f' } },
    { id: 'road_primary', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation' },
    { id: 'building-3d', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building' },
    { id: 'border', type: 'line', source: 'openmaptiles', 'source-layer': 'boundary' },
    {
      id: 'city',
      type: 'symbol',
      source: 'openmaptiles',
      'source-layer': 'place',
      layout: { 'icon-image': ['step', ['zoom'], 'dot', 9, ''], 'text-field': ['get', 'name'] },
    },
    {
      id: 'shield',
      type: 'symbol',
      source: 'openmaptiles',
      'source-layer': 'poi',
      layout: { 'icon-image': ['get', 'class'] },
    },
  ],
} as unknown as StyleSpecification
const ids = (layers: { id: string }[]) => layers.map((l) => l.id)

describe('open basemaps', () => {
  it('names the nearest one for the basemaps of ArcGIS Pro', () => {
    const pairs: [string, string | null][] = [
      ['Topographic', 'topographic'],
      ['World_Topo_Map', 'topographic'],
      ['Light Gray Canvas', 'light-gray'],
      ['World Light Gray Reference', 'light-gray'],
      ['Dark Gray Canvas', 'dark-gray'],
      ['Imagery', 'imagery'],
      ['World_Imagery', 'imagery'],
      ['Imagery Hybrid', 'imagery-hybrid'],
      ['Imagery with Labels', 'imagery-hybrid'],
      ['Streets', 'streets'],
      ['Streets (Night)', 'streets-night'],
      ['World Navigation Map', 'streets'],
      ['OpenStreetMap', 'streets'],
      ['Terrain with Labels', 'terrain'],
      ['World Terrain Base', 'terrain'],
      ['World Hillshade', 'terrain'],
      ['Oceans', 'terrain'],
      ['Parcels', null],
      ['None', null],
    ]
    for (const [name, id] of pairs) expect([name, nearestOpenBasemap(name)]).toEqual([name, id])
    for (const { name, id } of OPEN_BASEMAPS) expect(nearestOpenBasemap(name)).toBe(id)
  })

  it('splits a canvas into its base and its place names, with ids and images of its own', () => {
    const { base, reference, sources, sprite } = openBasemapLayers('light-gray', style, 'b1')
    expect(ids(base)).toEqual(['b1-background', 'b1-wetland', 'b1-water', 'b1-road_primary', 'b1-border'])
    expect(ids(reference)).toEqual(['b1-city', 'b1-shield'])
    expect(Object.keys(sources)).toEqual(['b1-openmaptiles'])
    expect(sprite).toEqual({ id: 'b1', url: 'https://tiles.example/sprite' })
    expect(base[1].paint).toEqual({ 'fill-pattern': 'b1:reeds' })
    expect(reference.map((l) => (l.layout as Record<string, unknown>)['icon-image'])).toEqual([
      ['step', ['zoom'], 'b1:dot', 9, ''],
      ['concat', 'b1:', ['get', 'class']],
    ])
  })

  it('puts the relief of a topographic map under its water and roads', () => {
    const { base, reference, sources } = openBasemapLayers('topographic', style, 't')
    expect(ids(base).slice(0, 4)).toEqual(['t-background', 't-wetland', 't-hillshade', 't-water'])
    expect(reference).toEqual([])
    expect(sources['t-elevation']).toMatchObject({ type: 'raster-dem', encoding: 'terrarium' })
  })

  it('draws roads, borders and names over imagery', () => {
    expect(ids(openBasemapLayers('imagery-hybrid', style, 'i').reference)).toEqual([
      'i-road_primary',
      'i-border',
      'i-city',
    ])
    expect(openBasemapStyleUrl('imagery')).toBeNull()
  })

  it('asks for a style once, and again after it failed, with nothing but its address', async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ok: true, json: () => Promise.resolve(style) })
    await expect(loadOpenBasemap('dark-gray', 'a', get)).rejects.toThrow('offline')
    await loadOpenBasemap('dark-gray', 'a', get)
    await loadOpenBasemap('dark-gray', 'b', get)
    expect(get.mock.calls).toEqual([
      ['https://tiles.openfreemap.org/styles/dark'],
      ['https://tiles.openfreemap.org/styles/dark'],
    ])
  })

  it('reads letters from the first place that has them', () => {
    const places = [
      { url: '/fonts/{fontstack}/{range}.pbf', ranges: ['0-255'], fonts: ['Noto Sans Regular'] },
      { url: 'https://far.example/{fontstack}/{range}.pbf' },
    ]
    expect(glyphUrls(places, 'Noto Sans Regular', '0-255')).toEqual([
      '/fonts/Noto%20Sans%20Regular/0-255.pbf',
      'https://far.example/Noto%20Sans%20Regular/0-255.pbf',
    ])
    expect(glyphUrls(places, 'Noto Sans Italic', '0-255')).toEqual([
      'https://far.example/Noto%20Sans%20Italic/0-255.pbf',
    ])
    expect(glyphUrls(places, 'Noto Sans Regular', '1024-1279')).toHaveLength(1)
  })
})
