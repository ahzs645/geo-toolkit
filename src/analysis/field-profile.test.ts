import { describe, expect, it } from 'vitest'
import { pickedBy, profileField } from './field-profile.js'

const values = [2, 4, 4, 4, 5, 5, 7, 9, 40, null]
describe('the profile of a field', () => {
  // The mean, the deviation and their share as Python's statistics module gives them; the rest by hand.
  it('has the statistics of numbers', () => {
    const p = profileField(values, 'number')
    expect(p).toMatchObject({ total: 10, nulls: 1, count: 9, unique: 6, min: 2, max: 40, sum: 80, range: 38 })
    expect(p).toMatchObject({ median: 5, q1: 4, q3: 7, iqr: 3, outliers: 1, allUnique: false })
    expect(p.mode).toEqual({ values: [4], ties: 1, times: 3 })
    expect(p.least).toEqual({ values: [2, 7, 9, 40], ties: 4, times: 1 })
    expect(p.mean).toBeCloseTo(8.888889, 6)
    expect(p.std).toBeCloseTo(11.836854, 6)
    expect(p.cv).toBeCloseTo(1.331646, 6)
    expect(p.preview).toHaveLength(20)
    expect(p.preview.reduce((n, b) => n + b.count, 0)).toBe(9)
  })
  it('has no skewness and a low kurtosis where the values are even', () => {
    const p = profileField([1, 2, 3, 4, 5], 'number')
    expect(p.skewness).toBeCloseTo(0, 12)
    // The fourth powers are 16, 1, 0, 1, 16: 34 / 5 over 2.5².
    expect(p.kurtosis).toBeCloseTo(1.088, 12)
    expect(p).toMatchObject({ allUnique: true, q1: 2, q3: 4 })
  })
  it('interpolates quartiles that fall between two values', () => {
    expect(profileField([1, 2, 3, 4], 'number')).toMatchObject({ q1: 1.75, median: 2.5, q3: 3.25 })
  })
  it('counts text, the most frequent first', () => {
    const p = profileField(['b', 'a', 'b', null, 'c'], 'text')
    expect(p).toMatchObject({ nulls: 1, unique: 3, min: null, mean: null })
    expect(p.preview).toEqual([{ label: 'b', count: 2 }, { label: 'a', count: 1 }, { label: 'c', count: 1 }]) // prettier-ignore
  })
  it('gives dates a mean and a range, and no sum', () => {
    const [a, b] = [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 3)]
    expect(profileField([a, b], 'date')).toMatchObject({
      mean: Date.UTC(2024, 0, 2),
      range: b - a,
      sum: null,
      std: null,
    })
  })
  it('says nothing of a field without values', () => {
    expect(profileField([null, undefined], 'number')).toMatchObject({ nulls: 2, count: 0, mode: null, mean: null, preview: [] }) // prettier-ignore
  })
  it('picks the rows behind a number', () => {
    const p = profileField(values, 'number')
    const picked = (pick: Parameters<typeof pickedBy>[1]) => values.filter(pickedBy(p, pick))
    expect(picked('null')).toEqual([null])
    expect(picked('outliers')).toEqual([40])
    expect(picked('inliers')).toHaveLength(8)
    expect(picked('above-q3')).toEqual([9, 40])
    expect(picked('below-q1')).toEqual([2])
    expect(picked('within')).toEqual([4, 4, 4, 5, 5, 7])
    expect(picked('mode')).toEqual([4, 4, 4])
    expect(picked('above-mean')).toEqual([9, 40])
    expect(picked('std-1')).toHaveLength(8)
  })
})
