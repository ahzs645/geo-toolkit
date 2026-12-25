import { describe, expect, it } from 'vitest'
import { heatPeak } from './heat-peak.js'

const one = 0.3989422804014327

describe('heatPeak', () => {
  it('is the kernel’s top for a point alone, times its weight', () => {
    expect(heatPeak([{ x: 5, y: 5 }], 20)).toBeCloseTo(one, 10)
    expect(heatPeak([{ x: 5, y: 5, weight: 3 }], 20)).toBeCloseTo(3 * one, 10)
  })
  it('adds up points in one place and leaves out those far off', () => {
    expect(
      heatPeak(
        [
          { x: 0, y: 0 },
          { x: 0, y: 0 },
          { x: 900, y: 0 },
        ],
        20,
      ),
    ).toBeCloseTo(2 * one, 10)
  })
  it('adds a neighbour by its distance', () => {
    // Half a radius away: exp(-4.5 / 4).
    expect(
      heatPeak(
        [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
        ],
        20,
      ),
    ).toBeCloseTo(one * (1 + Math.exp(-1.125)), 10)
  })
  it('is zero without points or weight', () => {
    expect(heatPeak([], 20)).toBe(0)
    expect(heatPeak([{ x: 0, y: 0, weight: 0 }], 20)).toBe(0)
  })
})
