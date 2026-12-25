/** Where to write a feature's name: inside a polygon, and along the way it lies. Planar; no DOM. */
type Ring = readonly GeoJSON.Position[]

const segmentDistance = (px: number, py: number, a: GeoJSON.Position, b: GeoJSON.Position) => {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const along = dx || dy ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / (dx * dx + dy * dy))) : 0
  return Math.hypot(px - a[0] - along * dx, py - a[1] - along * dy)
}
/** Distance to the outline: positive inside the rings (holes count as outside), negative outside. */
function depth(px: number, py: number, rings: readonly Ring[]): number {
  let inside = false
  let nearest = Infinity
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i], ring[j]]
      if (a[1] > py !== b[1] > py && px < ((b[0] - a[0]) * (py - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside
      nearest = Math.min(nearest, segmentDistance(px, py, a, b))
    }
  }
  return inside ? nearest : -nearest
}
const extent = (ring: Ring) => {
  const [xs, ys] = [ring.map((p) => p[0]), ring.map((p) => p[1])]
  const least = (all: number[]) => all.reduce((a, b) => Math.min(a, b), Infinity)
  const most = (all: number[]) => all.reduce((a, b) => Math.max(a, b), -Infinity)
  return { left: least(xs), low: least(ys), right: most(xs), high: most(ys) }
}
const ringArea = (ring: Ring) =>
  Math.abs(
    ring.reduce((sum, [x, y], i) => sum + x * ring[(i + 1) % ring.length][1] - ring[(i + 1) % ring.length][0] * y, 0),
  ) / 2

/** The largest part of a polygon geometry, which is the one a single label names. */
export function largestPolygon(geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon): GeoJSON.Position[][] {
  if (geometry.type === 'Polygon') return geometry.coordinates
  return geometry.coordinates.reduce<GeoJSON.Position[][]>(
    (best, part) => (part.length && (!best.length || ringArea(part[0]) > ringArea(best[0])) ? part : best),
    [],
  )
}

/**
 * The point inside a polygon farthest from its outline (the pole of inaccessibility), found by
 * splitting squares until none can beat the best by more than `precision` of the polygon's
 * smaller side. Unlike a centroid it is always inside, holes and crescents included. A
 * MultiPolygon uses its largest part. `null` for an empty geometry.
 */
export function interiorPoint(
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon,
  precision = 0.01,
): [number, number] | null {
  const rings = largestPolygon(geometry)
  if (!rings.length || rings[0].length < 3) return null
  const { left, low, right, high } = extent(rings[0])
  const size = Math.min(right - left, high - low)
  if (!(size > 0)) return [left, low]
  type Cell = { x: number; y: number; half: number; depth: number; reach: number }
  const cell = (x: number, y: number, half: number): Cell => {
    const found = depth(x, y, rings)
    return { x, y, half, depth: found, reach: found + half * Math.SQRT2 }
  }
  const queue: Cell[] = []
  const half = size / 2
  for (let x = left; x < right; x += size)
    for (let y = low; y < high; y += size) queue.push(cell(x + half, y + half, half))
  let best = cell((left + right) / 2, (low + high) / 2, 0)
  for (let steps = 0; queue.length && steps < 4000; steps++) {
    let at = 0
    for (let i = 1; i < queue.length; i++) if (queue[i].reach > queue[at].reach) at = i
    const next = queue[at]
    queue[at] = queue[queue.length - 1]
    queue.pop()
    if (next.depth > best.depth) best = next
    if (next.reach - best.depth <= precision * size) break
    const quarter = next.half / 2
    for (const [dx, dy] of [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ])
      queue.push(cell(next.x + dx * quarter, next.y + dy * quarter, quarter))
  }
  return [best.x, best.y]
}

/**
 * The direction a polygon lies in: the long side of the smallest rectangle round it, in degrees
 * anticlockwise from the x axis, within (-90, 90], so text along it is never upside down.
 */
export function longestAxis(geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon): number {
  const points = [...(largestPolygon(geometry)[0] ?? [])].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const turn = (o: GeoJSON.Position, a: GeoJSON.Position, b: GeoJSON.Position) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const chain = (list: GeoJSON.Position[]) => {
    const hull: GeoJSON.Position[] = []
    for (const point of list) {
      while (hull.length > 1 && turn(hull[hull.length - 2], hull[hull.length - 1], point) <= 0) hull.pop()
      hull.push(point)
    }
    return hull.slice(0, -1)
  }
  const hull = [...chain(points), ...chain(points.reverse())]
  let smallest = Infinity
  let angle = 0
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length]
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (!length) return
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
    const box = extent(hull.map(([x, y]) => [x * ux + y * uy, y * ux - x * uy]))
    const [wide, tall] = [box.right - box.left, box.high - box.low]
    if (wide * tall < smallest * (1 - 1e-9)) {
      smallest = wide * tall
      angle = Math.atan2(uy, ux) * (180 / Math.PI) + (tall > wide ? 90 : 0)
    }
  })
  while (angle > 90) angle -= 180
  while (angle <= -90) angle += 180
  return angle
}

/**
 * How long a line centred on a point can be, along `angle` (degrees anticlockwise) and across
 * it, before it reaches the polygon's outline or a hole: twice the way to the nearer side. A
 * label fits where it is no wider than the first and no taller than the second.
 */
export function roomAround(
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon,
  [x, y]: readonly number[],
  angle = 0,
): { along: number; across: number } {
  const rings = largestPolygon(geometry)
  const reach = (degrees: number) => {
    const turn = (degrees * Math.PI) / 180
    const [ux, uy] = [Math.cos(turn), Math.sin(turn)]
    let nearest = Infinity
    for (const ring of rings)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = [ring[i][0] - x, ring[i][1] - y]
        const [bx, by] = [ring[j][0] - x, ring[j][1] - y]
        // How far each end lies to the side of the line; it is crossed where they differ.
        const [a, b] = [ay * ux - ax * uy, by * ux - bx * uy]
        if (a > 0 === b > 0) continue
        const at = a / (a - b)
        nearest = Math.min(nearest, Math.abs((ax + (bx - ax) * at) * ux + (ay + (by - ay) * at) * uy))
      }
    return nearest === Infinity ? 0 : nearest * 2
  }
  return { along: reach(angle), across: reach(angle + 90) }
}
