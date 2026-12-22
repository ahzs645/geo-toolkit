import { describe, expect, it } from 'vitest'
import {
  applyResponses,
  combinedExposure,
  crossingShare,
  crossingTime,
  likelihoodWords,
  responseShare,
  riskLevel,
  valueAt,
  type WatchSample,
} from './watch.js'

const falling: WatchSample[] = [
  [0, 4],
  [10, 2],
  [20, 0],
]

describe('watching a reading', () => {
  it('reads between samples and holds the ends', () => {
    expect(valueAt(falling, 5)).toBe(3)
    expect(valueAt(falling, -4)).toBe(4)
    expect(valueAt(falling, 90)).toBe(0)
    expect(valueAt([], 1)).toBeNaN()
  })
  it('levels by the bad side of the threshold', () => {
    const rule = { direction: 'below', high: 1.5, medium: 4 } as const
    expect([5, 3, 1.5].map((value) => riskLevel(value, rule))).toEqual(['low', 'medium', 'high'])
    expect(riskLevel(170, { direction: 'above', high: 166 })).toBe('high')
    expect(riskLevel(Number.NaN, rule)).toBe('low')
  })
  it('finds the crossing between samples', () => {
    expect(crossingTime(falling, 1.5, 'below')).toBeCloseTo(12.5)
    expect(crossingTime(falling, 1.5, 'below', 15)).toBe(15)
    expect(crossingTime(falling, 5, 'above')).toBeNull()
    // A step at one instant crosses at that instant.
    const step: WatchSample[] = [
      [0, 0],
      [3, 0],
      [3, 9],
    ]
    expect(crossingTime(step, 5, 'above')).toBe(3)
  })
  it('counts the members that cross inside the window', () => {
    const rule = { direction: 'below', high: 1.5 } as const
    expect(crossingShare([falling, [[0, 4]]], rule, 0, 24)).toBe(0.5)
    expect(crossingShare([falling], rule, 0, 6)).toBe(0)
    expect(crossingShare([], rule, 0, 6)).toBeNaN()
  })
  it('words a probability on the calibrated scale', () => {
    expect([0.96, 0.7, 0.45, 0.13, 0.02].map(likelihoodWords)).toEqual([
      'Very likely',
      'Likely',
      'About as likely as not',
      'Unlikely',
      'Very unlikely',
    ])
  })
})

describe('responses', () => {
  it('ramps, holds and fades', () => {
    const rain = { at: 10, change: 5, ramp: 2, hold: 4, fade: 4 }
    expect([9, 11, 14, 18, 30].map((time) => responseShare(rain, time))).toEqual([0, 0.5, 1, 0.5, 0])
    expect(responseShare({ at: 0, change: 1, ramp: 0 }, 1000)).toBe(1)
  })
  it('keeps a short event that falls between two samples, inside the bounds', () => {
    const flat: WatchSample[] = [
      [0, 1],
      [100, 1],
    ]
    const after = applyResponses(flat, [{ at: 40, change: -3, ramp: 1, hold: 1 }], [0, 10])
    expect(valueAt(after, 41.5)).toBe(0)
    expect(valueAt(after, 60)).toBe(1)
    expect(applyResponses([], [])).toEqual([])
  })
})

it('combines exposure without passing 100', () => {
  const one = { likelihood: 0.9, consequence: 0.9 }
  expect(combinedExposure([])).toBe(0)
  expect(combinedExposure([one])).toBeCloseTo(81)
  expect(combinedExposure([one, one, one, one])).toBeLessThan(100)
})
