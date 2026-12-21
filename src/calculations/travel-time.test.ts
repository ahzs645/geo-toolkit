import { describe, expect, it } from 'vitest'
import {
  MUNTER_RATES,
  calibrateMunterRate,
  formatDuration,
  munterHours,
  munterUnits,
  profileTravelTime,
  type TravelActivity,
} from './travel-time'

describe('munterHours', () => {
  it('counts a kilometre, 100 m up or 200 m down as one unit', () => {
    expect(munterUnits({ distanceMeters: 1000, ascentMeters: 100, descentMeters: 200 })).toBe(3)
  })

  it('divides by the activity rate', () => {
    // 6 km and 800 m up skinning: (6 + 8) / 4 = 3.5 h.
    expect(munterHours({ distanceMeters: 6000, ascentMeters: 800, descentMeters: 0 }, 'ski-tour')).toBe(3.5)
    // The same descent on skis: (6 + 4) / 10 = 1 h.
    expect(munterHours({ distanceMeters: 6000, ascentMeters: 0, descentMeters: 800 }, 'ski-descent')).toBe(1)
    expect(munterHours({ distanceMeters: 2000, ascentMeters: 0, descentMeters: 0 }, 'difficult')).toBe(1)
  })

  it('takes a personal rate in place of the table', () => {
    expect(munterHours({ distanceMeters: 6000, ascentMeters: 800, descentMeters: 0 }, 'hike', { rate: 7 })).toBe(2)
  })

  it('ignores negative inputs and rejects a rate that is not positive', () => {
    expect(munterHours({ distanceMeters: -5, ascentMeters: Number.NaN, descentMeters: 0 }, 'hike')).toBe(0)
    expect(() => munterHours({ distanceMeters: 1, ascentMeters: 0, descentMeters: 0 }, 'hike', { rate: 0 })).toThrow(
      RangeError,
    )
  })

  it('publishes the Munter rates', () => {
    expect(MUNTER_RATES).toEqual({ hike: 4, 'ski-tour': 4, 'ski-descent': 10, snowshoe: 4, difficult: 2 })
    expect(Object.isFrozen(MUNTER_RATES)).toBe(true)
  })
})

describe('calibrateMunterRate', () => {
  it('returns the rate that reproduces an actual time', () => {
    const leg = { distanceMeters: 6000, ascentMeters: 800, descentMeters: 0 }
    const rate = calibrateMunterRate(2.8, leg)
    expect(rate).toBeCloseTo(5, 10)
    expect(munterHours(leg, 'ski-tour', { rate })).toBeCloseTo(2.8, 10)
  })

  it('is NaN without a time or a leg', () => {
    expect(calibrateMunterRate(0, { distanceMeters: 1000, ascentMeters: 0, descentMeters: 0 })).toBeNaN()
    expect(calibrateMunterRate(1, { distanceMeters: 0, ascentMeters: 0, descentMeters: 0 })).toBeNaN()
  })
})

describe('profileTravelTime', () => {
  const climb = Array.from({ length: 11 }, (_, i) => ({ distanceMeters: i * 600, elevationMeters: 1000 + i * 80 }))

  it('matches munterHours on a steady climb', () => {
    const result = profileTravelTime(climb, 'ski-tour')
    expect(result.distanceMeters).toBe(6000)
    expect(result.ascentMeters).toBe(800)
    expect(result.descentMeters).toBe(0)
    expect(result.hours).toBeCloseTo(3.5, 10)
  })

  it('does not count DEM noise as climbing', () => {
    const noisy = Array.from({ length: 101 }, (_, i) => ({
      distanceMeters: i * 10,
      elevationMeters: 500 + (i % 2 ? 1 : -1),
    }))
    const result = profileTravelTime(noisy, 'hike')
    expect(result.ascentMeters).toBe(0)
    expect(result.descentMeters).toBe(0)
    expect(result.hours).toBeCloseTo(0.25, 10)
    expect(profileTravelTime(noisy, 'hike', { elevationNoiseMeters: 0 }).ascentMeters).toBe(100)
  })

  it('still counts a slow climb made of steps smaller than the noise', () => {
    const gentle = Array.from({ length: 51 }, (_, i) => ({ distanceMeters: i * 20, elevationMeters: 100 + i }))
    expect(profileTravelTime(gentle, 'hike').ascentMeters).toBe(48)
  })

  it('switches activity by gradient', () => {
    const descent = climb.map((p, i) => ({ distanceMeters: 6000 + i * 600, elevationMeters: 1800 - i * 80 }))
    const route = [...climb, ...descent.slice(1)]
    const seen = new Set<TravelActivity>()
    const result = profileTravelTime(route, (gradient) => {
      const kind = gradient < -0.05 ? 'ski-descent' : 'ski-tour'
      seen.add(kind)
      return kind
    })
    expect(seen).toEqual(new Set(['ski-tour', 'ski-descent']))
    expect(result.ascentMeters).toBe(800)
    expect(result.descentMeters).toBe(800)
    // Up (6 + 8) / 4 = 3.5 h, down (6 + 4) / 10 = 1 h.
    expect(result.hours).toBeCloseTo(4.5, 10)
  })

  it('takes one personal rate or rates by activity', () => {
    expect(profileTravelTime(climb, 'ski-tour', { rate: 7 }).hours).toBeCloseTo(2, 10)
    expect(profileTravelTime(climb, 'ski-tour', { rate: { hike: 1, 'ski-tour': 7 } }).hours).toBeCloseTo(2, 10)
  })

  it('handles empty and broken profiles', () => {
    expect(profileTravelTime([], 'hike')).toEqual({ hours: 0, ascentMeters: 0, descentMeters: 0, distanceMeters: 0 })
    const result = profileTravelTime(
      [
        { distanceMeters: 0, elevationMeters: 0 },
        { distanceMeters: 500, elevationMeters: Number.NaN },
        { distanceMeters: 1000, elevationMeters: 0 },
      ],
      'hike',
    )
    expect(result.distanceMeters).toBe(1000)
    expect(result.hours).toBeCloseTo(0.25, 10)
  })
})

describe('formatDuration', () => {
  it('writes hours and minutes', () => {
    expect(formatDuration(2.25)).toBe('2 h 15 min')
    expect(formatDuration(0.75)).toBe('45 min')
    expect(formatDuration(3)).toBe('3 h')
    expect(formatDuration(1.999)).toBe('2 h')
    expect(formatDuration(0)).toBe('0 min')
  })

  it('is empty for no duration', () => {
    expect(formatDuration(Number.NaN)).toBe('')
    expect(formatDuration(-1)).toBe('')
  })
})
