import { describe, expect, it } from 'vitest'
import {
  bearingInReference,
  cardinalDirection,
  formatBearing,
  magneticToTrue,
  normalizeBearing,
  trueToMagnetic,
} from './bearings'

describe('normalizeBearing', () => {
  it('folds any angle into 0 ≤ x < 360', () => {
    expect(normalizeBearing(0)).toBe(0)
    expect(normalizeBearing(360)).toBe(0)
    expect(normalizeBearing(-360)).toBe(0)
    expect(Object.is(normalizeBearing(-0), 0)).toBe(true)
    expect(normalizeBearing(725)).toBe(5)
    expect(normalizeBearing(-10)).toBe(350)
    expect(normalizeBearing(-1e-14)).toBeLessThan(360)
    expect(normalizeBearing(Number.NaN)).toBeNaN()
    expect(normalizeBearing(Number.POSITIVE_INFINITY)).toBeNaN()
  })
})

describe('true and magnetic bearings', () => {
  it('subtracts east declination for magnetic and adds it back for true', () => {
    expect(trueToMagnetic(90, 16)).toBe(74)
    expect(magneticToTrue(74, 16)).toBe(90)
    expect(trueToMagnetic(10, 16)).toBe(354)
    expect(magneticToTrue(354, 16)).toBe(10)
    expect(trueToMagnetic(350, -15)).toBe(5)
  })

  it('expresses a true bearing in either reference', () => {
    expect(bearingInReference(370, 'true', 16)).toBe(10)
    expect(bearingInReference(10, 'magnetic', 16)).toBe(354)
  })
})

describe('cardinalDirection', () => {
  it('names the nearest point on a 16-point rose by default', () => {
    expect(cardinalDirection(0)).toBe('N')
    expect(cardinalDirection(11.24)).toBe('N')
    expect(cardinalDirection(11.25)).toBe('NNE')
    expect(cardinalDirection(47)).toBe('NE')
    expect(cardinalDirection(200)).toBe('SSW')
    expect(cardinalDirection(355)).toBe('N')
    expect(cardinalDirection(-90)).toBe('W')
  })

  it('uses 8 or 4 points when asked', () => {
    expect(cardinalDirection(47, 8)).toBe('NE')
    expect(cardinalDirection(70, 8)).toBe('E')
    expect(cardinalDirection(44, 4)).toBe('N')
    expect(cardinalDirection(47, 4)).toBe('E')
    expect(cardinalDirection(100, 4)).toBe('E')
    expect(cardinalDirection(316, 4)).toBe('N')
  })

  it('is empty for no bearing', () => {
    expect(cardinalDirection(Number.NaN)).toBe('')
  })
})

describe('formatBearing', () => {
  it('writes three whole degrees and the reference', () => {
    expect(formatBearing(47)).toBe('047° T')
    expect(formatBearing(46.6, { reference: 'magnetic' })).toBe('047° M')
    expect(formatBearing(359.6)).toBe('000° T')
    expect(formatBearing(-1)).toBe('359° T')
  })

  it('writes a compass point or both', () => {
    expect(formatBearing(47, { style: 'cardinal' })).toBe('NE')
    expect(formatBearing(47, { reference: 'magnetic', style: 'both' })).toBe('047° M (NE)')
    expect(formatBearing(40, { style: 'both', points: 4 })).toBe('040° T (N)')
  })

  it('is empty for no bearing', () => {
    expect(formatBearing(Number.NaN)).toBe('')
  })
})
