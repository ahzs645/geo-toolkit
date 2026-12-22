import { describe, expect, it } from 'vitest'
import { haversineKm } from './geo.js'
import {
  bearingTo,
  circleRing,
  densifyLine,
  lineBetween,
  lineLength,
  metresBetween,
  nearestOnLine,
  offsetLine,
  pointOnBearing,
  stationAlong,
  surroundMask,
} from './corridor-geometry.js'

const start = [-121, 49.8] as const
const line = [start, pointOnBearing(start, 0, 1000), pointOnBearing(pointOnBearing(start, 0, 1000), 90, 1000)]

describe('local corridor geometry', () => {
  it('agrees with the great circle at corridor lengths', () => {
    const far = pointOnBearing(start, 40, 20_000)
    expect(metresBetween(start, far) / 1000).toBeCloseTo(haversineKm(49.8, -121, far[1], far[0]), 1)
    expect(bearingTo(start, pointOnBearing(start, 290, 500))).toBeCloseTo(290, 1)
  })
  it('measures along a line and holds its ends', () => {
    expect(lineLength(line)).toBeCloseTo(2000, 0)
    expect(stationAlong(line, 1500).bearing).toBeCloseTo(90, 1)
    expect(stationAlong(line, 1e6).along).toBeCloseTo(2000, 0)
    expect(stationAlong(line, -5).point).toEqual([-121, 49.8])
    expect(() => stationAlong([start], 1)).toThrow(RangeError)
  })
  it('cuts out a stretch with its corner', () => {
    const cut = lineBetween(line, 500, 1500)
    expect(cut).toHaveLength(3)
    expect(lineLength(cut)).toBeCloseTo(1000, 0)
  })
  it('finds the nearest point', () => {
    const near = nearestOnLine(pointOnBearing(stationAlong(line, 400).point, 270, 60), line)
    expect(near.distance).toBeCloseTo(60, 0)
    expect(near.along).toBeCloseTo(400, 0)
  })
  it('offsets to the right and keeps its distance round a bend', () => {
    const right = offsetLine(line, 50)
    expect(right[0][0]).toBeGreaterThan(line[0][0])
    for (const point of right) expect(nearestOnLine(point, line).distance).toBeCloseTo(50, 0)
  })
  it('closes circles and cuts the area out of the mask', () => {
    const ring = circleRing(start, 500, 12)
    expect(ring).toHaveLength(13)
    expect(ring[0]).toEqual(ring[12])
    expect(surroundMask(ring).geometry.coordinates).toHaveLength(2)
  })

  it('adds points without moving the line or its ends', () => {
    const line: [number, number][] = [
      [-121, 50],
      [-120.99, 50],
      [-120.99, 50.001],
    ]
    const dense = densifyLine(line, 100)
    expect(dense[0]).toEqual(line[0])
    expect(dense.at(-1)).toEqual(line[2])
    expect(dense).toContainEqual(line[1])
    expect(lineLength(dense)).toBeCloseTo(lineLength(line), 1)
    expect(Math.max(...dense.slice(1).map((point, i) => metresBetween(dense[i], point)))).toBeLessThanOrEqual(100)
    expect(() => densifyLine(line, 0)).toThrow(RangeError)
  })
})
