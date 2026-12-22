import { describe, expect, it } from 'vitest'
import { dialAngle, LENS_MIN_DIAMETER, lensMaxDiameter, placeLens } from './map-lens-place.js'

describe('placing a map lens', () => {
  it('starts in the middle at two thirds of the short side', () => {
    expect(placeLens(null, 900, 600)).toEqual({ x: 450, y: 300, diameter: 400 })
    expect(placeLens(null, 0, 600)).toBeNull()
  })
  it('keeps its place on a map of another size, and shrinks to fit a phone', () => {
    const place = { x: 0.25, y: 0.75, diameter: 500 }
    expect(placeLens(place, 1200, 800)).toEqual({ x: 300, y: 600, diameter: 500 })
    expect(placeLens(place, 390, 700)).toEqual({ x: 97.5, y: 525, diameter: 358 })
    expect(lensMaxDiameter(100, 100)).toBe(LENS_MIN_DIAMETER)
  })
  it('holds the middle on the map and survives a bad link', () => {
    expect(placeLens({ x: 1.4, y: -2, diameter: 20 }, 800, 800)).toEqual({ x: 800, y: 0, diameter: 150 })
    expect(placeLens({ x: NaN, y: NaN, diameter: NaN }, 600, 600)).toEqual({ x: 300, y: 300, diameter: 400 })
  })
  it('moves clear of a sheet, shrinks to fit, and goes back', () => {
    const place = { x: 0.5, y: 0.5, diameter: 260 }
    expect(placeLens(place, 390, 664, { top: 64, bottom: 340 })).toEqual({ x: 195, y: 194, diameter: 228 })
    expect(placeLens(place, 390, 664)).toEqual({ x: 195, y: 332, diameter: 260 })
    expect(placeLens(place, 390, 664, { bottom: 700 })).toBeNull()
  })
  it('reads a dial clockwise from up', () => {
    expect([dialAngle(0, -5), dialAngle(5, 0), dialAngle(0, 5), dialAngle(-5, 0)]).toEqual([0, 90, 180, 270])
  })
})
