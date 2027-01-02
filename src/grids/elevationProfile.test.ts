import { describe, expect, it } from 'vitest'
import { sampleElevationProfile } from './index.js'

const terrain = { elevationAt: (lng: number, lat: number) => 1000 * (lng - lat) }

describe('elevation profile sampling', () => {
  it('preserves bends and endpoints, skips duplicate vertices and reports climbs in metres', () => {
    const profile = sampleElevationProfile(
      terrain,
      [
        [0, 0],
        [0.001, 0],
        [0.001, 0],
        [0.001, 0.002],
      ],
      500,
    )
    expect(profile.points.map((point) => point.elevation)).toEqual([0, 1, -1])
    expect(profile.distance).toBeCloseTo(333.585, 2)
    expect(profile.coveredDistance).toBeCloseTo(profile.distance, 8)
    expect(profile.coverage).toBe(1)
    expect(profile.ascent).toBeCloseTo(1)
    expect(profile.descent).toBeCloseTo(2)
  })

  it('preserves null gaps in the chart and excludes both adjacent intervals from the totals', () => {
    const profile = sampleElevationProfile(
      { elevationAt: (lng) => (Math.abs(lng) < 0.0001 ? NaN : 1000 * lng) },
      [
        [-0.002, 0],
        [0.002, 0],
      ],
      120,
    )
    expect(profile.points.map((point) => point.elevation)).toEqual([-2, -1, null, 1, 2])
    expect(profile.coverage).toBe(0.8)
    expect(profile.coveredDistance).toBeCloseTo(profile.distance / 2)
    expect(profile.ascent).toBe(2)
    expect(profile.descent).toBe(0)
  })

  it('respects the read budget while retaining original path length and endpoints', () => {
    const vertices = [
      [0, 0],
      [0, 0.001],
      [0.001, 0.001],
      [0.001, 0],
    ] as const
    let reads = 0
    const limited = sampleElevationProfile({ elevationAt: () => ++reads }, vertices, 0.001, 3)
    expect(reads).toBe(3)
    expect(limited.distance).toBeCloseTo(333.585, 2)
    expect(limited.points[0].coordinate).toEqual(vertices[0])
    expect(limited.points[1].coordinate[0]).toBeCloseTo(0.0005, 9)
    expect(limited.points[1].coordinate[1]).toBe(0.001)
    expect(limited.points[2].coordinate).toEqual(vertices[3])
  })

  it('follows the short segment across the antimeridian', () => {
    const result = sampleElevationProfile(
      terrain,
      [
        [179.999, 0],
        [-179.999, 0],
      ],
      120,
    )
    expect(result.distance).toBeCloseTo(222.39, 2)
    expect(Math.abs(result.points[1].coordinate[0])).toBeCloseTo(180)
    expect(result.points[2].coordinate[0]).toBe(-179.999)
  })

  it('handles an empty or zero-length trace and rejects invalid coordinates and budgets', () => {
    expect(sampleElevationProfile(terrain, [], 5)).toMatchObject({ points: [], coverage: 0 })
    const point = sampleElevationProfile(
      terrain,
      [
        [1, 1],
        [1, 1],
      ],
      10,
    )
    expect(point.points).toEqual([{ coordinate: [1, 1], distance: 0, elevation: 0 }])
    expect(point.coverage).toBe(1)
    expect(() => sampleElevationProfile(terrain, [[0, 91]], 5)).toThrow(RangeError)
    expect(() => sampleElevationProfile(terrain, [], 0)).toThrow(RangeError)
    expect(() => sampleElevationProfile(terrain, [], 10, 1)).toThrow(RangeError)
  })
})
