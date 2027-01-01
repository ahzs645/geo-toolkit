/** Geographic operations for small, non-wrapping WGS84 polygons. */
import type { BBox } from './geo.js'

export type GeoPoint = { lng: number; lat: number }

/** Mean Earth radius used for local scales and destination points. */
export const MEAN_EARTH_RADIUS_METERS = 6371008.8

/** Local east and north distances in metres per degree at the supplied latitude. */
export function metersPerDegree(latitude: number): { lng: number; lat: number } {
  const lat = (Math.PI * MEAN_EARTH_RADIUS_METERS) / 180
  return { lat, lng: lat * Math.cos((latitude * Math.PI) / 180) }
}

export type PolygonGeometry = GeoJSON.Polygon | GeoJSON.MultiPolygon

/** Polygon components in source order. Each starts with an exterior followed by its holes. */
export const polygonParts = (geometry: PolygonGeometry): GeoJSON.Position[][][] =>
  geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates

function inRing(ring: GeoJSON.Position[], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i],
      [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Even–odd crossing test for local, non-wrapping polygons. Boundary points use the half-open edge rule. */
export function pointInPolygon(geometry: PolygonGeometry, lng: number, lat: number): boolean {
  return polygonParts(geometry).some(
    (rings) => !!rings[0] && inRing(rings[0], lng, lat) && !rings.slice(1).some((ring) => inRing(ring, lng, lat)),
  )
}

function side(a: GeoJSON.Position, b: GeoJSON.Position, p: GeoJSON.Position): number {
  return Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
}

/** Caller has checked that the two segment bounding boxes meet. */
function edgesMeet(a: GeoJSON.Position, b: GeoJSON.Position, c: GeoJSON.Position, d: GeoJSON.Position) {
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
}

/**
 * Detect a crossing, touch or overlap within or between closed polygon rings.
 * Consecutive edges can share their joint but cannot double back along each other.
 * This checks edges only. Validate hole containment and positive area separately.
 */
export function polygonEdgesIntersect(polygon: GeoJSON.Polygon): boolean {
  const edges: {
    ring: GeoJSON.Position[]
    index: number
    west: number
    east: number
    south: number
    north: number
  }[] = []
  if (!polygon.coordinates.length) throw new RangeError('A polygon needs an outer ring.')
  for (const ring of polygon.coordinates) {
    const end = ring.length - 1
    if (end < 3 || ring[0][0] !== ring[end][0] || ring[0][1] !== ring[end][1])
      throw new RangeError('Each polygon ring must have at least three vertices and be closed.')
    for (let index = 0; index < end; index++) {
      const [x, y] = ring[index]
      const [u, v] = ring[index + 1]
      if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 90)
        throw new RangeError('Polygon edges require finite WGS84 longitude and latitude.')
      if (x === u && y === v) return true
      edges.push({
        ring,
        index,
        west: Math.min(x, u),
        east: Math.max(x, u),
        south: Math.min(y, v),
        north: Math.max(y, v),
      })
    }
  }
  // Sweep from west to east. Inclusive boxes keep endpoint and vertical-edge contacts.
  edges.sort((a, b) => a.west - b.west)
  for (let i = 0; i < edges.length; i++) {
    const left = edges[i]
    const a = left.ring[left.index]
    const b = left.ring[left.index + 1]
    for (let j = i + 1; j < edges.length; j++) {
      const right = edges[j]
      if (right.west > left.east) break
      if (right.south > left.north || right.north < left.south) continue
      const c = right.ring[right.index]
      const d = right.ring[right.index + 1]
      const gap = Math.abs(left.index - right.index)
      if (left.ring === right.ring && (gap === 1 || gap === left.ring.length - 2)) {
        // Adjacent, collinear edges overlap exactly when their traversal reverses.
        if (
          side(a, b, c) === 0 &&
          side(a, b, d) === 0 &&
          (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) < 0
        )
          return true
        continue
      }
      if (edgesMeet(a, b, c, d)) return true
    }
  }
  return false
}

// A supporting line separates the interiors even if the shells share a
// corner or an edge. Check both sides explicitly for concave shells.
function separatingEdge(shell: GeoJSON.Position[], other: GeoJSON.Position[]) {
  for (let i = 0; i < shell.length - 1; i++) {
    const a = shell[i]
    const b = shell[i + 1]
    const inside = side(a, b, shell[i ? i - 1 : shell.length - 2])
    if (!inside || other.some((point) => side(a, b, point) === inside)) continue
    if (shell.every((point) => side(a, b, point) !== -inside)) return true
  }
  return false
}

/**
 * Conservative prefilter before measuring intersection area of two valid,
 * closed, non-wrapping polygons. False rules out a positive-area intersection.
 * True includes unresolved boundary contacts and still needs an area test.
 */
export function polygonInteriorsMayOverlap(first: GeoJSON.Polygon, second: GeoJSON.Polygon): boolean {
  const left = first.coordinates[0]
  const right = second.coordinates[0]
  // Only scan supporting lines of the smaller shell to bound work by O(m*n).
  if (left.length <= right.length && separatingEdge(left, right)) return false
  if (right.length <= left.length && separatingEdge(right, left)) return false
  for (const ring of first.coordinates) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]
      const b = ring[i]
      const west = Math.min(a[0], b[0])
      const east = Math.max(a[0], b[0])
      const south = Math.min(a[1], b[1])
      const north = Math.max(a[1], b[1])
      for (const other of second.coordinates) {
        for (let j = 1; j < other.length; j++) {
          const c = other[j - 1]
          const d = other[j]
          if (Math.max(c[0], d[0]) < west || Math.min(c[0], d[0]) > east) continue
          if (Math.max(c[1], d[1]) < south || Math.min(c[1], d[1]) > north) continue
          if (edgesMeet(a, b, c, d)) return true
        }
      }
    }
  }
  // With disjoint boundaries, overlap requires one exterior inside the other.
  return pointInPolygon(first, right[0][0], right[0][1]) || pointInPolygon(second, left[0][0], left[0][1])
}

/** Validate vertex ranges and bound every component. Empty input has no finite extrema. */
export function polygonBounds(geometry: PolygonGeometry): BBox {
  const box: BBox = [Infinity, Infinity, -Infinity, -Infinity]
  for (const rings of polygonParts(geometry))
    for (const ring of rings)
      for (const [x, y] of ring) {
        if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 85)
          throw new Error('Invalid longitude/latitude polygon. Reproject the input to WGS84.')
        box[0] = Math.min(box[0], x)
        box[1] = Math.min(box[1], y)
        box[2] = Math.max(box[2], x)
        box[3] = Math.max(box[3], y)
      }
  return box
}

/**
 * Local area in square metres, subtracting holes regardless of ring winding.
 * Defaults to the geometry's mid-latitude. Supply a common reference latitude
 * in degrees to measure an entire study and all its parts at one scale.
 */
export function polygonAreaMeters(geometry: PolygonGeometry, referenceLatitude?: number): number {
  if (referenceLatitude !== undefined && (!Number.isFinite(referenceLatitude) || Math.abs(referenceLatitude) > 85))
    throw new RangeError('Use a reference latitude between 85° south and 85° north.')
  const [minX, minY, , maxY] = polygonBounds(geometry)
  if (!Number.isFinite(minX)) return 0
  const scale = metersPerDegree(referenceLatitude ?? (minY + maxY) / 2)
  let total = 0
  for (const rings of polygonParts(geometry))
    rings.forEach((ring, index) => {
      let twice = 0
      // Work relative to the local origin to avoid cancellation of ~1e14 m² terms.
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
        twice +=
          ((ring[j][0] - minX) * (ring[i][1] - minY) - (ring[i][0] - minX) * (ring[j][1] - minY)) *
          scale.lng *
          scale.lat
      total += ((index ? -1 : 1) * Math.abs(twice)) / 2
    })
  return Math.max(0, total)
}

/** Find a point inside a component, avoiding holes and gaps. Degenerate polygons return null. */
export function polygonInteriorPoint(geometry: PolygonGeometry): GeoPoint | null {
  let best: GeoPoint | null = null,
    width = 0
  for (const rings of polygonParts(geometry)) {
    const ys = [...new Set(rings.flatMap((ring) => ring.map((p) => p[1])))].sort((a, b) => a - b)
    for (let k = 1; k < ys.length; k++) {
      const y = (ys[k] + ys[k - 1]) / 2,
        xs: number[] = []
      for (const ring of rings)
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          if (ring[i][1] > y !== ring[j][1] > y)
            xs.push(ring[i][0] + ((y - ring[i][1]) * (ring[j][0] - ring[i][0])) / (ring[j][1] - ring[i][1]))
        }
      xs.sort((a, b) => a - b)
      for (let j = 1; j < xs.length; j++) {
        const x = (xs[j] + xs[j - 1]) / 2,
          span = xs[j] - xs[j - 1]
        if (span > width && pointInPolygon(geometry, x, y)) {
          width = span
          best = { lng: x, lat: y }
        }
      }
    }
  }
  return best
}
