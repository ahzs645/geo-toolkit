/**
 * BC Albers (EPSG:3005) and WGS84, for areas measured in hectares on the ground: one definition every
 * calculation shares. DOM- and network-free.
 */
import proj4 from 'proj4'

proj4.defs(
  'EPSG:3005',
  '+proj=aea +lat_1=50 +lat_2=58.5 +lat_0=45 +lon_0=-126 +x_0=1000000 +y_0=0 +datum=NAD83 +units=m +no_defs',
)
const albers = proj4('EPSG:3005', 'EPSG:4326')

export const lngLatToAlbers = (lng: number, lat: number) => albers.inverse([lng, lat]) as [number, number]
export const albersToLngLat = (x: number, y: number) => albers.forward([x, y]) as [number, number]

/**
 * Degrees clockwise from BC Albers' north to true north at a place: about 0 on the central meridian (126° W),
 * and up to about 10° either way across the province.
 */
export function trueNorthAt(x: number, y: number): number {
  const [lng, lat] = albersToLngLat(x, y)
  const [u, v] = lngLatToAlbers(lng, lat + 1e-4)
  return (Math.atan2(u - x, v - y) * 180) / Math.PI
}
