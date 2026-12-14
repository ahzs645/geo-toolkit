/**
 * Willow Bay, the example's fictional city, as poster geometry: coast, river, parks, zones,
 * streets, rail, buildings and contour rings. Generated locally and deterministically, so the
 * studio and its tests work without map services. Each feature's `layer` and `class` follow
 * the OpenMapTiles names the real-city style reads.
 */
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

export const WILLOW_BAY_CENTER: [number, number] = [-2.8, 51.0]
const KM_LAT = 110.57
const KM_LNG = 111.32 * Math.cos((WILLOW_BAY_CENTER[1] * Math.PI) / 180)

function at(x: number, y: number): Position {
  return [+(WILLOW_BAY_CENTER[0] + x / KM_LNG).toFixed(6), +(WILLOW_BAY_CENTER[1] + y / KM_LAT).toFixed(6)]
}

function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Coastline: y below this is sea. A bay pushes inland west of the centre. */
function coast(x: number) {
  return -2.3 + 0.9 * Math.sin(0.45 * x + 0.5) + 0.35 * Math.sin(1.7 * x) + 2.1 * Math.exp(-((x + 1.6) ** 2) / 2.4)
}

const riverPath: [number, number][] = []
for (let t = 0; t <= 1.0001; t += 0.02) {
  const y = 7 - t * (7 - coast(-1.6) + 0.3)
  riverPath.push([-1.6 + 3.6 * (1 - t) ** 1.4 + 0.55 * Math.sin(t * 9), y])
}

const lake = { x: 4.3, y: 2.9, rx: 0.95, ry: 0.5 }

function inLake(x: number, y: number) {
  return ((x - lake.x) / lake.rx) ** 2 + ((y - lake.y) / lake.ry) ** 2 < 1
}

function nearRiver(x: number, y: number, width: number) {
  for (let i = 1; i < riverPath.length; i++) {
    const [ax, ay] = riverPath[i - 1]
    const [bx, by] = riverPath[i]
    const dx = bx - ax
    const dy = by - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
    if (Math.hypot(x - ax - t * dx, y - ay - t * dy) < width) return true
  }
  return false
}

function isWater(x: number, y: number) {
  return y < coast(x) || inLake(x, y) || nearRiver(x, y, 0.13)
}

function ring(points: [number, number][]): Position[] {
  const positions = points.map(([x, y]) => at(x, y))
  positions.push(positions[0])
  return positions
}

function ellipse(cx: number, cy: number, rx: number, ry: number, wobble = 0, seed = 1, steps = 48) {
  const next = random(seed)
  const phase = next() * 6
  const points: [number, number][] = []
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2
    const r = 1 + wobble * Math.sin(3 * a + phase) + wobble * 0.5 * Math.sin(5 * a + phase * 2)
    points.push([cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r])
  }
  return points
}

function feature(layer: string, cls: string, geometry: Geometry, extra: Record<string, unknown> = {}): Feature {
  return { type: 'Feature', properties: { layer, class: cls, ...extra }, geometry }
}

function polygon(points: [number, number][]): Geometry {
  return { type: 'Polygon', coordinates: [ring(points)] }
}

/** Polylines with the stretches over water removed. */
function landLines(points: [number, number][], step = 0.05): Position[][] {
  const lines: Position[][] = []
  let current: Position[] = []
  const dense: [number, number][] = []
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]
    const [bx, by] = points[i]
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step))
    for (let k = i === 1 ? 0 : 1; k <= n; k++) dense.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n])
  }
  for (const [x, y] of dense) {
    if (isWater(x, y)) {
      if (current.length > 1) lines.push(current)
      current = []
    } else current.push(at(x, y))
  }
  if (current.length > 1) lines.push(current)
  return lines
}

function roads(
  cls: string,
  points: [number, number][],
  extra: Record<string, unknown> = {},
  bridges = false,
): Feature[] {
  if (bridges)
    return [
      feature('transportation', cls, { type: 'LineString', coordinates: points.map(([x, y]) => at(x, y)) }, extra),
    ]
  return landLines(points).map((coordinates) =>
    feature('transportation', cls, { type: 'LineString', coordinates }, extra),
  )
}

function rotate([x, y]: [number, number], degrees: number): [number, number] {
  const r = (degrees * Math.PI) / 180
  return [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)]
}

let cached: FeatureCollection | null = null

export function willowBayFeatures(): FeatureCollection {
  if (cached) return cached
  const features: Feature[] = []
  const extent = 9

  // Water.
  const sea: [number, number][] = []
  for (let x = -extent; x <= extent + 1e-9; x += 0.1) sea.push([x, coast(x)])
  sea.push([extent, -extent], [-extent, -extent])
  features.push(feature('water', 'ocean', polygon(sea)))
  features.push(feature('water', 'lake', polygon(ellipse(lake.x, lake.y, lake.rx, lake.ry, 0.06, 4))))
  const left = riverPath.map(([x, y], i) => {
    const [nx, ny] = riverPath[Math.min(i + 1, riverPath.length - 1)]
    const [px, py] = riverPath[Math.max(i - 1, 0)]
    const length = Math.hypot(nx - px, ny - py) || 1
    const width = 0.08 + i * 0.002
    return [
      [x - ((ny - py) / length) * width, y + ((nx - px) / length) * width] as [number, number],
      [x + ((ny - py) / length) * width, y - ((nx - px) / length) * width] as [number, number],
    ]
  })
  features.push(
    feature('water', 'river', polygon([...left.map((pair) => pair[0]), ...left.map((pair) => pair[1]).reverse()])),
  )
  features.push(feature('waterway', 'river', { type: 'LineString', coordinates: riverPath.map(([x, y]) => at(x, y)) }))
  features.push(
    feature('waterway', 'stream', { type: 'LineString', coordinates: [at(5.4, 5.5), at(5.0, 4.4), at(4.6, 3.3)] }),
  )

  // Green.
  features.push(feature('landcover', 'wood', polygon(ellipse(-4.8, 1.6, 1.3, 0.95, 0.12, 7))))
  features.push(feature('landcover', 'wood', polygon(ellipse(-4.3, 4.2, 1.6, 1.1, 0.15, 8))))
  features.push(feature('landcover', 'wood', polygon(ellipse(5.8, 4.6, 1.5, 1.0, 0.14, 9))))
  features.push(feature('landcover', 'grass', polygon(ellipse(2.3, 4.6, 0.9, 0.6, 0.1, 10))))
  for (const [x, y, r] of [
    [0.9, 2.1, 0.32],
    [-0.4, -0.2, 0.22],
    [2.2, 0.4, 0.26],
    [-2.9, 1.0, 0.3],
    [1.4, -0.9, 0.18],
  ])
    features.push(feature('park', 'park', polygon(ellipse(x, y, r * 1.3, r, 0.05, x * 10))))

  // Zones.
  features.push(feature('landuse', 'commercial', polygon(ellipse(0.4, 0.8, 1.15, 0.8, 0.1, 11))))
  features.push(
    feature(
      'landuse',
      'industrial',
      polygon([
        [2.9, -1.6],
        [5.4, -1.2],
        [5.6, 0.1],
        [3.1, -0.3],
      ]),
    ),
  )
  features.push(feature('landuse', 'university', polygon(ellipse(-2.6, 3.2, 0.55, 0.4, 0.05, 12))))
  features.push(feature('landuse', 'hospital', polygon(ellipse(1.9, 3.1, 0.25, 0.2, 0, 13))))
  features.push(feature('landuse', 'retail', polygon(ellipse(3.4, 2.0, 0.35, 0.25, 0.05, 14))))
  features.push(
    feature(
      'aeroway',
      'aerodrome',
      polygon([
        [-7.6, -0.2],
        [-5.6, 0.5],
        [-5.9, 1.3],
        [-7.9, 0.6],
      ]),
    ),
  )
  features.push(feature('aeroway', 'runway', { type: 'LineString', coordinates: [at(-7.6, 0.25), at(-5.9, 0.85)] }))

  // Streets: a rotated grid, avenues every fifth street, a ring, radials and a motorway arc.
  const spacing = 0.2
  const reach = 8
  for (let i = -40; i <= 40; i++) {
    const cls = i % 5 === 0 ? 'secondary' : 'minor'
    for (const across of [false, true]) {
      const line: [number, number][] = []
      for (let t = -reach; t <= reach + 1e-9; t += reach / 20) {
        const point: [number, number] = across ? [i * spacing, t] : [t, i * spacing]
        line.push(rotate(point, 14))
      }
      const inside = line.filter(([x, y]) => Math.abs(x) < 7.5 && Math.abs(y) < 6.5)
      if (inside.length > 1) features.push(...roads(cls, inside))
    }
  }
  const ringRoad = ellipse(0.3, 0.9, 3.3, 2.4, 0.04, 21, 96)
  features.push(...roads('primary', [...ringRoad, ringRoad[0]]))
  for (const angle of [20, 95, 160, 300]) {
    const r = (angle * Math.PI) / 180
    features.push(
      ...roads('primary', [
        [0.4, 0.8],
        [0.4 + Math.cos(r) * 7, 0.8 + Math.sin(r) * 6],
      ]),
    )
  }
  const motorway: [number, number][] = []
  for (let x = -8; x <= 8.01; x += 0.25) motorway.push([x, 5.3 - 0.06 * x * x + 0.4 * Math.sin(x * 0.7)])
  features.push(...roads('motorway', motorway, {}, true))
  features.push(
    ...roads(
      'motorway',
      [
        [2.4, 5.3],
        [2.9, 2.6],
        [3.0, -0.6],
      ],
      {},
      true,
    ),
  )
  features.push(
    ...roads(
      'rail',
      [
        [7.8, 3.6],
        [5.2, 1.4],
        [3.6, 0.2],
        [1.5, 0.3],
        [0.4, 0.75],
      ],
      { brunnel: 'none' },
      true,
    ),
  )
  features.push(
    ...roads(
      'rail',
      [
        [0.4, 0.75],
        [-2.6, 2.0],
        [-7.8, 2.6],
      ],
      {},
      true,
    ),
  )

  // Buildings: denser and taller toward the core.
  const next = random(42)
  for (let gx = -30; gx <= 30; gx++) {
    for (let gy = -24; gy <= 24; gy++) {
      const [cx, cy] = rotate([(gx + 0.5) * spacing, (gy + 0.5) * spacing], 14)
      const d = Math.hypot(cx - 0.4, (cy - 0.8) * 1.2)
      if (d > 4.6 || next() > 1.15 - d * 0.2) continue
      if (isWater(cx, cy) || nearRiver(cx, cy, 0.25)) continue
      const count = d < 1.2 ? 4 : d < 2.5 ? 3 : 2
      for (let k = 0; k < count; k++) {
        const w = 0.03 + next() * 0.05
        const h = 0.03 + next() * 0.05
        const ox = (next() - 0.5) * (spacing - w - 0.05)
        const oy = (next() - 0.5) * (spacing - h - 0.05)
        const corners = [
          [ox - w / 2, oy - h / 2],
          [ox + w / 2, oy - h / 2],
          [ox + w / 2, oy + h / 2],
          [ox - w / 2, oy + h / 2],
        ].map(([x, y]) => {
          const [rx, ry] = rotate([x, y], 14)
          return [cx + rx, cy + ry] as [number, number]
        })
        const height = Math.round(Math.max(4, 120 * Math.exp(-d * 1.4) * (0.4 + next())))
        features.push(feature('building', 'building', polygon(corners), { render_height: height }))
      }
    }
  }

  // Relief: contour rings round two hills.
  for (const [hx, hy, top, seed] of [
    [-4.4, 4.0, 180, 31],
    [5.9, 4.4, 140, 32],
    [-5.2, 1.4, 80, 33],
  ]) {
    for (let level = 10; level < top; level += 10) {
      const r = (1 - level / top) * 2.4
      const points = ellipse(hx, hy, r * 1.25, r, 0.08, seed + level, 72).filter(([x, y]) => !isWater(x, y))
      if (points.length > 8)
        features.push(
          feature(
            'contour',
            level % 50 === 0 ? 'major' : 'minor',
            { type: 'LineString', coordinates: [...points, points[0]].map(([x, y]) => at(x, y)) },
            { ele: level },
          ),
        )
    }
  }
  cached = { type: 'FeatureCollection', features }
  return cached
}
