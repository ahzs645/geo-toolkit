import type { Geometry, Position } from 'geojson'

/** A geometry as ArcGIS REST writes it in `f=json`. */
export type EsriGeometry = {
  x?: number | string | null
  y?: number | string | null
  points?: number[][]
  paths?: number[][][]
  rings?: number[][][]
}

/** Twice the signed area: negative for a clockwise ring. */
const turn = (ring: number[][]) => {
  let sum = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
  return sum
}
const inside = ([x, y]: number[], ring: number[][]) => {
  let within = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i]
    const [bx, by] = ring[j]
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within
  }
  return within
}

/**
 * ArcGIS lists a polygon's rings in one flat list, outer rings clockwise and holes the other way. GeoJSON wants
 * each hole with the outer ring it cuts, and the opposite directions.
 */
function polygons(rings: number[][][]): Position[][][] {
  const solid = rings.filter((ring) => ring.length > 3 && turn(ring) !== 0)
  const outers = solid
    .filter((ring) => turn(ring) < 0)
    .map((ring) => ({ ring, size: Math.abs(turn(ring)), parts: [[...ring].reverse()] as Position[][] }))
    .sort((a, b) => a.size - b.size)
  for (const hole of solid.filter((ring) => turn(ring) > 0)) {
    // A hole may touch its outer ring, so most of its corners decide, and the smallest ring around it wins.
    const home = outers.find(({ ring }) => hole.filter((corner) => inside(corner, ring)).length * 2 > hole.length)
    if (home) home.parts.push([...hole].reverse())
    // Without an outer ring it is a polygon someone drew the wrong way round.
    else outers.push({ ring: hole, size: 0, parts: [hole] })
  }
  return outers.map(({ parts }) => parts)
}

/** How many points a line or polygon is drawn with; 1 for any other shape. */
export const pointsIn = (shape: EsriGeometry | null | undefined) =>
  (shape?.rings ?? shape?.paths)?.reduce((all, part) => all + part.length, 0) ?? (shape ? 1 : 0)

/** Null for an empty shape. */
export function fromEsri(shape: EsriGeometry | null | undefined): Geometry | null {
  if (!shape) return null
  if (shape.rings) {
    const parts = polygons(shape.rings)
    if (!parts.length) return null
    return parts.length === 1
      ? { type: 'Polygon', coordinates: parts[0] }
      : { type: 'MultiPolygon', coordinates: parts }
  }
  if (shape.paths) {
    const lines = shape.paths.filter((path) => path.length > 1)
    if (!lines.length) return null
    return lines.length === 1
      ? { type: 'LineString', coordinates: lines[0] }
      : { type: 'MultiLineString', coordinates: lines }
  }
  if (shape.points) return shape.points.length ? { type: 'MultiPoint', coordinates: shape.points } : null
  return typeof shape.x === 'number' && typeof shape.y === 'number'
    ? { type: 'Point', coordinates: [shape.x, shape.y] }
    : null
}
