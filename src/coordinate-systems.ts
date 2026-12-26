/**
 * Coordinate systems by EPSG code or by the text a file describes them with (WKT), for turning coordinates into
 * and out of longitude and latitude. Datum shifts that need grid files are not made: places can be off by the
 * difference between two datums, lengths and areas are not. DOM- and network-free.
 */
import type { Geometry, Position } from 'geojson'
import proj4 from 'proj4'
import { statePlanes } from './state-plane.js'

export type CoordinateSystem = {
  name: string
  /** For proj4: a PROJ string, or the description the file gave. */
  definition: string
  kind: 'geographic' | 'projected'
  /** Metres in one unit of a projected system; 1 for degrees. */
  metres: number
  fromLngLat(lng: number, lat: number): [number, number]
  toLngLat(x: number, y: number): [number, number]
}

const utm = (zone: number, datum: 'NAD83' | 'WGS84') => `+proj=utm +zone=${zone} +datum=${datum} +units=m +no_defs`
/** The systems known by code, with the names ArcGIS gives them, the most used first. */
export const knownSystems: { epsg: number; name: string; definition: string }[] = [
  { epsg: 4326, name: 'GCS_WGS_1984', definition: '+proj=longlat +datum=WGS84 +no_defs' },
  { epsg: 4269, name: 'GCS_North_American_1983', definition: '+proj=longlat +datum=NAD83 +no_defs' },
  {
    epsg: 3857,
    name: 'WGS_1984_Web_Mercator_Auxiliary_Sphere',
    definition:
      '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs',
  },
  {
    epsg: 3005,
    name: 'NAD_1983_BC_Environment_Albers',
    definition:
      '+proj=aea +lat_1=50 +lat_2=58.5 +lat_0=45 +lon_0=-126 +x_0=1000000 +y_0=0 +datum=NAD83 +units=m +no_defs',
  },
  ...Array.from({ length: 23 }, (_, i) => ({ epsg: 26901 + i, name: `NAD_1983_UTM_Zone_${i + 1}N`, definition: utm(i + 1, 'NAD83') })), // prettier-ignore
  ...Array.from({ length: 60 }, (_, i) => ({ epsg: 32601 + i, name: `WGS_1984_UTM_Zone_${i + 1}N`, definition: utm(i + 1, 'WGS84') })), // prettier-ignore
  ...Array.from({ length: 60 }, (_, i) => ({ epsg: 32701 + i, name: `WGS_1984_UTM_Zone_${i + 1}S`, definition: utm(i + 1, 'WGS84') + ' +south' })), // prettier-ignore
]

const zones = (from: number, first: number, last: number, name: string, rest: string): [number, string, string][] =>
  Array.from({ length: last - first + 1 }, (_, i) => [from + first + i, name + (first + i), `+proj=utm +zone=${first + i} ${rest} +units=m +no_defs`]) // prettier-ignore
const grs80 = '+ellps=GRS80 +towgs84=0,0,0'
const metres = '+units=m +no_defs'
/** Systems that maps often come in, by EPSG code or Esri's own (102003, 54030…). Not offered in lists. */
const otherSystems = new Map(
  (
    [
      [2193, 'NZGD_2000_New_Zealand_Transverse_Mercator', `+proj=tmerc +lat_0=0 +lon_0=173 +k=0.9996 +x_0=1600000 +y_0=10000000 ${grs80} ${metres}`],
      [27700, 'British_National_Grid', `+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 ${metres}`],
      [3395, 'WGS_1984_World_Mercator', `+proj=merc +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 ${metres}`],
      [3347, 'NAD_1983_Statistics_Canada_Lambert', `+proj=lcc +lat_1=49 +lat_2=77 +lat_0=63.390675 +lon_0=-91.8666666666667 +x_0=6200000 +y_0=3000000 +datum=NAD83 ${metres}`],
      [102001, 'Canada_Albers_Equal_Area_Conic', `+proj=aea +lat_1=50 +lat_2=70 +lat_0=40 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 ${metres}`],
      [102002, 'Canada_Lambert_Conformal_Conic', `+proj=lcc +lat_1=50 +lat_2=70 +lat_0=40 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 ${metres}`],
      [102003, 'USA_Contiguous_Albers_Equal_Area_Conic', `+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=37.5 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 ${metres}`],
      [102004, 'USA_Contiguous_Lambert_Conformal_Conic', `+proj=lcc +lat_1=33 +lat_2=45 +lat_0=39 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 ${metres}`],
      [102008, 'North_America_Albers_Equal_Area_Conic', `+proj=aea +lat_1=20 +lat_2=60 +lat_0=40 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 ${metres}`],
      ...[5070, 102039].map((code) => [code, 'NAD_1983_Contiguous_USA_Albers', `+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=23 +lon_0=-96 +x_0=0 +y_0=0 +datum=NAD83 ${metres}`]),
      [6350, 'NAD_1983_2011_Contiguous_USA_Albers', `+proj=aea +lat_1=29.5 +lat_2=45.5 +lat_0=23 +lon_0=-96 +x_0=0 +y_0=0 ${grs80} ${metres}`],
      // Provinces, states and countries that give out their lidar in these.
      ...[3, 4, 5, 6, 7, 8, 9, 10].map((zone) => [2942 + zone, 'NAD_1983_CSRS_MTM_' + zone, `+proj=tmerc +lat_0=0 +lon_0=${-49.5 - 3 * zone} +k=0.9999 +x_0=304800 +y_0=0 ${grs80} ${metres}`]),
      [2953, 'NAD_1983_CSRS_New_Brunswick_Stereographic', `+proj=sterea +lat_0=46.5 +lon_0=-66.5 +k=0.999912 +x_0=2500000 +y_0=7500000 ${grs80} ${metres}`],
      ...([[3400, '10TM_AEP_Forest', 500000], [3401, '10TM_AEP_Resource', 0], [3402, 'CSRS_10TM_AEP_Forest', 500000], [3403, 'CSRS_10TM_AEP_Resource', 0]] as const).map(([code, name, east]) => [code, 'NAD_1983_' + name, `+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=${east} +y_0=0 ${grs80} ${metres}`]),
      [3979, 'NAD_1983_CSRS_Canada_Atlas_Lambert', `+proj=lcc +lat_0=49 +lon_0=-95 +lat_1=49 +lat_2=77 +x_0=0 +y_0=0 ${grs80} ${metres}`],
      ...[3310, 6414].map((code) => [code, code === 3310 ? 'NAD_1983_California_Teale_Albers' : 'NAD_1983_2011_California_Teale_Albers', `+proj=aea +lat_1=34 +lat_2=40.5 +lat_0=0 +lon_0=-120 +x_0=0 +y_0=-4000000 ${grs80} ${metres}`]),
      ...[2992, 2994].map((code) => [code, `NAD_1983_${code === 2994 ? 'HARN_' : ''}Oregon_Statewide_Lambert_Feet_Intl`, `+proj=lcc +lat_0=41.75 +lon_0=-120.5 +lat_1=43 +lat_2=45.5 +x_0=399999.9999984 +y_0=0 ${grs80} +units=ft +no_defs`]),
      [3174, 'NAD_1983_Great_Lakes_Basin_Albers', `+proj=aea +lat_0=45.568977 +lon_0=-84.455955 +lat_1=42.122774 +lat_2=49.01518 +x_0=1000000 +y_0=1000000 ${grs80} ${metres}`],
      [2154, 'RGF_1993_Lambert_93', `+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 ${grs80} ${metres}`],
      [3006, 'SWEREF99_TM', `+proj=utm +zone=33 ${grs80} ${metres}`], [3067, 'EUREF_FIN_TM35FIN', `+proj=utm +zone=35 ${grs80} ${metres}`],
      [2180, 'ETRF2000-PL_CS92', `+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 ${grs80} ${metres}`],
      [54030, 'World_Robinson', `+proj=robin +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 ${metres}`],
      ...[8857, 54035].map((code) => [code, 'WGS_1984_Equal_Earth_Greenwich', `+proj=eqearth +lon_0=0 +x_0=0 +y_0=0 +datum=WGS84 ${metres}`]),
      ...[4167, 4258, 4283, 7844, 4617, 6318].map((code) => [code, 'GCS_' + code, `+proj=longlat ${grs80} +no_defs`]),
      ...zones(25800, 28, 38, 'ETRS_1989_UTM_Zone_', grs80),
      ...zones(28300, 48, 58, 'GDA_1994_MGA_Zone_', '+south ' + grs80),
      ...zones(7800, 46, 59, 'GDA2020_MGA_Zone_', '+south ' + grs80),
      ...zones(6329, 1, 19, 'NAD_1983_2011_UTM_Zone_', grs80),
      ...statePlanes,
    ] as [number, string, string][]
  ).map(([epsg, name, definition]) => [epsg, { name, definition }]),
) // prettier-ignore
/** Esri's older codes for a system that EPSG lists. */
const sameAs: Record<number, number> = { 102100: 3857, 102113: 3857, 900913: 3857, 102190: 3005, 3153: 3005 }

/**
 * Null when the code is neither in `knownSystems` nor one of the national grids, state planes and continental projections
 * known besides, or the text describes a projection that cannot be worked out.
 */
export function coordinateSystem(of: number | string): CoordinateSystem | null {
  const code = typeof of === 'number' ? (sameAs[of] ?? of) : null
  const known = code === null ? null : (knownSystems.find((s) => s.epsg === code) ?? otherSystems.get(code))
  const definition = typeof of === 'string' ? of : known?.definition
  if (!definition) return null
  try {
    const { projName, to_meter } = new proj4.Proj(definition) as unknown as { projName: string; to_meter?: number }
    const both = proj4('EPSG:4326', definition)
    const geographic = projName === 'longlat'
    return {
      name: known?.name ?? /^\w+\["([^"]+)"/.exec(definition)?.[1] ?? 'Unknown',
      definition,
      kind: geographic ? 'geographic' : 'projected',
      metres: geographic ? 1 : to_meter || 1,
      fromLngLat: (lng, lat) => both.forward([lng, lat]) as [number, number],
      toLngLat: (x, y) => both.inverse([x, y]) as [number, number],
    }
  } catch {
    return null
  }
}

/** The keys of a GeoTIFF that say where it is, by the names of the GeoTIFF specification without `GeoKey`. */
export type GeoKeys = Record<string, unknown>
// The numbers of the specification: https://docs.ogc.org/is/19-008r4/19-008r4.html
const ELLIPSOIDS: Record<number, string> = { 7030: '+ellps=WGS84', 7019: '+ellps=GRS80', 7008: '+ellps=clrk66', 7012: '+ellps=clrk80', 7001: '+ellps=airy', 7004: '+ellps=bessel', 7022: '+ellps=intl' } // prettier-ignore
/** The datums a grid is not needed for. NAD27 is moved by its mean shift over North America. */
const NAD27 = '+ellps=clrk66 +towgs84=-8,160,176'
const GRS80 = '+ellps=GRS80 +towgs84=0,0,0'
const DATUMS: Record<number, string> = {
  4326: '+datum=WGS84', 6326: '+datum=WGS84', 4267: NAD27, 6267: NAD27,
  4269: GRS80, 6269: GRS80, 4258: GRS80, 6258: GRS80, 4617: GRS80, 6140: GRS80, 4283: GRS80, 6283: GRS80, 6318: GRS80, 4759: GRS80, 7844: GRS80, 8252: GRS80,
} // prettier-ignore
const UNITS: Record<number, number> = { 9001: 1, 9002: 0.3048, 9003: 1200 / 3937, 9036: 1000 }
const DEGREE = 180 / Math.PI
/** Projection methods: the PROJ name, then the PROJ parameter each key gives. */
const ORIGIN = { NatOriginLat: 'lat_0', NatOriginLong: 'lon_0', FalseEasting: 'x_0', FalseNorthing: 'y_0' }
const CENTRE = { ...ORIGIN, CenterLat: 'lat_0', CenterLong: 'lon_0', FalseOriginLat: 'lat_0', FalseOriginLong: 'lon_0' }
const CONIC = {
  ...CENTRE,
  FalseOriginEasting: 'x_0',
  FalseOriginNorthing: 'y_0',
  StdParallel1: 'lat_1',
  StdParallel2: 'lat_2',
}
const METHODS: Record<number, [name: string, parameters: Record<string, string>]> = {
  1: ['tmerc', { ...CENTRE, ScaleAtNatOrigin: 'k_0' }],
  7: ['merc', { ...CENTRE, NatOriginLat: '', ScaleAtNatOrigin: 'k_0', StdParallel1: 'lat_ts' }],
  8: ['lcc', CONIC],
  9: ['lcc', { ...CENTRE, ScaleAtNatOrigin: 'k_0' }],
  10: ['laea', CENTRE],
  11: ['aea', CONIC],
  12: ['aeqd', CENTRE],
  14: ['stere', { ...CENTRE, ScaleAtNatOrigin: 'k_0' }],
  15: ['stere', { ...CENTRE, NatOriginLat: 'lat_ts', StraightVertPoleLong: 'lon_0', ScaleAtNatOrigin: 'k_0' }],
  16: ['sterea', { ...CENTRE, ScaleAtNatOrigin: 'k_0' }],
  17: ['eqc', { ...CENTRE, StdParallel1: 'lat_ts' }],
  24: ['sinu', CENTRE],
  28: ['cea', { ...CENTRE, StdParallel1: 'lat_ts' }],
}
/**
 * The system a GeoTIFF spells out key by key, as one without a code of its own does: a state's Albers, a grid in feet.
 * `definition` is for proj4, or `coordinateSystem`. Null when the keys leave something out or the method is not known.
 */
export function systemFromGeoKeys(
  given: GeoKeys,
): { name: string; definition: string; metres: number; kind: CoordinateSystem['kind'] } | null {
  const keys = Object.fromEntries(Object.entries(given).map(([name, value]) => [name.replace(/GeoKey$/, ''), value]))
  const number = (name: string) => (typeof keys[name] === 'number' ? (keys[name] as number) : undefined)
  const words = (...names: string[]) =>
    names.map((name) => keys[name]).filter((text): text is string => typeof text === 'string')
  // ArcGIS writes the whole description into the citation.
  for (const text of words('PCSCitation', 'GTCitation', 'GeogCitation')) {
    const wkt = /ESRI PE String\s*=\s*((?:PROJCS|GEOGCS)\[.*\])/s.exec(text)?.[1]
    const system = wkt && coordinateSystem(wkt)
    if (system)
      return { name: system.name.replace(/_/g, ' '), definition: wkt, metres: system.metres, kind: system.kind }
  }
  const [major, flat, minor] = [number('GeogSemiMajorAxis'), number('GeogInvFlattening'), number('GeogSemiMinorAxis')]
  const shift = Array.isArray(keys.GeogTOWGS84) ? ` +towgs84=${(keys.GeogTOWGS84 as number[]).join(',')}` : ''
  const earth =
    DATUMS[number('GeographicType') ?? 0] ??
    DATUMS[number('GeogGeodeticDatum') ?? 0] ??
    ELLIPSOIDS[number('GeogEllipsoid') ?? 0] ??
    (major && (flat || minor) ? `+a=${major} ${flat ? '+rf=' + flat : '+b=' + minor}` : '')
  if (!earth) return null
  const ground = earth + (earth.includes('towgs84') || earth.includes('datum') ? '' : shift)
  const named = (fallback: string, ...names: string[]) => {
    const text = words(...names)[0]
      ?.replace(/\|\s*$/, '')
      .trim()
    // GDAL writes a description it has read as a name again, without its quotes.
    const plain =
      text && (/(?:PCS Name|GCS Name|(?:PROJCS|GEOGCS)\[)\s*=?\s*"?([^|",]+)/.exec(text)?.[1].trim() ?? text)
    return (plain && !/=|\n/.test(plain) ? plain : fallback).replace(/_/g, ' ')
  }
  const degrees = ({ 9101: DEGREE, 9102: 1, 9105: 0.9 } as Record<number, number>)[number('GeogAngularUnits') ?? 9102]
  if (!degrees) return null
  if (number('GTModelType') === 2)
    return degrees === 1
      ? {
          name: named('Geographic system of the file', 'GeogCitation', 'GTCitation'),
          definition: `+proj=longlat ${ground} +no_defs`,
          metres: 1,
          kind: 'geographic',
        }
      : null
  const unit = number('ProjLinearUnits') ?? 9001
  const metres = UNITS[unit] ?? number('ProjLinearUnitSize')
  if (!metres) return null
  const name = named('Projected system of the file', 'PCSCitation', 'GTCitation')
  const whole = (projection: string) => ({
    name,
    definition: `+proj=${projection} ${ground}${metres === 1 ? ' +units=m' : ` +to_meter=${metres}`} +no_defs`,
    metres,
    kind: 'projected' as const,
  })
  const zone = number('Projection') ?? 0
  if (zone > 16000 && zone <= 16160 && zone % 100 > 0 && zone % 100 <= 60)
    return whole(`utm +zone=${zone % 100}${zone > 16100 ? ' +south' : ''}`)
  const method = METHODS[number('ProjCoordTrans') ?? 0]
  if (!method) return null
  const parameters = new Map<string, number>()
  for (const [key, parameter] of Object.entries(method[1])) {
    const value = number('Proj' + key)
    // Lengths are in the system's own unit in a file, and in metres for PROJ.
    if (value !== undefined && parameter)
      parameters.set(
        parameter,
        /^[xy]_0$/.test(parameter) ? value * metres : parameter === 'k_0' ? value : value * degrees,
      )
  }
  if (method[0] === 'stere' && number('ProjCoordTrans') === 15)
    parameters.set('lat_0', (parameters.get('lat_ts') ?? 90) < 0 ? -90 : 90)
  if (method[1] === CONIC && !parameters.has('lat_1')) return null
  return whole([method[0], ...[...parameters].map(([parameter, value]) => `+${parameter}=${value}`)].join(' '))
}

/** The same shape with every position moved by `project`; heights are kept. */
export function mapPositions<G extends Geometry>(geometry: G, project: (x: number, y: number) => number[]): G {
  const each = (value: unknown): unknown => {
    const list = value as Position | unknown[]
    return typeof list[0] === 'number' ? [...project(list[0], list[1] as number), ...list.slice(2)] : list.map(each)
  }
  if (geometry.type === 'GeometryCollection')
    return { ...geometry, geometries: geometry.geometries.map((g) => mapPositions(g, project)) }
  return { ...geometry, coordinates: each((geometry as Exclude<Geometry, { type: 'GeometryCollection' }>).coordinates) }
}
