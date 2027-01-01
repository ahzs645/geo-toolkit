import { describe, expect, it } from 'vitest'
import {
  metersPerDegree,
  pointInPolygon,
  polygonAreaMeters,
  polygonBounds,
  polygonEdgesIntersect,
  polygonInteriorPoint,
  polygonInteriorsMayOverlap,
  polygonParts,
} from './index.js'

const ring = (x: number, y: number, size: number) => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y],
]

describe('local polygon geometry', () => {
  it('uses the mean-radius local scale and subtracts holes independently of winding', () => {
    expect(metersPerDegree(60).lat).toBeCloseTo(111195.08023353292, 8)
    expect(metersPerDegree(60).lng).toBeCloseTo(55597.540116766475, 8)
    const shape: GeoJSON.Polygon = { type: 'Polygon', coordinates: [ring(110, 60, 0.01), ring(110.002, 60.002, 0.006)] }
    expect(polygonBounds(shape)).toEqual([110, 60, 110.01, 60.01])
    expect(polygonAreaMeters(shape)).toBeCloseTo(395599.2624270999, 6)
    shape.coordinates[1].reverse()
    expect(polygonAreaMeters(shape)).toBeCloseTo(395599.2624270999, 6)
    expect(pointInPolygon(shape, 110.005, 60.005)).toBe(false)
    const point = polygonInteriorPoint(shape)!
    expect(pointInPolygon(shape, point.lng, point.lat)).toBe(true)
    expect(point.lng).toBeCloseTo(110.005)
    expect(point.lat).toBeCloseTo(60.001)
  })

  it('retains small areas at a large geographic origin', () => {
    const small: GeoJSON.Polygon = { type: 'Polygon', coordinates: [ring(110, 60, 1e-7)] }
    expect(polygonAreaMeters(small)).toBeCloseTo(0.00006182172629947701, 14)
  })

  it('uses a common reference latitude to sum unequal pieces of a study at the same scale', () => {
    const a = [0, 84.8],
      b = [0.2, 84.8],
      c = [0, 85],
      d = [0.1, 84.9],
      e = [0, 84.9]
    const whole: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[a, b, c, a]] }
    const south: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[a, b, d, e, a]] }
    const north: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[e, d, c, e]] }
    expect(polygonAreaMeters(south) + polygonAreaMeters(north)).toBeGreaterThan(polygonAreaMeters(whole))
    expect(polygonAreaMeters(south, 84.9) + polygonAreaMeters(north, 84.9)).toBeCloseTo(polygonAreaMeters(whole), 4)
    expect(polygonAreaMeters(whole, 0)).toBeCloseTo(0.02 * metersPerDegree(0).lat ** 2, 4)
    for (const latitude of [NaN, Infinity, 85.01, -85.01]) {
      expect(() => polygonAreaMeters(whole, latitude)).toThrow(/reference latitude/)
    }
  })

  it('respects disjoint parts and the half-open boundary rule', () => {
    const shape: GeoJSON.MultiPolygon = { type: 'MultiPolygon', coordinates: [[ring(0, 0, 1)], [ring(4, 0, 2)]] }
    expect(polygonParts(shape)).toHaveLength(2)
    expect(polygonBounds(shape)).toEqual([0, 0, 6, 2])
    expect(pointInPolygon(shape, 0, 0.5)).toBe(true)
    expect(pointInPolygon(shape, 1, 0.5)).toBe(false)
    expect(pointInPolygon(shape, 3, 0.5)).toBe(false)
    expect(pointInPolygon(shape, 5, 1)).toBe(true)
    expect(polygonInteriorPoint(shape)).toEqual({ lng: 5, lat: 1 })
  })

  it('preserves the empty and degenerate geometry conventions', () => {
    const empty: GeoJSON.Polygon = { type: 'Polygon', coordinates: [] }
    expect(polygonAreaMeters(empty)).toBe(0)
    expect(polygonInteriorPoint(empty)).toBeNull()
    expect(pointInPolygon(empty, 0, 0)).toBe(false)
    expect(polygonBounds(empty)).toEqual([Infinity, Infinity, -Infinity, -Infinity])
    expect(polygonInteriorPoint({ type: 'Polygon', coordinates: [ring(0, 0, 0)] })).toBeNull()
  })

  it('rejects nonfinite or out-of-range vertices before calculating an area', () => {
    for (const coordinate of [
      [NaN, 0],
      [181, 0],
      [0, -86],
      [0, Infinity],
    ]) {
      const shape: GeoJSON.Polygon = { type: 'Polygon', coordinates: [[coordinate]] }
      expect(() => polygonBounds(shape)).toThrow(/WGS84/)
      expect(() => polygonAreaMeters(shape)).toThrow(/WGS84/)
    }
  })
})

describe('polygon interior overlap prefilter', () => {
  const polygon = (...coordinates: number[][][]): GeoJSON.Polygon => ({ type: 'Polygon', coordinates })
  const check = (a: GeoJSON.Polygon, b: GeoJSON.Polygon, expected: boolean) => {
    for (const left of [a, polygon(...a.coordinates.map((r) => [...r].reverse()))]) {
      expect(polygonInteriorsMayOverlap(left, b)).toBe(expected)
      expect(polygonInteriorsMayOverlap(b, left)).toBe(expected)
    }
  }
  const strip = (y: number) =>
    polygon([
      [0, y],
      [6, 6 + y],
      [1, y],
      [0, y],
    ])
  const courtyard = polygon(ring(0, 0, 10), ring(2, 2, 6))

  it('rules out disjoint diagonal strips and parts with a common supporting line', () => {
    check(strip(0), strip(2), false)
    const wedge = (x: number) =>
      polygon([
        [0, 0],
        [x, 6],
        [x + 1, 6],
        [0, 0],
      ])
    check(wedge(1), wedge(3), false)
    check(wedge(1), wedge(2), false)
    check(wedge(1), wedge(2 - 1e-10), true)
  })

  it('rules out islands in holes and disjoint concave shells with overlapping convex hulls', () => {
    check(courtyard, polygon(ring(3, 3, 4)), false)
    const elbow = polygon([
      [0, 0],
      [8, 0],
      [8, 1],
      [1, 1],
      [1, 8],
      [0, 8],
      [0, 0],
    ])
    check(elbow, polygon(ring(2, 2, 2)), false)
    check(elbow, polygon(ring(0.5, 0.5, 2)), true)
  })

  it('retains coincident shells, containment, crossing edges and crossings of hole boundaries', () => {
    check(strip(0), strip(0), true)
    check(courtyard, polygon(ring(0.25, 0.25, 1)), true)
    check(courtyard, polygon(ring(7, 7, 2)), true)
    const horizontal = polygon([
      [-5, 4],
      [15, 4],
      [15, 6],
      [-5, 6],
      [-5, 4],
    ])
    check(courtyard, horizontal, true)
    // A triangle with all vertices on the boundary still covers positive area.
    check(
      polygon(ring(0, 0, 6)),
      polygon([
        [0, 1],
        [3, 6],
        [6, 3],
        [0, 1],
      ]),
      true,
    )
  })
})

describe('polygon edge intersections', () => {
  const check = (...coordinates: number[][][]) => polygonEdgesIntersect({ type: 'Polygon', coordinates })

  it('accepts normal joints, straight continuations and disjoint holes without mutating rings', () => {
    const outer = [
      [0, 0],
      [3, 0],
      [6, 0],
      [6, 4],
      [3, 3],
      [0, 4],
      [0, 0],
    ]
    const first = ring(1, 1, 1)
    const second = ring(4, 1, 1).reverse()
    const before = structuredClone([outer, first, second])
    expect(check(outer, first, second)).toBe(false)
    expect([outer, first, second]).toEqual(before)
    // The closing point can lie inside a straight edge.
    expect(
      check([
        [1, 0],
        [2, 0],
        [2, 2],
        [0, 2],
        [0, 0],
        [1, 0],
      ]),
    ).toBe(false)
  })

  it('detects a crossing, a nonadjacent touch, a repeated corner and a zero-length edge', () => {
    expect(
      check([
        [0, 0],
        [4, 3],
        [1, 3],
        [5, 0],
        [0, 0],
      ]),
    ).toBe(true)
    expect(
      check([
        [0, 0],
        [4, 0],
        [4, 4],
        [2, 0],
        [0, 4],
        [0, 0],
      ]),
    ).toBe(true)
    expect(
      check([
        [0, 0],
        [2, 0],
        [1, 1],
        [2, 2],
        [0, 2],
        [1, 1],
        [0, 0],
      ]),
    ).toBe(true)
    expect(
      check([
        [0, 0],
        [1, 0],
        [1, 0],
        [0, 1],
        [0, 0],
      ]),
    ).toBe(true)
  })

  it('rejects adjacent reversals, including across the closing joint', () => {
    expect(
      check([
        [0, 0],
        [3, 3],
        [1, 1],
        [0, 0],
      ]),
    ).toBe(true)
    expect(
      check([
        [0, 1],
        [0, 0],
        [0, 3],
        [0, 1],
      ]),
    ).toBe(true)
    expect(
      check([
        [0, 0],
        [3, 0],
        [1, 0],
        [1, 1],
        [0, 0],
      ]),
    ).toBe(true)
    expect(
      check([
        [1, 0],
        [3, 0],
        [3, 2],
        [0, 2],
        [2, 0],
        [1, 0],
      ]),
    ).toBe(true)
  })

  it('rejects collinear overlaps and contacts between shell and holes, or between holes', () => {
    const outer = ring(0, 0, 10)
    expect(check(outer, ring(0, 1, 2))).toBe(true)
    expect(
      check(outer, [
        [0, 5],
        [1, 4],
        [1, 6],
        [0, 5],
      ]),
    ).toBe(true)
    expect(check(outer, ring(8, 8, 3))).toBe(true)
    expect(check(outer, ring(1, 1, 3), ring(4, 2, 1))).toBe(true)
    expect(check(outer, ring(1, 1, 3), ring(4, 4, 1))).toBe(true)
    expect(check(outer, ring(1, 1, 3), ring(3, 3, 2))).toBe(true)
    // A clear separation, however small, is not a contact.
    expect(check(outer, ring(1, 1, 3), ring(4 + 1e-10, 2, 1))).toBe(false)
  })

  it('checks edge contacts separately from containment and avoids bounding-box false positives', () => {
    const first = [
      [1, 1],
      [5, 1],
      [1, 5],
      [1, 1],
    ]
    const second = [
      [5, 5],
      [5, 2],
      [2, 5],
      [5, 5],
    ]
    expect(check(ring(0, 0, 10), first, second)).toBe(false)
    expect(check(ring(0, 0, 10), ring(1, 1, 8), ring(3, 3, 1))).toBe(false)
    expect(check(ring(0, 0, 10), ring(11, 11, 1))).toBe(false)
  })

  it('requires closed rings of finite WGS84 points', () => {
    expect(() => check()).toThrow(RangeError)
    expect(() => check([])).toThrow(RangeError)
    expect(() =>
      check([
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ]),
    ).toThrow(RangeError)
    for (const invalid of [
      [0, 91],
      [181, 0],
      [Infinity, 0],
      [0, NaN],
    ]) {
      expect(() => check([[0, 0], invalid, [0, 1], [0, 0]])).toThrow(RangeError)
    }
  })
})
