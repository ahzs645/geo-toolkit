import { describe, expect, it } from 'vitest'
import {
  FIXED_LOOK_MIN_PITCH,
  HORIZON_MARGIN_DEGREES,
  horizonSafePitch,
  bearingBetween,
  distanceAlongPath,
  fixedLookRotation,
  mapRollForPhoto,
  pointAlongBearing,
  pathFromCoordinates,
} from './geometry.js'

describe('distance along the road', () => {
  // An L: 0.01° east, then 0.01° north, at 54° N.
  const path = pathFromCoordinates([
    [-122, 54],
    [-121.99, 54],
    [-121.99, 54.01],
  ])
  const corner = path[1].distanceAlongMeters

  it('projects a click beside the road onto the nearest stretch', () => {
    expect(distanceAlongPath(path, { lng: -121.995, lat: 54.0003 })).toBeCloseTo(corner / 2, -1)
    expect(distanceAlongPath(path, { lng: -121.9897, lat: 54.005 })).toBeCloseTo(
      (corner + path[2].distanceAlongMeters) / 2,
      -1,
    )
  })
  it('clamps to the ends and refuses nothing to measure', () => {
    expect(distanceAlongPath(path, { lng: -122.01, lat: 53.99 })).toBe(0)
    expect(distanceAlongPath(path, { lng: -121.99, lat: 54.05 })).toBeCloseTo(path[2].distanceAlongMeters, 6)
    expect(distanceAlongPath([], { lng: 0, lat: 0 })).toBeNull()
  })
})

describe('plan handles: bearings and points along them', () => {
  const eye = { lng: -122.5, lat: 53.9 }

  it('reads compass bearings clockwise from north', () => {
    expect(bearingBetween(eye, { lng: eye.lng, lat: eye.lat + 0.01 })).toBeCloseTo(0, 6)
    expect(bearingBetween(eye, { lng: eye.lng + 0.01, lat: eye.lat })).toBeCloseTo(90, 6)
    expect(bearingBetween(eye, { lng: eye.lng, lat: eye.lat - 0.01 })).toBeCloseTo(180, 6)
    expect(bearingBetween(eye, { lng: eye.lng - 0.01, lat: eye.lat })).toBeCloseTo(270, 6)
  })

  it('puts a point out along a bearing that reads back as the same bearing and distance', () => {
    for (const bearing of [0, 37, 135, 251, 359]) {
      const tip = pointAlongBearing(eye, bearing, 1500)
      expect(bearingBetween(eye, tip)).toBeCloseTo(bearing, 6)
      const east = (tip.lng - eye.lng) * 111_320 * Math.cos((eye.lat * Math.PI) / 180)
      const north = (tip.lat - eye.lat) * 110_574
      expect(Math.hypot(east, north)).toBeCloseTo(1500, 6)
    }
  })
})

describe('a fixed look (a photo viewpoint)', () => {
  it('looks further down than a road look, stopping short of straight down', () => {
    // 60° down from the air: a road look stops at 50° below the horizon (map pitch 40).
    expect(fixedLookRotation({ bearing: 10, pitch: -60 }, 0, 0).pitch).toBeCloseTo(30, 9)
    expect(fixedLookRotation({ bearing: 10, pitch: -95 }, 0, 0).pitch).toBe(FIXED_LOOK_MIN_PITCH)
    expect(fixedLookRotation({ bearing: 10, pitch: 40 }, 0, 0).pitch).toBe(110)
    // The reviewer's yaw and tilt still go on top.
    const nudged = fixedLookRotation({ bearing: 350, pitch: -6 }, 15, -2)
    expect(nudged.bearing).toBeCloseTo(5, 9)
    expect(nudged.pitch).toBeCloseTo(82, 9)
  })

  it('turns a photo roll into MapLibre’s, opposite in sign', () => {
    expect(fixedLookRotation({ bearing: 0, pitch: -6, roll: 3 }, 0, 0).roll).toBe(-3)
    expect(fixedLookRotation({ bearing: 0, pitch: -6 }, 0, 0).roll).toBe(0)
    expect(Object.is(mapRollForPhoto(0), -0)).toBe(false)
    expect(mapRollForPhoto(Number.NaN)).toBe(0)
  })
})

describe('the horizon-safe pitch', () => {
  it('keeps every pitch off dead level and leaves the rest alone', () => {
    expect(horizonSafePitch(90)).toBe(90 - HORIZON_MARGIN_DEGREES)
    expect(horizonSafePitch(90.05)).toBe(90 - HORIZON_MARGIN_DEGREES)
    expect(horizonSafePitch(89.5)).toBe(89.5)
    expect(horizonSafePitch(95)).toBe(95)
  })
})

describe('a line from coordinates', () => {
  it('drops repeated points and names the line in its refusal', () => {
    expect(
      pathFromCoordinates([
        [-122, 54],
        [-122, 54],
        [-122, 54.01],
      ]),
    ).toHaveLength(2)
    expect(() => pathFromCoordinates([[0, 89]], 'road')).toThrow('Invalid road coordinate.')
  })
})
