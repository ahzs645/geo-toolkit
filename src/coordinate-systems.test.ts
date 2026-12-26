import { describe, expect, it } from 'vitest'
import { coordinateSystem, systemFromGeoKeys } from './coordinate-systems'

const albers = {
  GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, GTCitationGeoKey: 'My Albers|', GeographicTypeGeoKey: 4269, GeogAngularUnitsGeoKey: 9102,
  ProjectedCSTypeGeoKey: 32767, ProjectionGeoKey: 32767, ProjCoordTransGeoKey: 11, ProjLinearUnitsGeoKey: 9001,
  ProjStdParallel1GeoKey: 50, ProjStdParallel2GeoKey: 58.5, ProjNatOriginLatGeoKey: 45, ProjNatOriginLongGeoKey: -126, ProjFalseEastingGeoKey: 1_000_000, ProjFalseNorthingGeoKey: 0,
} // prettier-ignore
const place: [number, number] = [-122.75, 53.92]
const near = (a: number[], b: number[], digits = 3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits))

describe('coordinateSystem', () => {
  // As PROJ 9 places them.
  it.each([
    [32145, [-72.7, 44.5], [484094.655, 222216.503], 'NAD_1983_StatePlane_Vermont_FIPS_4400', 1],
    [2246, [-85.7, 38.2], [1223745.185, 258192.601], 'NAD_1983_StatePlane_Kentucky_North_FIPS_1601_Feet', 1200 / 3937],
    [2222, [-110, 33], [751095.759, 727571.782], 'NAD_1983_StatePlane_Arizona_East_FIPS_0201_Feet_Intl', 0.3048],
  ] as const)('knows the state plane system %i', (epsg, [lng, lat], at, name, metres) => {
    const system = coordinateSystem(epsg)!
    expect(system.name).toBe(name)
    expect(system.metres).toBeCloseTo(metres, 9)
    near(system.fromLngLat(lng, lat), [...at], 2)
  })
})
describe('systemFromGeoKeys', () => {
  it('places an Albers that is spelled out as the one with a code', () => {
    const { definition, name, metres } = systemFromGeoKeys(albers)!
    expect([name, metres]).toEqual(['My Albers', 1])
    near(coordinateSystem(definition)!.fromLngLat(...place), coordinateSystem(3005)!.fromLngLat(...place))
  })
  it('takes coordinates and false origins in feet', () => {
    const feet = (unit: number, metres: number) => {
      const system = systemFromGeoKeys({
        ...albers,
        ProjLinearUnitsGeoKey: unit,
        ProjFalseEastingGeoKey: 1_000_000 / metres,
      })!
      expect(system.metres).toBeCloseTo(metres, 12)
      near(coordinateSystem(system.definition)!.fromLngLat(...place).map((v) => v * metres), coordinateSystem(3005)!.fromLngLat(...place)) // prettier-ignore
    }
    feet(9002, 0.3048)
    feet(9003, 1200 / 3937)
  })
  it('knows a UTM zone by its number and by its parts', () => {
    const plain = { ...albers, ProjCoordTransGeoKey: undefined }
    const parts = {
      ...plain,
      ProjCoordTransGeoKey: 1,
      ProjNatOriginLatGeoKey: 0,
      ProjNatOriginLongGeoKey: -123,
      ProjFalseEastingGeoKey: 500_000,
      ProjScaleAtNatOriginGeoKey: 0.9996,
    }
    for (const keys of [{ ...plain, ProjectionGeoKey: 16010 }, parts])
      near(
        coordinateSystem(systemFromGeoKeys(keys)!.definition)!.fromLngLat(...place),
        coordinateSystem(26910)!.fromLngLat(...place),
        2,
      )
  })
  it('reads the description ArcGIS puts into the citation', () => {
    const wkt =
      'PROJCS["Block_Albers",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Albers"],PARAMETER["False_Easting",1000000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-126.0],PARAMETER["Standard_Parallel_1",50.0],PARAMETER["Standard_Parallel_2",58.5],PARAMETER["Latitude_Of_Origin",45.0],UNIT["Meter",1.0]]'
    const system = systemFromGeoKeys({
      GTModelTypeGeoKey: 1,
      ProjectedCSTypeGeoKey: 32767,
      PCSCitationGeoKey: 'ESRI PE String = ' + wkt + '|',
    })!
    expect(system.name).toBe('Block Albers')
    near(coordinateSystem(system.definition)!.fromLngLat(...place), coordinateSystem(3005)!.fromLngLat(...place))
  })
  it('says nothing where a part is missing', () => {
    expect(systemFromGeoKeys({ ...albers, ProjStdParallel1GeoKey: undefined })).toBeNull()
    expect(systemFromGeoKeys({ ...albers, GeographicTypeGeoKey: undefined })).toBeNull()
    expect(systemFromGeoKeys({ ...albers, ProjCoordTransGeoKey: 3 })).toBeNull()
    expect(systemFromGeoKeys({})).toBeNull()
  })
  it('takes degrees with an ellipsoid of its own', () => {
    const system = systemFromGeoKeys({
      GTModelTypeGeoKey: 2,
      GeographicTypeGeoKey: 32767,
      GeogSemiMajorAxisGeoKey: 6378137,
      GeogInvFlatteningGeoKey: 298.257222101,
    })!
    expect(system.kind).toBe('geographic')
    near(coordinateSystem(system.definition)!.fromLngLat(...place), place, 6)
  })
})

describe('coordinateSystem', () => {
  // Worked out with PROJ.
  const known: [code: number, lng: number, lat: number, x: number, y: number][] = [
    [2193, 174.77, -41.29, 1748208.43, 5427538.51],
    [27700, -3.19, 55.95, 325784.75, 673635.77],
    [3395, -60, 45, -6679169.45, 5591295.92],
    [3347, -79, 43.7, 7254782.34, 940182.98],
    [102001, -79, 43.7, 1379760.37, 576856.15],
    [102002, -79, 43.7, 1386121.08, 603982.66],
    [102003, -100, 40, -338390.59, 287313.88],
    [102004, -100, 40, -339643.78, 117899.33],
    [102008, -100, 40, -321422.38, 6782.16],
    [5070, -100, 40, -338390.59, 1894100.14],
    [54030, 30, 20, 2783854.99, 2139038.32],
    [8857, 30, 20, 2791507.65, 2543374.08],
    [25832, 9, 50, 500000, 5538630.7],
    [28355, 147, -37, 500000, 5905127.63],
    [7855, 147, -37, 500000, 5905127.63],
    [6350, -105.2, 40.1, -776229.75, 1935784.05],
    [2949, -71.2, 48.4, 252972.68, 5362605.74],
    [2952, -79.4, 43.7, 312860.12, 4840010.39],
    [2953, -66.1, 45.9, 2531039.14, 7433390.33],
    [3400, -114.2, 54.3, 552040.5, 6014787.97],
    [3403, -114.2, 54.3, 52040.5, 6014787.97],
    [3979, -113.5, 53.5, -1192241.06, 671294.12],
    [3310, -121.5, 38.6, -130486.3, 65910.94],
    [2992, -123.07, 44.05, 636891.19, 848943.51],
    [3174, -83, 42.3, 1120031.66, 637419.31],
    [2154, 2.35, 48.85, 652301.56, 6861302.73],
    [3006, 18.07, 59.33, 674647.88, 6580824.58],
    [3067, 24.94, 60.17, 385700.42, 6672126.74],
    [2180, 21.01, 52.23, 637231.09, 486786.39],
  ]
  it.each(known)('places a point in %i', (code, lng, lat, x, y) => {
    const system = coordinateSystem(code)!
    // The British datum is moved by seven parameters, good to some metres; Robinson's table is read a little differently.
    near(system.fromLngLat(lng, lat).map((v) => v / 100), [x / 100, y / 100], code === 27700 || code === 54030 ? 0 : 3) // prettier-ignore
    near(system.toLngLat(...system.fromLngLat(lng, lat)), [lng, lat], 6)
  })
  it('takes the older codes of Web Mercator, and none it does not know', () => {
    near(coordinateSystem(102100)!.fromLngLat(-122, 49), coordinateSystem(3857)!.fromLngLat(-122, 49))
    expect(coordinateSystem(999999)).toBeNull()
  })
})
