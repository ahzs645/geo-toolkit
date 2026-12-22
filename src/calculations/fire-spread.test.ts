import { describe, expect, it } from 'vitest'
import { metresBetween, pointOnBearing } from './corridor-geometry.js'
import {
  equilibriumMoisture,
  fireApproach,
  fireGrowth,
  fireOutline,
  growthAt,
  headFireRate,
  initialSpreadIndex,
  lengthToBreadth,
  spreadAtAngle,
} from './fire-spread.js'

const origin = [-119.6, 50.95] as const
const westWind = { temperature: 30, humidity: 25, wind: 20, windFrom: 270 }

describe('FBP equations', () => {
  it('matches the published curves', () => {
    // FFMC 93.6 is 6.9% fine fuel moisture; with 6.9 km/h the CWFIS archive gives ISI 10.1 for 15 August 2023.
    expect(initialSpreadIndex((147.2 * (101 - 93.6)) / (59.5 + 93.6), 6.9)).toBeCloseTo(10.1, 1)
    expect(headFireRate(10, 'C-2')).toBeCloseTo(13.4, 0)
    expect(headFireRate(0, 'C-3')).toBe(0)
    expect(lengthToBreadth(0)).toBe(1)
    expect(lengthToBreadth(30)).toBeGreaterThan(3)
  })
  it('dries fuel in the afternoon and wets it at night', () => {
    expect(equilibriumMoisture(31, 29)).toBeLessThan(equilibriumMoisture(14, 80))
  })
  it('spreads as an ellipse: full at the head, least at the back', () => {
    const [head, flank, back] = [0, 90, 180].map((angle) => spreadAtAngle(10, 2, angle))
    expect(head).toBeCloseTo(10)
    expect(flank).toBeLessThan(head)
    expect(back).toBeLessThan(flank)
    expect(spreadAtAngle(10, 1, 123)).toBe(10)
  })
})

describe('growing detections', () => {
  const growth = fireGrowth([westWind, westWind, westWind], 'C-2')
  it('runs downwind and accumulates', () => {
    expect(growth).toHaveLength(4)
    expect(growthAt(growth[3], 90)).toBeCloseTo(3 * growthAt(growth[1], 90))
    expect(growthAt(growth[3], 90)).toBeGreaterThan(3 * growthAt(growth[3], 270))
    expect(growthAt(growth[3], -270)).toBeCloseTo(growthAt(growth[3], 90))
  })
  it('counts down the distance to a line downwind', () => {
    const east = pointOnBearing(origin, 90, 4000)
    const line = [pointOnBearing(east, 0, 5000), pointOnBearing(east, 180, 5000)]
    const approach = fireApproach([origin], line, growth)
    expect(approach?.remaining[0]).toBeCloseTo(4000, -2)
    expect(approach!.remaining[3]).toBeLessThan(approach!.remaining[1])
    expect(metresBetween(approach!.to, east)).toBeLessThan(400)
    expect(fireApproach([], line, growth)).toBeNull()
  })
  it('closes an outline that grows with time', () => {
    const points = [origin, pointOnBearing(origin, 60, 900), pointOnBearing(origin, 200, 700)]
    const [now, later] = [fireOutline(points, growth[0]), fireOutline(points, growth[3])]
    expect(now[0]).toEqual(now[now.length - 1])
    expect(now.flat().every(Number.isFinite)).toBe(true)
    const east = (ring: [number, number][]) => Math.max(...ring.map((point) => point[0]))
    expect(east(later)).toBeGreaterThan(east(now))
    expect(fireOutline([], growth[0])).toEqual([])
  })
})
