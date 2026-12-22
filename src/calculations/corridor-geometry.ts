/** Small-area geometry round a linear asset: longitude and latitude in, metres measured on a local plane. */

type Point = readonly [lng: number, lat: number]
export type CorridorPoint = [lng: number, lat: number]

const METRES = 111_195
const scaleAt = (lat: number) => METRES * Math.cos((lat * Math.PI) / 180)

/** The point `metres` from `origin` along a bearing. */
export function pointOnBearing(origin: Point, bearing: number, metres: number): CorridorPoint {
  const angle = (bearing * Math.PI) / 180
  return [origin[0] + (Math.sin(angle) * metres) / scaleAt(origin[1]), origin[1] + (Math.cos(angle) * metres) / METRES]
}

export function metresBetween(a: Point, b: Point): number {
  return Math.hypot((b[0] - a[0]) * scaleAt((a[1] + b[1]) / 2), (b[1] - a[1]) * METRES)
}

/** Bearing from one point to another, 0 to 360. */
export function bearingTo(a: Point, b: Point): number {
  const degrees = (Math.atan2((b[0] - a[0]) * scaleAt((a[1] + b[1]) / 2), (b[1] - a[1]) * METRES) * 180) / Math.PI
  return (degrees + 360) % 360
}

export interface LineStation {
  point: CorridorPoint
  /** Metres from the start of the line. */
  along: number
  bearing: number
}

export const lineLength = (line: readonly Point[]): number =>
  line.reduce((sum, point, i) => (i ? sum + metresBetween(line[i - 1], point) : 0), 0)

/** The point `metres` along a line, held at its ends. */
export function stationAlong(line: readonly Point[], metres: number): LineStation {
  if (line.length < 2) throw new RangeError('Expected a line of at least two points')
  let left = Math.max(0, metres)
  let along = 0
  for (let i = 1; ; i++) {
    const [a, b] = [line[i - 1], line[i]]
    const length = metresBetween(a, b)
    if (left <= length || i === line.length - 1) {
      const t = length ? Math.min(1, left / length) : 0
      return {
        point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        along: along + length * t,
        bearing: bearingTo(a, b),
      }
    }
    left -= length
    along += length
  }
}

/** The part of a line between two distances along it. */
export function lineBetween(line: readonly Point[], from: number, to: number): CorridorPoint[] {
  const [start, end] = [stationAlong(line, Math.min(from, to)), stationAlong(line, Math.max(from, to))]
  let along = 0
  const inside: CorridorPoint[] = []
  line.forEach((point, i) => {
    if (i) along += metresBetween(line[i - 1], point)
    if (along > start.along && along < end.along) inside.push([point[0], point[1]])
  })
  return [start.point, ...inside, end.point]
}

/** The same line with a point at least every `metres`, so it follows the ground when each point is draped on terrain. */
export function densifyLine(line: readonly Point[], metres: number): CorridorPoint[] {
  if (!(metres > 0)) throw new RangeError('Expected a step above zero')
  return line.flatMap((point, i): CorridorPoint[] => {
    if (!i) return [[point[0], point[1]]]
    const from = line[i - 1]
    const steps = Math.max(1, Math.ceil(metresBetween(from, point) / metres))
    return Array.from({ length: steps }, (_, k) => {
      const t = (k + 1) / steps
      return [from[0] + (point[0] - from[0]) * t, from[1] + (point[1] - from[1]) * t]
    })
  })
}

/** The closest point of a line, and how far away it is. */
export function nearestOnLine(point: Point, line: readonly Point[]): LineStation & { distance: number } {
  if (line.length < 2) throw new RangeError('Expected a line of at least two points')
  const kx = scaleAt(point[1])
  let best: (LineStation & { distance: number }) | null = null
  let along = 0
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]]
    const [dx, dy] = [(b[0] - a[0]) * kx, (b[1] - a[1]) * METRES]
    const [px, py] = [(point[0] - a[0]) * kx, (point[1] - a[1]) * METRES]
    const length = Math.hypot(dx, dy)
    const t = length ? Math.min(1, Math.max(0, (px * dx + py * dy) / length ** 2)) : 0
    const distance = Math.hypot(px - dx * t, py - dy * t)
    if (!best || distance < best.distance)
      best = {
        point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        along: along + length * t,
        bearing: bearingTo(a, b),
        distance,
      }
    along += length
  }
  return best as LineStation & { distance: number }
}

/** A closed circle of `radius` metres. */
export function circleRing(center: Point, radius: number, steps = 96): CorridorPoint[] {
  const ring = Array.from({ length: steps }, (_, i) => pointOnBearing(center, (i * 360) / steps, radius))
  return [...ring, ring[0]]
}

/** Lines parallel to a route, `offset` metres to its right (left when negative). */
export function offsetLine(line: readonly Point[], offset: number): CorridorPoint[] {
  return line.map((point, i) => {
    const before = i ? bearingTo(line[i - 1], point) : bearingTo(point, line[1])
    const after = i < line.length - 1 ? bearingTo(point, line[i + 1]) : before
    const half = (((after - before + 540) % 360) - 180) / 2
    // Open the offset at a bend so the parallel keeps its distance, within reason at a hairpin.
    const stretch = 1 / Math.max(0.4, Math.cos((half * Math.PI) / 180))
    return pointOnBearing(point, before + half + 90, offset * stretch)
  })
}

/** Everything but the area: a polygon over the whole map with the ring cut out of it, to dim what lies outside. */
export function surroundMask(ring: readonly Point[]): GeoJSON.Feature<GeoJSON.Polygon> {
  const world = [
    [-180, -85],
    [180, -85],
    [180, 85],
    [-180, 85],
    [-180, -85],
  ]
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [world, ring.map(([lng, lat]) => [lng, lat])] },
  }
}
