/**
 * Coordinate systems by EPSG code or by the text a file describes them with (WKT), for turning coordinates into
 * and out of longitude and latitude. Datum shifts that need grid files are not made: places can be off by the
 * difference between two datums, lengths and areas are not. DOM- and network-free.
 */
import type { Geometry, Position } from 'geojson'
import proj4 from 'proj4'

export type CoordinateSystem = {
  name: string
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

/** Null when the code is not in `knownSystems`, or the text describes a projection that cannot be worked out. */
export function coordinateSystem(of: number | string): CoordinateSystem | null {
  const known = typeof of === 'number' ? knownSystems.find((s) => s.epsg === of) : null
  const definition = typeof of === 'string' ? of : known?.definition
  if (!definition) return null
  try {
    const { projName, to_meter } = new proj4.Proj(definition) as unknown as { projName: string; to_meter?: number }
    const both = proj4('EPSG:4326', definition)
    const geographic = projName === 'longlat'
    return {
      name: known?.name ?? /^\w+\["([^"]+)"/.exec(definition)?.[1] ?? 'Unknown',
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
    const plain = text && (/(?:PCS Name|GCS Name)\s*=\s*([^|]+)/.exec(text)?.[1].trim() ?? text)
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
