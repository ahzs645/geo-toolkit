import { geometryBounds, haversineKm } from '../calculations/geo.js'

type Line = GeoJSON.LineString | GeoJSON.MultiLineString
type Edge = { a: GeoJSON.Position; b: GeoJSON.Position; first: number }

// A city network can contain 100,000 segments. Index the original site edges by latitude
// so clipping and ray crossings only visit the edges spanning the query's latitude range.
function indexEdges(site: GeoJSON.Polygon, south: number, north: number) {
  const count = site.coordinates.reduce((total, ring) => total + ring.length, 0)
  const rows = Array.from({ length: Math.min(256, Math.ceil(count / 8)) }, (): Edge[] => [])
  const row = (y: number) =>
    Math.max(0, Math.min(rows.length - 1, Math.floor(((y - south) / (north - south)) * rows.length)))
  for (const ring of site.coordinates) {
    for (let i = 1; i < ring.length; ++i) {
      const a = ring[i - 1]
      const b = ring[i]
      const first = row(Math.min(a[1], b[1]))
      const last = row(Math.max(a[1], b[1]))
      const edge = { a, b, first }
      for (let j = first; j <= last; j++) rows[j].push(edge)
    }
  }
  return { rows, row }
}

// Even-odd crossing over the exterior and all holes. Explicitly include collinear
// runs, allowing for floating-point roundoff in the interpolated point.
function inside(edges: readonly Edge[], x: number, y: number) {
  let odd = false
  for (const { a, b } of edges) {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const cross = dx * (y - a[1]) - dy * (x - a[0])
    if (
      Math.abs(cross) <= 1e-13 * (Math.abs(dx) + Math.abs(dy)) &&
      (x - a[0]) * (x - b[0]) <= 0 &&
      (y - a[1]) * (y - b[1]) <= 0
    )
      return true
    if (a[1] > y !== b[1] > y && (dy > 0 ? cross > 0 : cross < 0)) odd = !odd
  }
  return odd
}

/**
 * Clipped length of WGS84 linework in a local site, in metres. Coordinates on a ring
 * count as inside. Each feature contributes independently, including coincident lines.
 * Split at the antimeridian before calling for a site that straddles it.
 */
export function siteLineLengthM(site: GeoJSON.Polygon, lines: readonly GeoJSON.Feature<Line>[]): number {
  const box = geometryBounds(site)
  if (!box || box[1] === box[3] || box[0] === box[2]) return 0
  const [west, south, east, north] = box
  const index = indexEdges(site, south, north)
  let km = 0
  for (const { geometry } of lines) {
    const paths = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates
    for (const path of paths) {
      for (let i = 1; i < path.length; ++i) {
        const [x, y] = path[i - 1]
        const [endX, endY] = path[i]
        if (
          Math.max(x, endX) < west ||
          Math.min(x, endX) > east ||
          Math.max(y, endY) < south ||
          Math.min(y, endY) > north
        )
          continue
        const dx = endX - x
        const dy = endY - y
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) continue
        km += clippedSegmentKm(index, x, y, dx, dy)
      }
    }
  }
  return km * 1_000
}

// A segment can leave and re-enter a concave polygon or cross a hole. Split its
// parameter interval at all ring crossings, then classify each open subinterval.
function clippedSegmentKm(
  { rows, row }: ReturnType<typeof indexEdges>,
  x: number,
  y: number,
  dx: number,
  dy: number,
): number {
  const cuts = [0, 1]
  const first = row(Math.min(y, y + dy))
  const last = row(Math.max(y, y + dy))
  for (let j = first; j <= last; j++) {
    for (const edge of rows[j]) {
      if (j > first && edge.first < j) continue // already tested this edge
      const { a, b } = edge
      const ex = b[0] - a[0]
      const ey = b[1] - a[1]
      const det = dx * ey - dy * ex
      // Collinear runs are delimited by adjacent non-parallel edges.
      if (det === 0) continue
      const u = ((a[0] - x) * dy - (a[1] - y) * dx) / det
      if (u < 0 || u > 1) continue
      const t = ((a[0] - x) * ey - (a[1] - y) * ex) / det
      if (t > 0 && t < 1) cuts.push(t)
    }
  }
  if (cuts.length > 2) cuts.sort((a, b) => a - b)
  let km = 0
  for (let i = 1; i < cuts.length; ++i) {
    const start = cuts[i - 1]
    const end = cuts[i]
    if (end === start) continue
    const mid = (start + end) / 2
    const midY = y + dy * mid
    if (inside(rows[row(midY)], x + dx * mid, midY)) {
      km += haversineKm(y + dy * start, x + dx * start, y + dy * end, x + dx * end)
    }
  }
  return km
}
