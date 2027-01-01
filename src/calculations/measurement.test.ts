import { describe, expect, it } from 'vitest'
import {
  circleCoordinates,
  circleMeasurementStats,
  closeRing,
  distanceKm,
  lineLengthKm,
  measurementCanClose,
} from './index.js'

describe('measurement paths', () => {
  it('does not mutate a draft or close it twice', () => {
    const draft: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
    ]
    expect(measurementCanClose(draft.slice(0, 2))).toBe(false)
    expect(measurementCanClose(draft)).toBe(true)
    const ring = closeRing(draft)
    expect(draft).toHaveLength(3)
    expect(ring).toEqual([...draft, [0, 0]])
    expect(closeRing(ring)).toBe(ring)
    expect(closeRing([])).toEqual([])
    expect(closeRing([[0, 0]])).toEqual([[0, 0]])
  })

  it('sums successive geodesic segments and only closes when requested', () => {
    const path: [number, number][] = [
      [179, 0],
      [-179, 0],
      [-179, 1],
    ]
    expect(lineLengthKm([])).toBe(0)
    expect(lineLengthKm([path[0]])).toBe(0)
    expect(lineLengthKm(path)).toBeCloseTo((3 * Math.PI * 6371) / 180, 8)
    expect(lineLengthKm(closeRing(path))).toBeCloseTo(lineLengthKm(path) + distanceKm(path[2], path[0]), 8)
  })
})

describe('measurement circles', () => {
  it('retains kilometre lengths and square metre area, including incomplete and zero-radius drafts', () => {
    expect(circleMeasurementStats(null, [1, 0])).toBeNull()
    expect(circleMeasurementStats([0, 0], null)).toBeNull()
    expect(circleMeasurementStats([0, 0], [0, 0])).toEqual({ radius: 0, perimeter: 0, area: 0 })
    const stats = circleMeasurementStats([0, 0], [0, 0.01])
    const km = (0.01 * Math.PI * 6371) / 180
    expect(stats?.radius).toBeCloseTo(km, 10)
    expect(stats?.perimeter).toBeCloseTo(2 * Math.PI * km, 10)
    expect(stats?.area).toBeCloseTo(Math.PI * (km * 1000) ** 2, 5)
  })

  it('returns a closed clockwise ring starting north with the original overlay radius', () => {
    const ring = circleCoordinates([0, 0], 1)
    expect(ring).toHaveLength(97)
    expect(ring[0]).toEqual(ring[96])
    expect(ring[0][1]).toBeCloseTo(180 / (Math.PI * 6371.0088), 12)
    expect(ring[24][0]).toBeCloseTo(ring[0][1], 12)
    expect(ring[48][1]).toBeCloseTo(-ring[0][1], 12)
    expect(ring[72][0]).toBeCloseTo(-ring[0][1], 12)
  })

  it('wraps longitudes across the date line at high latitude', () => {
    const center: [number, number] = [179.9999, 80]
    const ring = circleCoordinates(center, 2, 8)
    expect(ring).toHaveLength(9)
    expect(ring[2][0]).toBeLessThan(-179)
    ring.forEach((point) => expect(distanceKm(center, point)).toBeCloseTo(2, 4))
  })

  it('omits a zero radius and rejects incomplete rings', () => {
    expect(circleCoordinates([0, 0], 0)).toEqual([])
    expect(() => circleCoordinates([0, 0], 1, 2)).toThrow(RangeError)
    expect(() => circleCoordinates([0, 0], 1, 4.5)).toThrow(RangeError)
  })
})
