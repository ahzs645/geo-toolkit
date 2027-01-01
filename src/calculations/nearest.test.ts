import { describe, expect, it } from 'vitest'
import { distanceToPolygon, nearestFeature } from './nearest.js'
import { metersPerDegree } from './polygon.js'

const origin = { lng: -122, lat: 54 }
const box = (west: number, south: number, east: number, north: number) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
]
const point = (lng: number, lat: number): GeoJSON.Feature<GeoJSON.Point> => ({
  type: 'Feature',
  properties: {},
  geometry: { type: 'Point', coordinates: [lng, lat] },
})

describe('distances to local polygon areas', () => {
  it('retains the legacy planar scale and measures to the middle of an edge in WGS84 coordinates', () => {
    const geometry: GeoJSON.Polygon = { type: 'Polygon', coordinates: [box(-121.999, 53.99, -121.98, 54.01)] }
    expect(distanceToPolygon(origin, geometry)).toBeCloseTo(metersPerDegree(54).lng * 0.001, 6)
    expect(distanceToPolygon(origin, geometry, 'haversine')).toBeCloseTo(65.358738, 5)
    expect(nearestFeature(origin, [point(-121.999, 54)])?.metres).toBeCloseTo(65.358738, 5)
    expect(distanceToPolygon({ lng: -121.999, lat: 54 }, geometry, 'haversine')).toBe(0)
    const boundary: GeoJSON.Polygon = { type: 'Polygon', coordinates: [box(-0.01, -0.01, 0.005, 0.02)] }
    expect(distanceToPolygon({ lng: 0.005, lat: 0.005 }, boundary, 'haversine')).toBe(0)
    expect(distanceToPolygon({ lng: 0.005000001, lat: 0.005 }, boundary, 'haversine')).toBeGreaterThan(0)
  })

  it('respects holes, component gaps, repeated vertices and interior centres', () => {
    const outer = box(-122.02, 53.98, -121.98, 54.02)
    outer.splice(2, 0, outer[1])
    const hole = box(-122.002, 53.99, -121.998, 54.01)
    const geometry: GeoJSON.MultiPolygon = {
      type: 'MultiPolygon',
      coordinates: [[outer, hole], [box(-122.1, 53.9, -122.08, 53.95)]],
    }
    expect(distanceToPolygon(origin, geometry, 'haversine')).toBeCloseTo(130.717476, 5)
    expect(distanceToPolygon({ lng: -122.01, lat: 54 }, geometry)).toBe(0)
    expect(distanceToPolygon({ lng: -122.09, lat: 53.92 }, geometry)).toBe(0)
    expect(distanceToPolygon({ lng: -122.06, lat: 53.98 }, geometry)).toBeGreaterThan(2000)
  })

  it('projects diagonal segments with the local longitude scale and clamps to endpoints', () => {
    const scale = metersPerDegree(origin.lat)
    const triangle = [
      [100, 0],
      [0, 100],
      [100, 100],
      [100, 0],
    ].map(([x, y]) => [origin.lng + x / scale.lng, origin.lat + y / scale.lat])
    expect(distanceToPolygon(origin, { type: 'Polygon', coordinates: [triangle] })).toBeCloseTo(Math.sqrt(5000), 6)
    const corner: GeoJSON.Polygon = { type: 'Polygon', coordinates: [box(-121.999, 54.001, -121.998, 54.002)] }
    const vertex = nearestFeature(origin, [point(-121.999, 54.001)])
    expect(distanceToPolygon(origin, corner, 'haversine')).toBeCloseTo(vertex!.metres, 6)
  })
})

describe('nearest indexed feature', () => {
  it('expands beyond a diagonal hit until closer records outside the box are ruled out', () => {
    const far = point(0.0004, 0.0004)
    const near = point(0.00049, 0)
    let calls = 0
    const closest = nearestFeature({ lng: 0, lat: 0 }, ([, , east]) => {
      calls++
      return [far, near].filter((f) => f.geometry.coordinates[0] <= east)
    })
    expect(calls).toBe(2)
    expect(closest?.feature).toBe(near)
    expect(closest?.metres).toBeCloseTo(54.4855, 3)
  })

  it('supports date-line point searches and terminates empty or invalid searches', () => {
    const near = point(-179.9999, 54)
    const result = nearestFeature({ lng: 179.9999, lat: 54 }, ([west]) => (west === -180 ? [near] : []))
    expect(result?.metres).toBeCloseTo(13.07175, 4)
    expect(nearestFeature(origin, () => [])).toBeNull()
    expect(nearestFeature({ lng: NaN, lat: 45 }, [near])).toBeNull()
  })
})
