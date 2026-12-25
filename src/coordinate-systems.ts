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
