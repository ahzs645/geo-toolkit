import type { Geometry } from 'geojson'
import { describe, expect, it } from 'vitest'
import { coordinateSystem, mapPositions } from '../coordinate-systems'
import { centroidOf, geometryAttribute, planarRefusal, type GeometryProperty } from './geometry-attributes'

const albers = coordinateSystem(3005)!
const wgs = coordinateSystem(4326)!
const box = (x: number, y: number, size: number) => [[x, y], [x, y + size], [x + size, y + size], [x + size, y], [x, y]] // prettier-ignore
const holed: Geometry = { type: 'Polygon', coordinates: [box(1e6, 6e5, 1000), box(1000100, 600100, 100).reverse()] }
const get = (g: Geometry, p: GeometryProperty, unit?: 'Hectares' | 'US Survey Feet', system = albers) =>
  geometryAttribute(g, p, { system, unit })

describe('coordinate systems', () => {
  const albersOfSouthAmerica =
    'PROJCS["South_America_Albers_Equal_Area_Conic",GEOGCS["GCS_South_American_1969",DATUM["D_South_American_1969",SPHEROID["GRS_1967_Truncated",6378160.0,298.25]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Albers"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-60.0],PARAMETER["Standard_Parallel_1",-5.0],PARAMETER["Standard_Parallel_2",-42.0],PARAMETER["Latitude_Of_Origin",-32.0],UNIT["Meter",1.0]]'
  it('reads them by code and by text, both ways', () => {
    const system = coordinateSystem(albersOfSouthAmerica)!
    expect(system).toMatchObject({ name: 'South_America_Albers_Equal_Area_Conic', kind: 'projected', metres: 1 })
    const [x, y] = system.fromLngLat(-63, -11)
    const [lng, lat] = system.toLngLat(x, y)
    expect([lng, lat].map((v) => +v.toFixed(9))).toEqual([-63, -11])
    expect(coordinateSystem(32610)).toMatchObject({ name: 'WGS_1984_UTM_Zone_10N', kind: 'projected' })
    expect(coordinateSystem(26910)!.fromLngLat(-123, 0)[0]).toBeCloseTo(500_000, 3)
    expect(wgs.kind).toBe('geographic')
  })
  it('knows feet', () => {
    const feet = albersOfSouthAmerica.replace('"Meter",1.0', '"Foot_US",0.3048006096012192')
    expect(coordinateSystem(feet)!.metres).toBeCloseTo(0.3048006096, 9)
  })
  it('says so when it cannot', () => {
    expect(coordinateSystem(999)).toBeNull()
    expect(coordinateSystem('PROJCS["Odd",PROJECTION["Not_A_Projection"]]')).toBeNull()
  })
})

describe('geometry attributes', () => {
  it('measures on the plane, holes left out', () => {
    expect(get(holed, 'AREA')).toBeCloseTo(990_000, 6)
    expect(get(holed, 'AREA', 'Hectares')).toBeCloseTo(99, 9)
    expect(get(holed, 'PERIMETER_LENGTH')).toBeCloseTo(4400, 6)
    expect(get(holed, 'PERIMETER_LENGTH', 'US Survey Feet')).toBeCloseTo((4400 * 3937) / 1200, 6)
    expect(get(holed, 'HOLE_COUNT')).toBe(1)
    expect(get(holed, 'POINT_COUNT')).toBe(10)
  })
  it('measures on the ground from either kind of coordinates', () => {
    // BC Albers keeps areas, so the two agree but for the difference of NAD83 and WGS 1984's ellipsoids.
    expect(get(holed, 'AREA_GEODESIC')! / 990_000).toBeCloseTo(1, 6)
    const wide: Geometry = { type: 'Polygon', coordinates: [box(1.2e6, 9e5, 100_000)] }
    expect(get(wide, 'AREA_GEODESIC')! / 1e10).toBeCloseTo(1, 5)
    const degrees = mapPositions(holed, albers.toLngLat)
    expect(get(degrees, 'AREA_GEODESIC', 'Hectares', wgs)).toBeCloseTo(99, 3)
    // One degree of latitude from the equator on WGS 1984.
    expect(get({ type: 'LineString', coordinates: [[0, 0], [0, 1]] }, 'LENGTH_GEODESIC', undefined, wgs)).toBeCloseTo(110_574.389, 2) // prettier-ignore
  })
  it('finds the centre of mass', () => {
    const [x, y] = centroidOf(holed)!
    // The hole's centre is 350 m from the square's: it pushes the centre away by 350 x 0.01 / 0.99.
    expect(x - 1e6).toBeCloseTo(500 + 3.5 / 0.99, 6)
    expect(y - 6e5).toBeCloseTo(500 + 3.5 / 0.99, 6)
    expect(centroidOf({ type: 'LineString', coordinates: [[0, 0], [10, 0], [10, 30]] })).toEqual([8.75, 11.25]) // prettier-ignore
    expect(centroidOf({ type: 'MultiPoint', coordinates: [[0, 0], [4, 2]] })).toEqual([2, 1]) // prettier-ignore
  })
  it('reads ends, bearings and extents of lines', () => {
    const line: Geometry = { type: 'MultiLineString', coordinates: [[[0, 0], [5, 5]], [[5, 5], [10, 0]]] } // prettier-ignore
    expect(['LINE_START_X', 'LINE_END_X', 'LINE_BEARING', 'EXTENT_MAX_Y', 'PART_COUNT'].map((p) => get(line, p as GeometryProperty))).toEqual([0, 10, 90, 5, 2]) // prettier-ignore
  })
  it('has nothing for a feature without a shape', () => {
    expect(geometryAttribute(null, 'POINT_X', { system: wgs })).toBeNull()
    expect(get({ type: 'Point', coordinates: [1, 2] }, 'POINT_Z')).toBeNull()
  })
  it('refuses planar sizes in degrees and on Web Mercator, as ArcGIS does', () => {
    expect(planarRefusal('AREA', wgs)).toContain('Choose Area (geodesic)')
    expect(planarRefusal('LENGTH', coordinateSystem(3857)!)).toContain('Web Mercator')
    expect(planarRefusal('AREA', albers)).toBeNull()
    expect(planarRefusal('CENTROID_X', wgs)).toBeNull()
  })
})
