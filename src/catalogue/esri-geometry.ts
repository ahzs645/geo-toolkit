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
const boxOf = (ring: number[][]) => {
  const box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of ring) {
    if (x < box[0]) box[0] = x
    if (y < box[1]) box[1] = y
    if (x > box[2]) box[2] = x
    if (y > box[3]) box[3] = y
  }
  return box
}
/** Tells whether places are in a ring. Its sides are laid in rows first, so each place is held against a few of them. */
function insideOf(ring: number[][], [, south, , north]: number[]) {
  const rows: number[][] = Array.from({ length: Math.ceil(ring.length / 8) }, () => [])
  const rowOf = (y: number) => Math.min(rows.length - 1, Math.floor(((y - south) / (north - south)) * rows.length))
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [from, to] = [rowOf(ring[i][1]), rowOf(ring[j][1])]
    for (let row = Math.min(from, to); row <= Math.max(from, to); row++) rows[row].push(i)
  }
  return ([x, y]: number[]) => {
    let within = false
    if (y < south || y > north) return within
    for (const i of rows[rowOf(y)]) {
      const [ax, ay] = ring[i]
      const [bx, by] = ring[i ? i - 1 : ring.length - 1]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) within = !within
    }
    return within
  }
}

/**
 * ArcGIS lists a polygon's rings in one flat list, outer rings clockwise and holes the other way. GeoJSON wants
 * each hole with the outer ring it cuts, and the opposite directions.
 */
function polygons(rings: number[][][]): Position[][][] {
  type Outer = {
    ring: number[][]
    size: number
    box: number[]
    parts: Position[][]
    holds?: ReturnType<typeof insideOf>
  }
  const solid = rings.flatMap((ring) => {
    const size = ring.length > 3 ? turn(ring) : 0
    return size ? [{ ring, size }] : []
  })
  const outers: Outer[] = solid
    .filter(({ size }) => size < 0)
    .map(({ ring, size }) => ({ ring, size: -size, box: boxOf(ring), parts: [[...ring].reverse()] as Position[][] }))
    .sort((a, b) => a.size - b.size)
  for (const { ring: hole, size } of solid) {
    if (size < 0) continue
    // A hole may touch its outer ring, so most of its corners decide, and the smallest ring around it wins. A fire can
    // have thousands of both, so the boxes are compared first.
    const box = boxOf(hole)
    const home = outers.find((outer) => {
      const [west, south, east, north] = outer.box
      if (box[0] >= east || box[2] <= west || box[1] >= north || box[3] <= south) return false
      const holds = (outer.holds ??= insideOf(outer.ring, outer.box))
      return hole.filter(holds).length * 2 > hole.length
    })
    if (home) home.parts.push([...hole].reverse())
    // Without an outer ring it is a polygon someone drew the wrong way round.
    else outers.push({ ring: hole, size: 0, box, parts: [hole] })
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
