import { describe, expect, it } from 'vitest'
import { numericDomain, resolveContinuousScale } from './continuous.js'
import { parseHex } from './color.js'

describe('numericDomain', () => {
  it('uses finite observations, preserving zero, negative values and flat domains', () => {
    expect(numericDomain([])).toBeNull()
    expect(numericDomain([null, undefined, NaN, Infinity, -Infinity], [0.1, 0.9])).toBeNull()
    expect(numericDomain(new Float32Array([0, -3, NaN, -8, -Infinity]))).toEqual([-8, 0])
    expect(numericDomain([4, 4, null])).toEqual([4, 4])
    expect(numericDomain([2], [0.05, 0.95])).toEqual([2, 2])
  })

  it('interpolates exact quantiles on finite rows without rearranging the source', () => {
    const values = [100, 3, undefined, 8, -8, NaN, 3, null, 1]
    const original = [...values]
    expect(numericDomain(values, [0.25, 0.75])).toEqual([1.5, 6.75])
    expect(numericDomain(values, [0.5, 0.5])).toEqual([3, 3])
    expect(numericDomain(values, [0, 1])).toEqual([-8, 100])
    expect(values).toEqual(original)
  })

  it('retains interior observations in a large typed array with outliers', () => {
    const values = Float64Array.from({ length: 300001 }, (_, i) => 300000 - i)
    values[0] = 1e10
    expect(numericDomain(values, [0.02, 0.98])).toEqual([6000, 294000])
    expect(values[0]).toBe(1e10)
    expect(values[300000]).toBe(0)
  })

  it('rejects invalid quantiles even for empty data', () => {
    for (const bounds of [
      [-1, 1],
      [0, 2],
      [0.9, 0.1],
      [NaN, 0.8],
      [0.1, Infinity],
    ] as const)
      expect(() => numericDomain([], bounds)).toThrow(/quantiles/i)
  })
})

describe('resolveContinuousScale', () => {
  const options = { domain: [-10, 10] as const, colors: ['#000', 'red', 'rgb(255 255 255)'] }

  it('keeps clamped endpoints, authored stops and CSS colors aligned', () => {
    const scale = resolveContinuousScale(options)
    expect(scale.gradient).toBe('linear-gradient(to right, #000000, #ff0000, #ffffff)')
    expect(scale.colorForValue(-100)).toBe('#000000')
    expect(scale.colorForValue(-10)).toBe('#000000')
    expect(scale.colorForValue(-5)).toBe('#800000')
    expect(scale.colorForValue(0)).toBe('#ff0000')
    expect(scale.colorForValue(10)).toBe('#ffffff')
    expect(scale.colorForValue(100)).toBe('#ffffff')
    expect(scale.missingColor).toBe('#94a3b8')
    for (const value of [null, undefined, NaN, -Infinity, Infinity])
      expect(scale.colorForValue(value)).toBe(scale.missingColor)
  })

  it('uses identical RGB bytes in interleaved buffers and CSS, including missing values', () => {
    const scale = resolveContinuousScale({ ...options, missingColor: '#678', reverse: true })
    expect(scale.missingColor).toBe('#667788')
    expect(scale.gradient).toBe('linear-gradient(to right, #ffffff, #ff0000, #000000)')
    expect(scale.colorForValue(-10)).toBe('#ffffff')
    expect(scale.colorForValue(10)).toBe('#000000')
    const values = [-100, -10, -Math.PI, 0, 0.12, 10, 20, null, Infinity, undefined, NaN]
    const buffer = new Uint8Array(values.length * 4).fill(42)
    values.forEach((value, i) => scale.writeRgb(buffer, i * 4, value))
    values.forEach((value, i) => {
      expect([...buffer.slice(i * 4, i * 4 + 4)]).toEqual([...parseHex(scale.colorForValue(value))!, 42])
    })
    expect(options.colors).toEqual(['#000', 'red', 'rgb(255 255 255)'])
  })

  it('uses a solid midpoint for a constant domain or one-color palette', () => {
    const flat = resolveContinuousScale({ domain: [7, 7], colors: ['black', 'white'] })
    expect(flat.gradient).toBe('linear-gradient(to right, #808080, #808080)')
    for (const value of [-8, 7, 100]) expect(flat.colorForValue(value)).toBe('#808080')
    expect(flat.colorForValue(null)).toBe(flat.missingColor)
    const one = resolveContinuousScale({ ...options, colors: ['#abc'] })
    expect(one.gradient).toBe('linear-gradient(to right, #aabbcc, #aabbcc)')
    expect(one.colorForValue(5)).toBe('#aabbcc')
  })

  it('aligns authored stops even for an uneven number of intervals', () => {
    const colors = ['#f03b20', '#fc8d59', '#fdcc8a', '#fef0d9']
    const scale = resolveContinuousScale({ colors, domain: [0, 3] })
    colors.forEach((expected, i) => expect(scale.colorForValue(i)).toBe(expected))
  })

  it('rejects out-of-bounds offsets without a partial write', () => {
    const scale = resolveContinuousScale(options)
    const bytes = new Uint8Array([1, 2, 3])
    for (const offset of [-1, 0.1, 1, NaN]) expect(() => scale.writeRgb(bytes, offset, 0)).toThrow(RangeError)
    expect([...bytes]).toEqual([1, 2, 3])
  })

  it('avoids overflow across opposite finite extremes', () => {
    const domain = [-Number.MAX_VALUE, Number.MAX_VALUE] as const
    const scale = resolveContinuousScale({ ...options, domain })
    expect(scale.colorForValue(0)).toBe('#ff0000')
    expect(numericDomain(domain, [0.5, 0.5])).toEqual([0, 0])
  })

  it('rejects invalid domains and colors that cannot map to opaque RGB', () => {
    for (const domain of [
      [NaN, 0],
      [2, 1],
      [1, Infinity],
    ] as const)
      expect(() => resolveContinuousScale({ ...options, domain })).toThrow(/domain/i)
    for (const colors of [[], ['not-a-color'], ['transparent'], ['rgba(0,0,0,0.25)', '#fff']])
      expect(() => resolveContinuousScale({ ...options, colors })).toThrow()
    expect(() => resolveContinuousScale({ ...options, missingColor: 'not-a-color' })).toThrow()
  })
})
