import { describe, expect, it } from 'vitest'
import { polygonBoxCoverage } from './boxCoverage.js'

function square(a: number, b: number) {
  return [
    [a, a],
    [b, a],
    [b, b],
    [a, b],
    [a, a],
  ]
}
const land: GeoJSON.MultiPolygon = {
  type: 'MultiPolygon',
  coordinates: [[square(0, 10), square(2, 8)], [square(4, 6)]],
}

describe('polygon coverage of a bounding box', () => {
  it('identifies whole boxes on land, in holes and on islands', () => {
    expect(polygonBoxCoverage(land, [1, 1, 1.9, 8])).toBe('inside')
    expect(polygonBoxCoverage(land, [3, 3, 3.9, 7])).toBe('outside')
    expect(polygonBoxCoverage(land, [4.1, 4.1, 5, 5])).toBe('inside')
    expect(polygonBoxCoverage(land, [-10, -5, -1, 9])).toBe('outside')
  })
  it('leaves contacts, crossings and enclosed rings to the polygon engine', () => {
    expect(polygonBoxCoverage(land, [1, 1, 2, 2])).toBe('unknown')
    expect(polygonBoxCoverage(land, [3, 3, 7, 7])).toBe('unknown')
    expect(polygonBoxCoverage(land, [0, 3, 1, 4])).toBe('unknown')
    expect(polygonBoxCoverage(land, [-5, -5, 15, 15])).toBe('unknown')
    expect(polygonBoxCoverage(land, [-1, 1, 11, 1.5])).toBe('unknown')
    expect(() => polygonBoxCoverage(land, [3, 1, 1, 5])).toThrow(RangeError)
    expect(() => polygonBoxCoverage(land, [3, 1, NaN, 5])).toThrow(RangeError)
  })
})
