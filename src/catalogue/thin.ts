/** Shapes with fewer corners, for a picture at one scale. */
import type { Geometry, Position } from 'geojson'

/** The corners of a path that a line drawn without them would miss by more than `reach`: Douglas and Peucker's way. */
export function thinPath(path: Position[], reach: number, least = 2): Position[] {
  if (path.length <= least) return path
  const keep = new Uint8Array(path.length)
  keep[0] = keep[path.length - 1] = 1
  let kept = 2
  const waiting: number[] = [0, path.length - 1]
  const limit = reach * reach
  while (waiting.length) {
    const to = waiting.pop()!
    const from = waiting.pop()!
    const [ax, ay] = path[from]
    const [dx, dy] = [path[to][0] - ax, path[to][1] - ay]
    const length = dx * dx + dy * dy
    let [far, at] = [limit, -1]
    for (let i = from + 1; i < to; i++) {
      const [x, y] = [path[i][0] - ax, path[i][1] - ay]
      // A ring starts where it ends, so its first stretch is measured from that place.
      const t = length ? Math.min(1, Math.max(0, (x * dx + y * dy) / length)) : 0
      const away = (x - t * dx) ** 2 + (y - t * dy) ** 2
      if (away > far) [far, at] = [away, i]
    }
    if (at < 0) continue
    keep[at] = 1
    kept++
    waiting.push(from, at, at, to)
  }
  // A shape smaller than a dot stays a shape: some of its corners, evenly chosen.
  if (kept < least) for (let i = 1; i < least - 1; i++) keep[Math.round((i * (path.length - 1)) / (least - 1))] = 1
  return path.filter((_, i) => keep[i])
}

/** A geometry whose lines stray from the given one by no more than `reach`, in its own units. */
export function thinned(geometry: Geometry, reach: number): Geometry {
  const line = (path: Position[]) => thinPath(path, reach)
  const area = (rings: Position[][]) => rings.map((ring) => thinPath(ring, reach, 4))
  if (geometry.type === 'LineString') return { ...geometry, coordinates: line(geometry.coordinates) }
  if (geometry.type === 'MultiLineString') return { ...geometry, coordinates: geometry.coordinates.map(line) }
  if (geometry.type === 'Polygon') return { ...geometry, coordinates: area(geometry.coordinates) }
  if (geometry.type === 'MultiPolygon') return { ...geometry, coordinates: geometry.coordinates.map(area) }
  return geometry
}
