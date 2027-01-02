import { describe, expect, it } from 'vitest'
import { offsetPoint, siteRectangle } from './site.js'
import { sightlineSection } from './sightline.js'

const origin: [number, number] = [-122.8, 53.9]
const point = (east: number, north = 0) => offsetPoint(origin, east, north)
const close = (fromM: number, toM: number, boundary = false) => ({
  fromM: expect.closeTo(fromM, 5),
  toM: expect.closeTo(toM, 5),
  boundary,
})

describe('sightlineSection', () => {
  it('projects one north-up section, preserving a thin diagonal wall and its chainage', () => {
    const section = sightlineSection(point(-30, -40), point(30, 40))
    expect(section.lengthM).toBeCloseTo(100, 6)
    expect(section.headingDeg).toBeCloseTo(36.86989765)
    expect(section.pointAt(50)).toEqual(origin)
    const wall = siteRectangle(origin, 20, 0.01, section.headingDeg)
    expect(section.spans(wall)).toEqual([close(49.995, 50.005)])
    expect(sightlineSection(point(0, 1), point(0, -1)).headingDeg).toBe(180)
  })

  it('clips endpoints to the segment and excludes courtyard holes in either winding', () => {
    const block = siteRectangle(origin, 20, 10)
    const hole = siteRectangle(origin, 4, 4).coordinates[0]
    const shape: GeoJSON.MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [[...block.coordinates, hole], siteRectangle(point(25), 10, 5).coordinates],
    }
    const section = sightlineSection(point(-5), point(27))
    expect(section.spans(shape)).toEqual([close(0, 3), close(7, 15), close(25, 32)])
    hole.reverse()
    expect(sightlineSection(point(27), point(-5)).spans(shape)).toEqual([close(0, 7), close(17, 25), close(29, 32)])
  })

  it('keeps both directions along a boundary distinct from interior crossings and ignores point contact', () => {
    const block = siteRectangle(origin, 8, 12)
    const west = point(-10, 6),
      east = point(10, 6)
    // The ray has a slightly different metres-per-degree scale at this latitude.
    const { lengthM } = sightlineSection(west, east)
    const expected = [close(0.3 * lengthM, 0.7 * lengthM, true)]
    expect(sightlineSection(west, east).spans(block)).toEqual(expected)
    expect(sightlineSection(east, west).spans(block)).toEqual(expected)
    expect(sightlineSection(point(-10, 0), point(-4, 0)).spans(block)).toEqual([])
    expect(sightlineSection(point(-10, 8), point(10, 8)).spans(block)).toEqual([])
  })

  it('rejects invalid, wrapping or degenerate rays and extrapolation', () => {
    expect(() => sightlineSection(origin, origin)).toThrow(RangeError)
    expect(() => sightlineSection(origin, [NaN, 12])).toThrow(RangeError)
    expect(() => sightlineSection([-179, 12], [179, 12])).toThrow(RangeError)
    expect(() => sightlineSection(origin, point(20)).pointAt(22)).toThrow(RangeError)
  })
})
