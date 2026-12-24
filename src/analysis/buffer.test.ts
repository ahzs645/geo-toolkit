import { expect, it } from 'vitest'
import type { Feature, Geometry } from 'geojson'
import { geodesicDistance, type LngLat } from '../calculations/geodesic.js'
import { bufferLayer, type BufferOptions } from './buffer.js'
import { linearUnits } from './units.js'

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
/** The shoelace formula, on the plane. */
function areaOf(geometry: Geometry): number {
  const ring = (r: number[][]) =>
    Math.abs(r.slice(1).reduce((sum, [x, y], i) => sum + r[i][0] * y - x * r[i][1], 0)) / 2
  const polygon = ([outer, ...holes]: number[][][]) => ring(outer) - holes.reduce((sum, hole) => sum + ring(hole), 0)
  if (geometry.type === 'Polygon') return polygon(geometry.coordinates)
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.reduce((sum, p) => sum + polygon(p), 0)
  throw Error(geometry.type)
}
const run = (features: Feature[], options: Partial<BufferOptions> & { metres: number }) =>
  bufferLayer({ name: 'Input', features }, { coordinates: 'metres', ...options })
/** Within the 0.05% that a circle of straight pieces has less than a round one. */
function about(got: number, wanted: number) {
  expect(got).toBeLessThanOrEqual(wanted * (1 + 1e-9))
  expect(got).toBeGreaterThan(wanted * 0.9995)
}

it('Buffers have the area geometry gives: πr² round points, length x 2r beside lines, perimeter x r round squares', () => {
  const [spring, creek, block] = [
    feature(4, point(0, 0), { NAME: 'spring' }),
    feature(7, line([1000, 0], [1500, 0])),
    feature(9, square(3000, 0, 200)),
  ].map((f) => run([f], { metres: 100 }).collection.features[0])
  about(areaOf(spring.geometry), Math.PI * 100 ** 2)
  about(areaOf(creek.geometry), 500 * 200 + Math.PI * 100 ** 2)
  about(areaOf(block.geometry), 200 ** 2 + 800 * 100 + Math.PI * 100 ** 2)
  expect(spring.properties).toEqual({ NAME: 'spring', BUFF_DIST: 100, ORIG_FID: 4 })

  // Two circles of 100 m whose centres are 100 m apart share 2r² acos(1/2) - (100/2) sqrt(4r² - 100²).
  const lens = 2 * 100 ** 2 * Math.acos(0.5) - 50 * Math.sqrt(4 * 100 ** 2 - 100 ** 2)
  const pair = [feature(1, point(0, 0)), feature(2, point(100, 0))]
  expect(run(pair, { metres: 100 }).collection.features).toHaveLength(2)
  const joined = run(pair, { metres: 100, dissolve: true }).collection.features
  expect(joined).toHaveLength(1)
  about(areaOf(joined[0].geometry), 2 * Math.PI * 100 ** 2 - lens)
  expect(joined[0].properties).toEqual({})

  // Shrunk by 60 m a 200 m square is one of 80 m; one of 100 m is gone.
  const shrunk = run([feature(1, square(0, 0, 200)), feature(2, square(500, 0, 100))], { metres: -60 })
  expect(shrunk.collection.features.map((f) => areaOf(f.geometry))).toEqual([6400])
  expect(shrunk.lost).toBe(1)
})

it('Buffers of longitude and latitude reach the same distance on the ground in every direction', () => {
  for (const at of [
    [-118.18, 33.98],
    [25, 68],
    [179.9999, -17],
  ] as LngLat[]) {
    const [circle] = run([feature(1, point(...at))], { metres: 500 * linearUnits.Feet, coordinates: 'degrees' })
      .collection.features
    const ring = (circle.geometry as { coordinates: number[][][] }).coordinates[0]
    expect(ring.length).toBe(129)
    // Vincenty's formula knows nothing of the projection the buffer was drawn on.
    for (const [lng, lat] of ring) expect(Math.abs(geodesicDistance(at, [lng, lat]) - 152.4)).toBeLessThan(0.01)
    expect(Math.max(...ring.map(([lng]) => Math.abs(lng - at[0])))).toBeLessThan(0.01)
  }
})

it('keeps the columns of a layer that already has buffer columns, and refuses no distance', () => {
  const [again] = run([feature(1, point(0, 0), { BUFF_DIST: 5, orig_fid: 'x' })], { metres: 10 }).collection.features
  expect(again.properties).toEqual({ BUFF_DIST: 5, orig_fid: 'x', BUFF_DIST_1: 10, ORIG_FID_1: 1 })
  expect(() => run([feature(1, point(0, 0))], { metres: 0 })).toThrow('distance')
})
