import { describe, expect, it } from 'vitest'

import type { EyeLevelPose } from '../controller.js'
import { roundPose } from './pose.js'

const raw = (extra: Partial<EyeLevelPose> = {}): EyeLevelPose => ({
  distanceMeters: 1234.5,
  stationIndex: 3,
  lng: -122.712345,
  lat: 54.512345,
  groundElevationMeters: 600,
  eyeElevationMeters: 601.6,
  bearing: 90.4,
  pitch: 90,
  ...extra,
})

describe('the shown eye-level pose', () => {
  it('rounds the position to about 10 m and the distance to 10 m', () => {
    expect(roundPose(null, raw())).toEqual({
      lng: -122.7123,
      lat: 54.5123,
      bearing: 90,
      stationIndex: 3,
      distanceMeters: 1230,
    })
  })

  it('keeps the same object until something shown changes', () => {
    const first = roundPose(null, raw())
    expect(roundPose(first, raw({ lng: -122.71233, bearing: 93, distanceMeters: 1233 }))).toBe(first)
    // A turn past the grain, wrapping through north as well.
    expect(roundPose(first, raw({ bearing: 96 })).bearing).toBe(96)
    const north = roundPose(null, raw({ bearing: 358 }))
    expect(roundPose(north, raw({ bearing: 1 }))).toBe(north)
    expect(roundPose(first, raw({ stationIndex: 4 }))).not.toBe(first)
  })
})
