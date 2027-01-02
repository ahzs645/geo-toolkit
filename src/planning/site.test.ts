import { describe, expect, it } from 'vitest'
import {
  buildingChange,
  buildingHeightM,
  clipFootprints,
  createFootprintClipper,
  localPoint,
  offsetPoint,
  siteRectangle,
  streetBandPolygons,
} from './site.js'
import type { SiteBuilding } from './types.js'

type Point = [number, number]
const center: Point = [15, 46]
const rect = siteRectangle(center, 100, 60)
const building: SiteBuilding = {
  id: 'a',
  name: 'A',
  geometry: rect,
  heightM: null,
  floors: 3,
  source: 'Sample',
  use: null,
}

describe('site coordinates', () => {
  it('preserves north, east, handedness, closure and clockwise rotation', () => {
    for (const origin of [center, [80, -63] as Point]) {
      const point = localPoint(origin, offsetPoint(origin, -11.25, 142.5))
      expect(point[0]).toBeCloseTo(-11.25, 6)
      expect(point[1]).toBeCloseTo(142.5, 6)
    }
    const ring = siteRectangle(center, 100, 60, 90).coordinates[0]
    expect(ring[4]).toEqual(ring[0])
    const positions = ring.map((p) => localPoint(center, p as Point).map(Math.round))
    expect(positions).toEqual([
      [-30, 50],
      [-30, -50],
      [30, -50],
      [30, 50],
      [-30, 50],
    ])
  })

  it('maps bands looking along the street, sharing the exact seam', () => {
    const [left, right] = streetBandPolygons(center, offsetPoint(center, 50, 0), [{ width: 3 }, { width: 7 }])
    const ring = left.coordinates[0]
    expect(ring[1]).toEqual(right.coordinates[0][0])
    expect(ring[2]).toEqual(right.coordinates[0][3])
    expect(localPoint(center, ring[0] as Point)[1]).toBeCloseTo(5, 6)
    expect(localPoint(center, ring[2] as Point)[1]).toBeCloseTo(2, 6)
    expect(localPoint(center, right.coordinates[0][2] as Point)[1]).toBeCloseTo(-5, 6)
  })

  it('does not produce a misleading map for invalid or wrapping extents', () => {
    expect(() => siteRectangle(center, 0, 12)).toThrow()
    expect(() => siteRectangle([0, 90], 10, 12)).toThrow()
    expect(() => offsetPoint([180, 0], 1, 0)).toThrow()
    expect(() => localPoint([179, 10], [-179, 10])).toThrow()
    expect(() => streetBandPolygons(center, center, [{ width: 5 }])).toThrow()
    expect(() => streetBandPolygons(center, [15, 46.1], [{ width: 0 }])).toThrow()
  })
})

describe('site inventory', () => {
  it('compares records independently of object identity or clipped measurements', () => {
    expect(buildingChange(building, structuredClone(building))).toBe('unchanged')
    expect(buildingChange(undefined, building)).toBe('added')
    expect(buildingChange(building, undefined)).toBe('removed')
    expect(buildingChange(building, { ...building, geometry: siteRectangle(center, 10, 10) })).toBe('edited')
    expect(buildingChange(building, { ...building, use: 'Office' })).toBe('edited')
    expect(() => buildingChange(building, { ...building, id: 'b' })).toThrow()
    expect(() => buildingChange()).toThrow()
  })

  it('never overwrites original heights or guesses missing inputs', () => {
    expect(buildingHeightM(building, 3.5)).toBe(10.5)
    expect(buildingHeightM({ ...building, heightM: 12 }, 3.5)).toBe(12)
    expect(buildingHeightM({ ...building, floors: null }, 3.5)).toBeNull()
    expect(buildingHeightM(building, NaN)).toBeNull()
  })

  it('screens bounds and applies the area policy without truncating source geometry', () => {
    const calls: GeoJSON.Geometry[] = []
    const outside = { ...building, id: 'b', geometry: siteRectangle(offsetPoint(center, 200, 0), 10, 10) }
    const result = clipFootprints([building, outside], siteRectangle(center, 20, 30), (geometry) => {
      calls.push(geometry)
      return 600
    })
    expect(result).toEqual([{ ...building, footprintM2: 600 }])
    expect(calls).toEqual([rect])
    expect(clipFootprints([building], rect, () => 0)).toEqual([])
    expect(() => clipFootprints([building], rect, () => NaN)).toThrow()
    expect(result[0].geometry).toBe(rect)
  })
})

describe('repeated site edits', () => {
  it('reuses unchanged areas, preserves metadata and isolates sites and measurement policies', () => {
    const calls: GeoJSON.Geometry[] = []
    const clip = createFootprintClipper((geometry) => {
      calls.push(geometry)
      return geometry === rect ? 240 : 0
    })
    const site = siteRectangle(center, 20, 30)
    const noHit = { ...building, id: 'b', geometry: siteRectangle(center, 25, 25) }
    const original = [building, noHit]
    const start = clip(original, site)
    expect(clip(original, site)).toBe(start)
    expect(clip([{ ...building, name: 'Edit' }, noHit], site)).toEqual([
      { ...building, name: 'Edit', footprintM2: 240 },
    ])
    expect(calls).toEqual([rect, noHit.geometry])
    expect(clip([{ ...building, geometry: siteRectangle(center, 2, 2) }], site)).toEqual([])
    expect(calls).toHaveLength(3)
    expect(clip(original, { ...site })).toEqual(start)
    expect(calls).toHaveLength(5)
    expect(createFootprintClipper(() => 0)(original, site)).toEqual([])
  })
  it('keeps failed results out of the cache', () => {
    let area = NaN
    const clip = createFootprintClipper(() => area)
    const inventory = [building]
    expect(() => clip(inventory, rect)).toThrow()
    area = 12
    expect(clip(inventory, rect)[0].footprintM2).toBe(12)
  })
})
