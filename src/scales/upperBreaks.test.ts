import { describe, expect, it } from 'vitest'
import { normalizeColumn, upperClassBreaks, upperClassOf } from './upperBreaks.js'

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const spread = (values: number[]) => {
  const mean = sum(values) / values.length
  return sum(values.map((value) => (value - mean) ** 2))
}
/** The least squared deviation any way of cutting the sorted values can reach. */
function least(sorted: number[], classes: number): number {
  if (classes === 1) return spread(sorted)
  let best = Infinity
  for (let i = classes - 1; i < sorted.length; i++)
    best = Math.min(best, least(sorted.slice(0, i), classes - 1) + spread(sorted.slice(i)))
  return best
}
const classed = (sorted: number[], upper: number[]) =>
  upper.map((_, i) => sorted.filter((value) => upperClassOf(value, upper) === i))

describe('classes by upper value', () => {
  it('gives the Jenks breaks', () => {
    // The published answer for this column in simple-statistics' jenks: classes from 1, 7 and 20.
    expect(upperClassBreaks([1, 2, 4, 5, 7, 9, 10, 20], { method: 'natural-breaks', classes: 3 })).toEqual([5, 10, 20])
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    for (let round = 0; round < 40; round++) {
      const offset = round % 2 ? 5_000_000 : 0
      const values = Array.from({ length: 14 }, () => offset + Math.round(random() ** 3 * 400) / 4).sort(
        (a, b) => a - b,
      )
      const classes = 2 + (round % 3)
      const upper = upperClassBreaks(values, { method: 'natural-breaks', classes })
      expect(sum(classed(values, upper).map(spread))).toBeCloseTo(least(values, classes), 4)
    }
  })

  it('counts for quantiles and measures for intervals', () => {
    const values = Array.from({ length: 10 }, (_, i) => i + 1)
    expect(upperClassBreaks(values, { method: 'quantile', classes: 5 })).toEqual([2, 4, 6, 8, 10])
    expect(upperClassBreaks([1, 1, 1, 1, 1, 9], { method: 'quantile', classes: 3 })).toEqual([1, 9])
    expect(upperClassBreaks([0, 40, 300], { method: 'equal-interval', classes: 3 })).toEqual([100, 200, 300])
    expect(upperClassBreaks([10, 160, 290], { method: 'defined-interval', interval: 75 })).toEqual([75, 150, 225, 290])
    expect(upperClassBreaks([75, 150], { method: 'defined-interval', interval: 75 })).toEqual([150])
    expect(upperClassBreaks([0, 25], { method: 'defined-interval', interval: 10 })).toEqual([10, 20, 25])
    expect(() => upperClassBreaks([1, 2], { method: 'defined-interval', interval: 0 })).toThrow('above zero')
    expect(() => upperClassBreaks([0, 1e9], { method: 'defined-interval', interval: 1 })).toThrow('256')
  })

  it('centres a standard deviation class on the mean', () => {
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90]
    const deviation = Math.sqrt(spread(values) / values.length)
    const upper = upperClassBreaks(values, { method: 'standard-deviation' })
    expect(upper.map((value) => Math.round(((value - 50) / deviation) * 100) / 100)).toEqual([
      -1.5, -0.5, 0.5, 1.5, 1.55,
    ])
    expect(upperClassBreaks(values, { method: 'standard-deviation', deviations: 0.5 }).length).toBeGreaterThan(5)
  })

  it('evens out skewed counts with a geometric series, zeros included', () => {
    const values = Array.from({ length: 200 }, (_, i) => Math.exp(i / 25) - 1)
    const upper = upperClassBreaks(values, { method: 'geometric-interval', classes: 5 })
    const counts = classed(values, upper).map((members) => members.length)
    expect(upper).toHaveLength(5)
    expect(sum(counts)).toBe(200)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThan(30)
    expect(upperClassBreaks([0, 25, 50, 75, 100], { method: 'geometric-interval', classes: 2 })[1]).toBe(100)
  })

  it('puts a value on an upper value in that class, and leaves missing and larger ones out', () => {
    expect([0, 5, 5.1, 10, 11, null, NaN].map((value) => upperClassOf(value, [5, 10]))).toEqual([
      0, 0, 1, 1, -1, -1, -1,
    ])
    expect(upperClassBreaks([null, NaN, undefined], { method: 'quantile' })).toEqual([])
    expect(upperClassBreaks([4, 4], { method: 'natural-breaks' })).toEqual([4])
  })

  it('normalises a column', () => {
    expect(normalizeColumn([10, 9, null, 4], { by: 'values', divisors: [2, 0, 3, null] })).toEqual([
      5,
      null,
      null,
      null,
    ])
    expect(normalizeColumn([1, 3, null], { by: 'percent-of-total' })).toEqual([25, 75, null])
    expect(normalizeColumn([100, 0, -5], { by: 'log' })).toEqual([2, null, null])
  })
})
