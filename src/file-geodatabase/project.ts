import type { Position } from 'geojson'
import proj4 from 'proj4'

/**
 * Coordinate systems this module turns into each other. All are on NAD83 or WGS84, which PROJ also takes as one
 * without grids, so nothing here can be metres off for want of a datum shift. Any other pair is left to GDAL.
 */
function definition(epsg: number): string | null {
  if (epsg === 4326) return '+proj=longlat +datum=WGS84 +no_defs'
  if (epsg === 4269) return '+proj=longlat +datum=NAD83 +no_defs'
  if (epsg === 3857)
    return '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs'
  if (epsg === 3005)
    return '+proj=aea +lat_1=50 +lat_2=58.5 +lat_0=45 +lon_0=-126 +x_0=1000000 +y_0=0 +datum=NAD83 +units=m +no_defs'
  if (epsg >= 26901 && epsg <= 26923) return `+proj=utm +zone=${epsg - 26900} +datum=NAD83 +units=m +no_defs`
  if (epsg >= 32601 && epsg <= 32660) return `+proj=utm +zone=${epsg - 32600} +datum=WGS84 +units=m +no_defs`
  return null
}

const NAMES: Record<number, string> = {
  3005: 'NAD83 / BC Albers',
  4326: 'WGS 84',
  4269: 'NAD83',
  3857: 'WGS 84 / Pseudo-Mercator',
}
/** The usual name of a coordinate system, or the one its definition gives. */
export function nameOf(epsg: number | null, wkt: string | null): string | null {
  if (epsg && NAMES[epsg]) return NAMES[epsg]
  if (epsg && epsg >= 26901 && epsg <= 26923) return `NAD83 / UTM zone ${epsg - 26900}N`
  const name = wkt && /^\w+\["([^"]+)"/.exec(wkt)?.[1]
  return name ? name.replace(/_/g, ' ') : wkt ? 'Custom CRS' : null
}

export type Project = (x: number, y: number) => [number, number]

/** Null when the two need more than this module knows. */
export function projection(from: number, to: number): Project | null {
  if (from === to) return (x, y) => [x, y]
  const [a, b] = [definition(from), definition(to)]
  if (!a || !b) return null
  const both = proj4(a, b)
  return (x, y) => both.forward([x, y])
}

/** The box around a box's outline in another system; edges bend, so points along them count too. */
export function projectBox(box: [number, number, number, number], project: Project): [number, number, number, number] {
  const out: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
  const STEPS = 32
  for (let i = 0; i <= STEPS; i++) {
    const x = box[0] + ((box[2] - box[0]) * i) / STEPS
    const y = box[1] + ((box[3] - box[1]) * i) / STEPS
    for (const [px, py] of [project(x, box[1]), project(x, box[3]), project(box[0], y), project(box[2], y)]) {
      out[0] = Math.min(out[0], px)
      out[1] = Math.min(out[1], py)
      out[2] = Math.max(out[2], px)
      out[3] = Math.max(out[3], py)
    }
  }
  // Between the points an edge can bow out by a little more.
  const spare = [(out[2] - out[0]) / 100, (out[3] - out[1]) / 100]
  return [out[0] - spare[0], out[1] - spare[1], out[2] + spare[0], out[3] + spare[1]]
}

type Box = [number, number, number, number]
const within = (p: Position, b: Box) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]

/** Whether a segment enters a box: clipped to each side in turn, something is left. */
function segmentTouches(a: Position, b: Position, box: Box): boolean {
  let [enter, leave] = [0, 1]
  for (const axis of [0, 1]) {
    const run = b[axis] - a[axis]
    if (run === 0) {
      if (a[axis] < box[axis] || a[axis] > box[axis + 2]) return false
      continue
    }
    const [s, t] = [(box[axis] - a[axis]) / run, (box[axis + 2] - a[axis]) / run]
    enter = Math.max(enter, Math.min(s, t))
    leave = Math.min(leave, Math.max(s, t))
  }
  return enter <= leave
}
const lineTouches = (line: Position[], box: Box) =>
  line.some((p, i) => within(p, box) || (i > 0 && segmentTouches(line[i - 1], p, box)))

/** Whether a shape has anything in a box, not just its bounds. */
export function touches(geometry: GeoJSON.Geometry, box: Box): boolean {
  switch (geometry.type) {
    case 'Point':
      return within(geometry.coordinates, box)
    case 'MultiPoint':
      return geometry.coordinates.some((p) => within(p, box))
    case 'LineString':
      return lineTouches(geometry.coordinates, box)
    case 'MultiLineString':
      return geometry.coordinates.some((line) => lineTouches(line, box))
    case 'Polygon':
      return touches({ type: 'MultiPolygon', coordinates: [geometry.coordinates] }, box)
    case 'MultiPolygon':
      return geometry.coordinates.some((rings) => {
        if (rings.some((ring) => lineTouches(ring, box))) return true
        // No edge enters the box: it is all inside the area, or all outside it.
        let inside = false
        for (const ring of rings)
          for (let i = 1; i < ring.length; i++) {
            const [a, b] = [ring[i - 1], ring[i]]
            if (a[1] > box[1] !== b[1] > box[1] && box[0] < ((b[0] - a[0]) * (box[1] - a[1])) / (b[1] - a[1]) + a[0])
              inside = !inside
          }
        return inside
      })
    default:
      return geometry.geometries.some((g) => touches(g, box))
  }
}
