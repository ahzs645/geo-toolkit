import { expect, it } from 'vitest'
import type { Feature, Geometry } from 'geojson'
import { summarizeWithin, type SummarizeOptions } from './summarize.js'
import { isAreaUnit, isLinearUnit, unitKeyword } from './units.js'

const feature = (id: number, geometry: Geometry, properties: Record<string, unknown> = {}): Feature => ({
  type: 'Feature',
  id,
  geometry,
  properties,
})
const square = (x: number, y: number, size: number): Geometry => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, y],
      [x + size, y],
      [x + size, y + size],
      [x, y + size],
      [x, y],
    ],
  ],
})
const line = (...coordinates: number[][]): Geometry => ({ type: 'LineString', coordinates })
const point = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] })
it('Summarize Within counts, measures and shares out what is inside', () => {
  const zones = {
    name: 'Zones',
    features: [
      feature(1, square(0, 0, 100), { ZONE: 'a' }),
      feature(2, square(100, 0, 100), { ZONE: 'b' }),
      feature(3, square(900, 0, 100), { ZONE: 'c' }),
    ],
  }
  const within = (features: Feature[], change: Partial<SummarizeOptions>) =>
    summarizeWithin(zones, { name: 'Items', features }, { coordinates: 'metres', ...change }).collection.features.map(
      (f) => f.properties,
    )
  // A stand of 0.8 ha: a quarter in a, three quarters in b... and one wholly in b.
  const stands = [
    feature(
      1,
      {
        type: 'Polygon',
        coordinates: [
          [
            [75, 0],
            [175, 0],
            [175, 80],
            [75, 80],
            [75, 0],
          ],
        ],
      },
      { VOL: 400 },
    ),
    feature(2, square(180, 80, 10), { VOL: 10 }),
  ]
  const sums = [
    { field: 'VOL', statistic: 'sum' },
    { field: 'VOL', statistic: 'mean' },
    { field: 'VOL', statistic: 'min' },
  ] as const
  const rows = within(stands, { unit: 'Hectares', fields: [...sums] })
  expect(rows).toHaveLength(3)
  expect(rows[0]).toMatchObject({ ZONE: 'a', Polygon_Count: 1, sum_VOL: 100, mean_VOL: 400, min_VOL: 400 })
  expect(rows[0].sum_Area_HECTARES).toBeCloseTo(0.2, 9)
  expect(rows[1]).toMatchObject({ ZONE: 'b', Polygon_Count: 2, sum_VOL: 310, min_VOL: 10 })
  expect(rows[1].sum_Area_HECTARES).toBeCloseTo(0.61, 9)
  // (400 x 0.75 + 10 x 1) / 1.75
  expect(rows[1].mean_VOL).toBeCloseTo(310 / 1.75, 9)
  expect(rows[2]).toEqual({
    ZONE: 'c',
    Polygon_Count: 0,
    sum_Area_HECTARES: 0,
    sum_VOL: null,
    mean_VOL: null,
    min_VOL: null,
  })
  expect(within(stands, { keepAll: false, unit: 'Hectares' }).map((r) => r.ZONE)).toEqual(['a', 'b'])

  const roads = within([feature(1, line([50, 50], [250, 50]))], { unit: 'Kilometers' })
  expect(roads.map((r) => r.sum_Length_KILOMETERS)).toEqual([0.05, 0.1, 0])
  expect(roads.map((r) => r.Polyline_Count)).toEqual([1, 1, 0])
  const plots = within([feature(1, point(10, 10)), feature(2, point(20, 20)), feature(3, point(150, 10))], {
    unit: 'Hectares',
  })
  expect(plots).toEqual([
    { ZONE: 'a', Point_Count: 2 },
    { ZONE: 'b', Point_Count: 1 },
    { ZONE: 'c', Point_Count: 0 },
  ])
})

it('knows units by their names only', () => {
  expect(['Hectares', 'Feet', 'toString', 3].map(isAreaUnit)).toEqual([true, false, false, false])
  expect(['Feet', 'Hectares', 'constructor'].map(isLinearUnit)).toEqual([true, false, false])
  expect(unitKeyword('Square kilometers')).toBe('SQUAREKILOMETERS')
})
