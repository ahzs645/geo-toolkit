import type { Feature, Geometry, Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { trueNorthAt } from '../bc-albers'
import { cruiseGrid, cruiseLine } from './cruise'

const [X, Y] = [1_200_000, 1_000_000]
const box = (x: number, y: number, w: number, h: number, TYPE_ID: string): Feature<Geometry> => ({
  type: 'Feature',
  properties: { TYPE_ID },
  geometry: { type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]].map(([a, b]) => [X + a, Y + b])] },
}) // prettier-ignore
const line = (...parts: Position[][]): Feature<Geometry> => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'MultiLineString', coordinates: parts.map((p) => p.map(([x, y]) => [X + x, Y + y])) },
})
const at = (f: Feature<Geometry>) => {
  const [x, y] = (f.geometry as GeoJSON.Point).coordinates
  return [x - X, y - Y]
}

describe('plots on a grid', () => {
  it('starts at the south-west corner and numbers northward, then eastward', () => {
    const grid = cruiseGrid([box(0, 0, 200, 100, 'A')], { typeField: 'TYPE_ID', spacing: [100, 100], edge: 0 })
    expect(grid.origin).toEqual([X, Y])
    expect(grid.plots.map(at)).toEqual([[0, 0], [100, 0], [200, 0], [0, 100], [100, 100], [200, 100]]) // prettier-ignore
    expect(grid.plots.map((p) => p.properties.PLOT_ID)).toEqual([1, 2, 3, 4, 5, 6])
    expect(grid.types).toEqual([{ type: 'A', hectares: 2, plots: 6, spacing: [100, 100], short: false }])
  })

  it('takes plots a little outside a type, but never from another type', () => {
    // The column at 100 is 4 m outside A and in B; the row at 100 is 4 m outside both.
    const types = [box(0, 0, 96, 96, 'A'), box(97, 0, 90, 96, 'B')]
    const plots = cruiseGrid(types, { typeField: 'TYPE_ID', spacing: [50, 50] }).plots
    const of = (type: string) => plots.filter((p) => p.properties.TYPE === type).map(at)
    expect(of('A')).toEqual([[0, 0], [50, 0], [0, 50], [50, 50], [0, 100], [50, 100]]) // prettier-ignore
    expect(of('B')).toEqual([[100, 0], [150, 0], [100, 50], [150, 50], [100, 100], [150, 100]]) // prettier-ignore
    expect(plots.find((p) => at(p)[1] === 100)!.properties.OUTSIDE_M).toBe(4)
  })

  it('brings the spacing in for a type with too few plots, and only for that type', () => {
    const types = [box(0, 0, 400, 400, 'Big'), box(430, 430, 40, 40, 'Small')]
    const grid = cruiseGrid(types, { typeField: 'TYPE_ID', spacing: [100, 100] })
    const small = grid.types.find((t) => t.type === 'Small')!
    // At 100 m the nearest lines are at 400 and 500; at 90 m the fifth is at 450.
    expect(small).toMatchObject({ plots: 1, spacing: [90, 90], short: false })
    expect(grid.types[0].spacing).toEqual([100, 100])
  })

  it('stops and says so when a sliver cannot get enough plots', () => {
    const types = [box(0, 0, 100, 100, 'A'), box(105.5, 1, 1, 7, 'Sliver')]
    const { types: out } = cruiseGrid(types, { typeField: 'TYPE_ID', spacing: [100, 100], edge: 0 })
    expect(out[1]).toMatchObject({ plots: 0, short: true, spacing: [10, 10] })
  })

  it('counts the area of all of a type’s polygons together', () => {
    const types = [box(0, 0, 90, 90, 'A'), box(300, 0, 90, 90, 'A')]
    const [type] = cruiseGrid(types, { typeField: 'TYPE_ID', spacing: [200, 200] }).types
    // 1.62 ha needs two plots; each half alone would have settled for one.
    expect(type.hectares).toBeCloseTo(1.62, 9)
    expect(type.plots).toBeGreaterThanOrEqual(2)
  })

  it('turns the grid to true north', () => {
    const north = trueNorthAt(X, Y)
    const { plots } = cruiseGrid([box(0, 0, 500, 500, 'A')], { spacing: [100, 100], north })
    const column = plots.map(at)
    // Some pair of plots 100 m apart lies along true north.
    const steps = column.flatMap(([x, y]) => column.map(([u, v]) => [u - x, v - y])).filter(([u, v]) => Math.abs(Math.hypot(u, v) - 100) < 0.01 && v > 50) // prettier-ignore
    expect(steps.length).toBeGreaterThan(5)
    for (const [u, v] of steps) expect((Math.atan2(u, v) * 180) / Math.PI).toBeCloseTo(north, 2)
  })

  it('refuses a spacing of nothing', () => {
    expect(() => cruiseGrid([box(0, 0, 9, 9, 'A')], { spacing: [0, 50] })).toThrow('10 m or more')
    expect(() => cruiseGrid([line([[0, 0], [1, 1]])], { spacing: [50, 50] })).toThrow('polygons') // prettier-ignore
  })
})

describe('plots along a line', () => {
  it('spreads two a hectare from half a spacing in to the end, without doubling up', () => {
    // 1,000 m by 100 m and two half circles of 50 m: 10.78 ha, so 22 plots.
    const { plots, lines } = cruiseLine([line([[0, 0], [600, 0]], [[600, 0], [1000, 0]])], { distance: 50 }) // prettier-ignore
    expect(lines[0]).toMatchObject({ length: 1000, plots: 22 })
    expect(lines[0].hectares).toBeCloseTo(10.785, 1)
    const along = plots.map((p) => p.properties.DISTANCE as number)
    expect(along[0]).toBeCloseTo(1000 / 21.5 / 2, 2)
    expect(along[21]).toBe(1000)
    for (let i = 1; i < 22; i++) expect(along[i] - along[i - 1]).toBeCloseTo(1000 / 21.5, 2)
    plots.forEach((p, i) => expect(at(p)[0]).toBeCloseTo(along[i], 6))
  })

  it('puts a single plot in the middle and starts again on each line', () => {
    const { plots } = cruiseLine([line([[0, 0], [20, 0]]), line([[0, 50], [0, 90]])], { distance: 10 }) // prettier-ignore
    expect(plots.map((p) => [...at(p), p.properties.PLOT_ID])).toEqual([[10, 0, 1], [0, 70, 1]]) // prettier-ignore
  })
})

it('true north is north on BC Albers’ central meridian and leans either side of it', () => {
  expect(trueNorthAt(1_000_000, 1_000_000)).toBeCloseTo(0, 6)
  // The cone constant is 0.8 or so: 4° of longitude east turns north about 3.3° to the west.
  expect(trueNorthAt(1_250_000, 1_000_000)).toBeLessThan(-2)
  expect(trueNorthAt(750_000, 1_000_000)).toBeGreaterThan(2)
})
