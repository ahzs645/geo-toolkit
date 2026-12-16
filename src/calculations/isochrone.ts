import { blur2, contours } from 'd3'
import { distanceKm } from './geo.js'

type Point = [number, number]

/** Arrival times at each end of a path, in the same units as its traversal time.
 * Omit an end when entry from that direction is prohibited or unreachable. */
export type IsochroneEdge = {
  coordinates: Point[]
  duration: number
  fromStart?: number
  fromEnd?: number
}

/** Keep bends and interpolate the cut point by distance along the path. */
function prefix(points: Point[], fraction: number): Point[] {
  const lengths = points.slice(1).map((p, i) => distanceKm(points[i], p))
  let left = lengths.reduce((sum, length) => sum + length, 0) * fraction
  const result = [points[0]]
  for (let i = 0; i < lengths.length; i++) {
    const [x, y] = points[i]
    const next = points[i + 1]
    if (left < lengths[i]) {
      const t = left / lengths[i]
      if (t > 0) result.push([x + (next[0] - x) * t, y + (next[1] - y) * t])
      break
    }
    left -= lengths[i]
    result.push(next)
  }
  return result
}

/** Clip a routed network at a time budget. Path cost is uniform per unit length
 * within an edge. Full paths reuse their original coordinate arrays. */
export function isochroneLines(edges: readonly IsochroneEdge[], budget: number): GeoJSON.MultiLineString {
  const coordinates: Point[][] = []
  if (Number.isFinite(budget) && budget >= 0) {
    for (const { coordinates: line, duration, fromStart, fromEnd } of edges) {
      if (line.length < 2 || !Number.isFinite(duration) || duration < 0) continue
      const a = fromStart !== undefined && fromStart >= 0 ? budget - fromStart : -Infinity
      const b = fromEnd !== undefined && fromEnd >= 0 ? budget - fromEnd : -Infinity
      if (a < 0 && b < 0) continue
      // On loops the reachable pieces may meet, or leave a gap in the middle.
      if (Math.max(a, 0) + Math.max(b, 0) >= duration) coordinates.push(line)
      else {
        if (a > 0) coordinates.push(prefix(line, a / duration))
        if (b > 0) coordinates.push(prefix([...line].reverse(), b / duration))
      }
    }
  }
  return { type: 'MultiLineString', coordinates }
}

/** A smoothed visual envelope around reachable paths on a local, city-scale
 * grid. Use the original arrival times, never the envelope, to filter places. */
export function isochroneContour(lines: GeoJSON.MultiLineString, cellMeters = 30): GeoJSON.MultiPolygon {
  if (!Number.isFinite(cellMeters) || cellMeters <= 0) throw new RangeError('Expected a positive cell size')
  let west = Infinity,
    east = -Infinity,
    north = -Infinity,
    south = Infinity
  for (const line of lines.coordinates) {
    for (const [x, y] of line) {
      west = Math.min(x, west)
      east = Math.max(x, east)
      north = Math.max(y, north)
      south = Math.min(y, south)
    }
  }
  if (!Number.isFinite(west + east + north + south)) return { type: 'MultiPolygon', coordinates: [] }
  // Cap the longer dimension to keep the temporary grid bounded on large networks.
  const longitudeScale = Math.cos(((north + south) * Math.PI) / 360)
  const dy = Math.max(cellMeters / 111195, (north - south) / 512, ((east - west) * longitudeScale) / 512)
  const dx = dy / longitudeScale
  const pad = 5
  const width = Math.ceil((east - west) / dx) + 2 * pad + 1
  const height = Math.ceil((north - south) / dy) + 2 * pad + 1
  const values = new Array<number>(width * height).fill(0)
  for (const line of lines.coordinates) {
    for (let i = 1; i < line.length; i++) {
      const x = (line[i - 1][0] - west) / dx + pad
      const y = (north - line[i - 1][1]) / dy + pad
      const vx = (line[i][0] - line[i - 1][0]) / dx
      const vy = (line[i - 1][1] - line[i][1]) / dy
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(vx), Math.abs(vy)) * 2))
      for (let j = 0; j <= steps; j++) {
        values[Math.round(y + (vy * j) / steps) * width + Math.round(x + (vx * j) / steps)] = 1
      }
    }
  }
  blur2({ data: values, width, height }, 1.5)
  const { coordinates } = contours().size([width, height]).contour(values, 0.04)
  for (const polygon of coordinates) {
    for (const ring of polygon) {
      for (const p of ring) {
        p[0] = west + (p[0] - pad - 0.5) * dx
        p[1] = north - (p[1] - pad - 0.5) * dy
      }
    }
  }
  return { type: 'MultiPolygon', coordinates }
}
