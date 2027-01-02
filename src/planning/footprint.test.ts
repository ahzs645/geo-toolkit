import { describe, expect, it } from 'vitest'
import { footprintPlan, sectionSpans, transformFootprint } from './footprint.js'
import { siteRectangle } from './site.js'

const box = (west: number, south: number, east: number, north: number) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
]

describe('footprint plans', () => {
  it('relocates and rotates about the box centre in metres, independent of latitude', () => {
    const polygon = siteRectangle([1, 0], 40, 20)
    const before = structuredClone(polygon)
    const plan = footprintPlan(transformFootprint(polygon, 90, [-120, 62]))
    expect(polygon).toEqual(before)
    expect(plan.origin).toEqual([-120, 62])
    expect(plan.width).toBeCloseTo(20, 6)
    expect(plan.depth).toBeCloseTo(40, 6)
    // The south-west corner rotates to the north-west.
    expect(plan.polygons[0][0][0][0]).toBeCloseTo(-10, 6)
    expect(plan.polygons[0][0][0][1]).toBeCloseTo(20, 6)
    expect(plan.polygons[0][0][0]).toEqual(plan.polygons[0][0][4])
  })

  it('keeps every ring, part and additional ordinate through a move and its inverse', () => {
    const shape: GeoJSON.MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        [box(0, 0, 0.01, 0.01), box(0.002, 0.002, 0.008, 0.008).reverse()],
        [box(0.02, 0, 0.03, 0.01).map((point) => [...point, 42])],
      ],
    }
    const moved = transformFootprint(shape, 0, [10, 25])
    expect(moved.type).toBe('MultiPolygon')
    const result = transformFootprint(moved, 0, footprintPlan(shape).origin)
    expect(result.coordinates.flat(3)).toEqual(shape.coordinates.flat(3).map((value) => expect.closeTo(value, 8)))
  })

  it('rejects empty, wrapping or non-finite transforms', () => {
    expect(() => footprintPlan({ type: 'Polygon', coordinates: [] })).toThrow(RangeError)
    expect(() => footprintPlan({ type: 'Polygon', coordinates: [box(-179, 2, 179, 3)] })).toThrow(RangeError)
    expect(() => transformFootprint(siteRectangle([1, 2], 10, 5), NaN)).toThrow(RangeError)
  })
})

describe('east-west sections', () => {
  it('outputs sorted, independent spans with courtyard gaps, regardless of winding', () => {
    const polygons = [[box(6, 0, 8, 4)], [box(0, 0, 4, 4), box(1, 1, 3, 3)]]
    expect(sectionSpans(polygons, 2)).toEqual([
      [0, 1],
      [3, 4],
      [6, 8],
    ])
    expect(sectionSpans(polygons, 0)).toEqual([
      [0, 4],
      [6, 8],
    ])
    expect(sectionSpans(polygons, 4)).toEqual([])
    expect(() => sectionSpans(polygons, NaN)).toThrow(RangeError)
  })

  it('counts a shared vertex once, ignores tangencies, and interpolates sloped walls', () => {
    const diamond = [
      [
        [
          [0, 0],
          [2, -2],
          [4, 0],
          [2, 2],
          [0, 0],
        ],
      ],
    ]
    expect(sectionSpans(diamond, 0)).toEqual([[0, 4]])
    expect(sectionSpans(diamond, -2)).toEqual([])
    expect(sectionSpans(diamond, 1)).toEqual([[1, 3]])
  })
})
