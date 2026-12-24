/** The ground within a distance of each feature, as ArcGIS's Pairwise Buffer and Buffer make it. */
import proj4 from 'proj4'
import type { Feature, Geometry, MultiPolygon, Polygon } from 'geojson'
import BufferOp from 'jsts/org/locationtech/jts/operation/buffer/BufferOp.js'
import type { LngLat } from '../calculations/geodesic.js'
import { geometryBounds } from '../calculations/geo.js'
import { freeName, fieldNames } from './fields.js'
import {
  DEGREE_RESOLUTION,
  dissolveLayer,
  METRE_RESOLUTION,
  type OverlayLayer,
  type OverlayResult,
  type Row,
} from './overlay.js'
import { reader, writer } from './planar.js'
import type { Coordinates } from './units.js'

/** Steps in a quarter circle. A full circle of 128 sides has 0.04% less area than a true one. */
const quarter = 32

function mapped<G extends Geometry>(geometry: G, to: (at: LngLat) => LngLat): G {
  const walk = (c: unknown): unknown =>
    Array.isArray(c) && typeof c[0] === 'number' ? to([c[0], c[1]]) : (c as unknown[]).map(walk)
  return 'coordinates' in geometry ? { ...geometry, coordinates: walk(geometry.coordinates) } : geometry
}
const area = (geometry: Geometry): geometry is Polygon | MultiPolygon => geometry.type.endsWith('Polygon')
/** The ground within `metres` of a shape, or null where a negative distance leaves nothing of it. */
function around(geometry: Geometry, metres: number, coordinates: Coordinates): Polygon | MultiPolygon | null {
  const grow = (g: Geometry) => writer.write(BufferOp.bufferOp(reader.read(g), metres, quarter)) as Geometry
  // JSTS writes an empty polygon as one empty ring.
  const some = (g: Geometry) => (area(g) && g.coordinates[0]?.length ? g : null)
  if (coordinates === 'metres') return some(grow(geometry))
  // Degrees are not a distance. Metres on a plane that touches the ground at the middle of this one shape are,
  // which is what ArcGIS's geodesic buffers of longitude and latitude come to at these sizes.
  const [west, south, east, north] = geometryBounds(geometry)!
  const lng = (west + east) / 2
  const plane = proj4(
    '+proj=longlat +datum=WGS84 +no_defs',
    `+proj=aeqd +lat_0=${(south + north) / 2} +lon_0=${lng} +datum=WGS84 +units=m +no_defs`,
  )
  const grown = some(grow(mapped(geometry, (at) => plane.forward(at) as LngLat)))
  return (
    grown &&
    mapped(grown, (at) => {
      const [x, y] = plane.inverse(at)
      // Over the date line a ring goes on past 180 rather than jumping round the world.
      return [x + 360 * Math.round((lng - x) / 360), y]
    })
  )
}
const wholeNumber = /^-?\d{1,15}$/

export interface BufferOptions {
  /** How far; less than 0 shrinks polygons. */
  metres: number
  /** Buffers of degrees are measured in metres on the ground around each feature. */
  coordinates: Coordinates
  /** One shape for all, without attributes. Otherwise each buffer keeps its feature's. */
  dissolve?: boolean
}
export interface BufferResult extends OverlayResult {
  /** Polygons too narrow for a distance below 0: nothing is left of them. */
  lost: number
}
/** Adds `BUFF_DIST` in metres and `ORIG_FID`, the feature's id or its place from 1. */
export function bufferLayer(
  input: OverlayLayer,
  { metres, coordinates, dissolve = false }: BufferOptions,
): BufferResult {
  if (!metres || !Number.isFinite(metres)) throw Error('A buffer needs a distance other than 0.')
  const resolution = coordinates === 'metres' ? METRE_RESOLUTION : DEGREE_RESOLUTION
  // Dissolving each feature by its own number changes none of them, but repairs polygons that cross themselves.
  const clean = dissolveLayer(
    { name: input.name, features: input.features.map((f, n) => ({ ...f, id: f.id ?? n + 1, properties: { n } })) },
    { resolution, fields: ['n'] },
  )
  const columns = fieldNames(input.features)
  const from = freeName('ORIG_FID', columns)
  const reach = freeName('BUFF_DIST', columns)
  const numbered = input.features.every((f, n) => wholeNumber.test(String(f.id ?? n + 1)))
  let lost = 0
  const buffers = clean.collection.features.flatMap((f): Feature<Geometry, Row>[] => {
    const geometry = around(f.geometry, metres, coordinates)
    if (!geometry) {
      lost++
      return []
    }
    const n = Number(f.properties.n)
    const source = input.features[n]
    const id = source.id ?? n + 1
    return [
      {
        type: 'Feature',
        geometry,
        properties: { ...source.properties, [reach]: metres, [from]: numbered ? Number(id) : id },
      },
    ]
  })
  const collection =
    dissolve && buffers.length
      ? dissolveLayer({ name: input.name, features: buffers }, { resolution }).collection
      : { type: 'FeatureCollection' as const, features: buffers }
  return { ...clean, collection, lost }
}
