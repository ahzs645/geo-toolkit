import { describe, expect, it } from 'vitest'
import { coordinateSystem, systemFromGeoKeys } from './coordinate-systems'

const albers = {
  GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1, GTCitationGeoKey: 'My Albers|', GeographicTypeGeoKey: 4269, GeogAngularUnitsGeoKey: 9102,
  ProjectedCSTypeGeoKey: 32767, ProjectionGeoKey: 32767, ProjCoordTransGeoKey: 11, ProjLinearUnitsGeoKey: 9001,
  ProjStdParallel1GeoKey: 50, ProjStdParallel2GeoKey: 58.5, ProjNatOriginLatGeoKey: 45, ProjNatOriginLongGeoKey: -126, ProjFalseEastingGeoKey: 1_000_000, ProjFalseNorthingGeoKey: 0,
} // prettier-ignore
const place: [number, number] = [-122.75, 53.92]
const near = (a: number[], b: number[], digits = 3) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits))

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
