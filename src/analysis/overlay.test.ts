import type { Feature, Geometry, MultiLineString, Polygon, Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { planarArea } from '../editing/geometry.js'
import {
  clipLayer,
  DEGREE_RESOLUTION,
  dissolveLayer,
  eraseLayer,
  identityLayers,
  intersectLayers,
  unionLayers,
  updateLayer,
  type OverlayLayer,
  type OverlayResult,
} from './overlay.js'

const box = (x: number, y: number, w: number, h: number): Polygon => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
      [x, y],
    ],
  ],
})
const layer = (name: string, ...rows: [Geometry | null, Record<string, unknown>][]): OverlayLayer => ({
  name,
  features: rows.map(([geometry, properties]) => ({ type: 'Feature', geometry, properties }) as Feature),
})
const rows = (r: OverlayResult) => r.collection.features.map((f) => f.properties)
const areas = (r: OverlayResult) => r.collection.features.map((f) => Math.round(planarArea(f.geometry as Polygon)))
const total = (r: OverlayResult) => r.collection.features.reduce((sum, f) => sum + planarArea(f.geometry as Polygon), 0)

const blocks = layer('Blocks', [box(0, 0, 10, 10), { NAME: 'A', HA: 1 }], [box(20, 0, 10, 10), { NAME: 'B', HA: 2 }])
const reserves = layer('Reserves', [box(5, 0, 10, 10), { name: 'R1' }], [box(100, 100, 5, 5), { name: 'R2' }])

describe('layer overlays', () => {
  it('clips to the mask and keeps only the input attributes', () => {
    const r = clipLayer(blocks, reserves)
    expect(areas(r)).toEqual([50])
    expect(rows(r)).toEqual([{ NAME: 'A', HA: 1 }])
  })

  it('does not split a feature between two mask polygons, or count their overlap twice', () => {
    const mask = layer('M', [box(0, 0, 4, 10), {}], [box(3, 0, 4, 10), {}])
    expect(areas(clipLayer(blocks, mask))).toEqual([70])
    expect(areas(intersectLayers(blocks, mask))).toEqual([40, 40])
  })

  it('intersects with both layers’ attributes, renaming a repeated field as ArcGIS does', () => {
    const r = intersectLayers(blocks, reserves)
    expect(areas(r)).toEqual([50])
    expect(rows(r)).toEqual([{ FID_Blocks: 1, NAME: 'A', HA: 1, FID_Reserves: 1, name_1: 'R1' }])
    expect(rows(intersectLayers(blocks, reserves, { attributes: 'only-fid' }))).toEqual([
      { FID_Blocks: 1, FID_Reserves: 1 },
    ])
    expect(rows(intersectLayers(blocks, reserves, { attributes: 'no-fid' }))).toEqual([
      { NAME: 'A', HA: 1, name_1: 'R1' },
    ])
  })

  it('erases, and drops what is wholly covered', () => {
    expect(areas(eraseLayer(blocks, reserves))).toEqual([50, 100])
    expect(areas(eraseLayer(blocks, layer('All', [box(-5, -5, 20, 20), {}])))).toEqual([100])
  })

  it('keeps the outside pieces of an identity with -1 and empty fields', () => {
    const r = identityLayers(blocks, reserves)
    expect(areas(r)).toEqual([50, 50, 100])
    expect(rows(r)[1]).toEqual({ FID_Blocks: 1, NAME: 'A', HA: 1, FID_Reserves: -1, name_1: null })
  })

  it('unions both ways', () => {
    const r = unionLayers(blocks, reserves)
    expect(areas(r)).toEqual([50, 50, 100, 50, 25])
    expect(rows(r)[4]).toEqual({ FID_Blocks: -1, NAME: null, HA: null, FID_Reserves: 2, name_1: 'R2' })
  })

  it('updates, matching fields by name whatever their case', () => {
    const r = updateLayer(blocks, reserves)
    expect(areas(r)).toEqual([50, 100, 100, 25])
    expect(rows(r)[2]).toEqual({ NAME: 'R1', HA: null })
  })

  it('takes lines and points as input, and gives the lower dimension', () => {
    const line: Geometry = {
      type: 'LineString',
      coordinates: [
        [-5, 5],
        [25, 5],
      ],
    }
    const roads = layer('Roads', [line, { id: 'r' }])
    expect(intersectLayers(blocks, roads).collection.features.map((f) => f.geometry.type)).toEqual([
      'LineString',
      'LineString',
    ])
    const left = eraseLayer(roads, blocks).collection.features
    expect(left).toHaveLength(1)
    expect(left[0].geometry.type).toBe('MultiLineString')
    const points = layer(
      'Plots',
      [{ type: 'Point', coordinates: [6, 5] }, { plot: 1 }],
      [{ type: 'Point', coordinates: [60, 5] }, { plot: 2 }],
    )
    expect(rows(identityLayers(points, blocks)).map((p) => [p.plot, p.NAME])).toEqual([
      [1, 'A'],
      [2, null],
    ])
    expect(() => unionLayers(blocks, points)).toThrow('Union needs polygons in Plots.')
  })

  it('leaves out polygons that only touch', () => {
    expect(intersectLayers(blocks, layer('Next', [box(10, 0, 5, 5), {}])).collection.features).toEqual([])
  })

  it('keeps both halves of a bow tie and says it was repaired', () => {
    const tie: Position[] = [
      [0, 0],
      [10, 10],
      [10, 0],
      [0, 10],
      [0, 0],
    ]
    const r = clipLayer(
      layer('Ties', [{ type: 'Polygon', coordinates: [tie] }, {}]),
      layer('M', [box(-1, -1, 20, 20), {}]),
    )
    expect(total(r)).toBeCloseTo(50, 6)
    expect(r.repaired).toEqual([{ layer: 'Ties', id: 1 }])
  })

  it('names the features it leaves out', () => {
    const r = eraseLayer(layer('In', [null, {}], [box(0, 0, 1e-5, 1e-5), {}], [box(0, 0, NaN, 1), {}]), reserves)
    expect(r.collection.features).toEqual([])
    expect(r.skipped.map((s) => s.id)).toEqual([1, 2, 3])
  })

  it('works in degrees on the finer grid', () => {
    const small = layer('S', [box(-123, 54, 1e-5, 1e-5), {}])
    const half = layer('H', [box(-123, 54, 5e-6, 1e-5), {}])
    expect(total(eraseLayer(small, half, { resolution: DEGREE_RESOLUTION })) / 5e-11).toBeCloseTo(1, 3)
  })

  it('accounts for every square metre when many ragged shapes overlap', () => {
    // Star shapes with vertices close to one another: the case that breaks naive overlays.
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const star = (): Polygon => {
      const x = 1_200_000 + random() * 900,
        y = 900_000 + random() * 900
      const ring: Position[] = Array.from({ length: 60 }, (_, i) => {
        const angle = (i / 60) * 2 * Math.PI,
          r = 60 + random() * 60
        return [x + r * Math.cos(angle), y + r * Math.sin(angle)]
      })
      return { type: 'Polygon', coordinates: [[...ring, ring[0]]] }
    }
    const apart = (name: string) => {
      const joined = dissolveLayer(
        layer(name, ...Array.from({ length: 30 }, () => [star(), {}] as [Polygon, object])),
        {
          multipart: false,
        },
      )
      return { name, features: joined.collection.features }
    }
    const a = apart('A'),
      b = apart('B')
    const sum = (l: OverlayLayer) => l.features.reduce((s, f) => s + planarArea(f.geometry as Polygon), 0)
    const shared = total(intersectLayers(a, b))
    expect(shared).toBeGreaterThan(1000)
    expect(total(clipLayer(a, b))).toBeCloseTo(shared, 0)
    expect(total(eraseLayer(a, b))).toBeCloseTo(sum(a) - shared, 0)
    expect(total(identityLayers(a, b))).toBeCloseTo(sum(a), 0)
    expect(total(unionLayers(a, b))).toBeCloseTo(sum(a) + sum(b) - shared, 0)
  })
})

describe('dissolve', () => {
  const stands = layer(
    'Stands',
    [box(0, 0, 10, 10), { SP: 'PL', HA: 1 }],
    [box(10, 0, 10, 10), { SP: 'PL', HA: 3 }],
    [box(50, 0, 10, 10), { SP: 'PL', HA: null }],
    [box(20, 0, 10, 10), { SP: 'SX', HA: 5 }],
  )
  it('joins by field and works out statistics without the empty values', () => {
    const r = dissolveLayer(stands, {
      fields: ['SP'],
      statistics: [
        { field: 'HA', kind: 'sum' },
        { field: 'HA', kind: 'mean' },
        { field: 'HA', kind: 'count' },
      ],
    })
    expect(rows(r)).toEqual([
      { SP: 'PL', SUM_HA: 4, MEAN_HA: 2, COUNT_HA: 2 },
      { SP: 'SX', SUM_HA: 5, MEAN_HA: 5, COUNT_HA: 1 },
    ])
    expect(areas(r)).toEqual([300, 100])
  })
  it('joins lines too', () => {
    const line = (...coordinates: Position[]): Geometry => ({ type: 'LineString', coordinates })
    const r = dissolveLayer(layer('Roads', [line([0, 0], [10, 0]), {}], [line([5, 0], [20, 0]), {}]))
    expect(r.collection.features).toHaveLength(1)
    const parts = (r.collection.features[0].geometry as MultiLineString).coordinates
    expect(parts.reduce((sum, [a, b]) => sum + Math.abs(b[0] - a[0]), 0)).toBe(20)
  })
  it('joins everything without fields, and can give each part its own feature', () => {
    expect(areas(dissolveLayer(stands))).toEqual([400])
    expect(areas(dissolveLayer(stands, { multipart: false })).sort()).toEqual([100, 300])
    expect(() => dissolveLayer(stands, { fields: ['X'] })).toThrow('Stands has no field X.')
  })
})

it('leaves clean decimals on the degree grid', () => {
  const box = (w: number, s: number, e: number, n: number) => ({
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'Polygon' as const, coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }, // prettier-ignore
  })
  const { collection } = intersectLayers(
    { name: 'A', features: [box(-118.19, 33.9812, -118.1735, 33.99)] },
    { name: 'B', features: [box(-118.1768, 33.97, -118.16, 33.9842)] },
    { resolution: DEGREE_RESOLUTION },
  )
  const corners = (collection.features[0].geometry as GeoJSON.Polygon).coordinates[0].flat()
  expect([...new Set(corners)].sort((a, b) => a - b)).toEqual([-118.1768, -118.1735, 33.9812, 33.9842])
})
