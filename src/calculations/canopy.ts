import type { LineReturn } from './power-scan.js'

export interface CanopySample {
  x: number
  y: number
  height: number
  count: number
}

/** One representative upper-canopy sample per supported metric grid cell.
 * Supply only positive vegetation evidence through the vegetation flag.
 * Unsupported cells stay empty. Samples do not identify individual trees. */
export function canopySamples(
  points: Iterable<LineReturn>,
  options: { cell: number; minHeight: number; minReturns: number },
): CanopySample[] {
  const { cell, minHeight, minReturns } = options
  if (
    !Number.isFinite(cell) ||
    cell <= 0 ||
    !Number.isFinite(minHeight) ||
    minHeight < 0 ||
    !Number.isInteger(minReturns) ||
    minReturns < 1
  )
    throw new RangeError('Invalid canopy sampling limits')
  const cells = new Map<string, LineReturn[]>()
  for (const p of points) {
    if (!p.vegetation || ![p.x, p.y, p.z, p.ground].every(Number.isFinite) || p.z - p.ground < minHeight) continue
    const key = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell)
    const group = cells.get(key)
    if (group) group.push(p)
    else cells.set(key, [p])
  }
  const result: CanopySample[] = []
  for (const group of cells.values()) {
    const count = group.length
    if (count < minReturns) continue
    group.sort((a, b) => a.z - a.ground - (b.z - b.ground) || a.x - b.x || a.y - b.y)
    const p = group[Math.floor(0.95 * (count - 1))]
    result.push({ x: p.x, y: p.y, height: p.z - p.ground, count })
  }
  return result
}

type Vertex = [number, number, number]
/** Low-poly conifer, one metre high with unit crown radius. Scale XY by radius
 * and Z by height. Triangle lists use counterclockwise winding, +Z up. */
export function coniferMesh(sides = 8, tiers = 4) {
  if (![sides, tiers].every(Number.isInteger) || sides < 4 || sides > 64 || tiers < 1 || tiers > 16)
    throw new RangeError('Invalid conifer detail')
  const positions: number[] = [],
    colors: number[] = [],
    normals: number[] = []
  function face(a: Vertex, b: Vertex, c: Vertex, color: Vertex) {
    const [u, v, w] = b.map((d, i) => d - a[i]),
      [x, y, z] = c.map((d, i) => d - a[i])
    const n = [v * z - w * y, w * x - u * z, u * y - v * x]
    const len = Math.hypot(...n)
    positions.push(...a, ...b, ...c)
    for (let k = 0; k < 3; k++) {
      colors.push(...color)
      normals.push(...n.map((d) => d / len))
    }
  }
  function ring(i: number, n: number, r: number, z: number, angle = 0): Vertex {
    const a = (2 * Math.PI * i) / n + angle
    return [r * Math.cos(a), r * Math.sin(a), z]
  }
  const bark: Vertex = [0.96, 0.52, 0.33]
  for (let i = 0; i < 5; i++) {
    const a = ring(i, 5, 0.068, 0),
      b = ring(i + 1, 5, 0.068, 0)
    const c = ring(i + 1, 5, 0.046, 0.45),
      d = ring(i, 5, 0.046, 0.45)
    face(a, b, c, bark)
    face(c, d, a, bark)
  }
  for (let j = 0; j < tiers; j++) {
    const t = j / tiers,
      base = 0.17 + t * 0.74
    const tip: Vertex = [0, 0, j === tiers - 1 ? 1 : Math.min(0.97, base + 0.31 + 0.29 / tiers)]
    const edge = (i: number) => ring(i, sides, (1 - t * 0.83) * (i % 2 ? 0.83 : 1), base + (i % 2 ? 0.043 : 0), j * 1.2)
    for (let i = 0; i < sides; i++) {
      const a = edge(i),
        b = edge((i + 1) % sides)
      const s = 0.61 + 0.35 * t + 0.09 * (i % 2)
      face(a, b, tip, [s, s, s])
      face(b, a, [0, 0, base + 0.07], [0.36, 0.39, 0.35])
    }
  }
  const attr = (v: number[]) => ({ value: new Float32Array(v), size: 3 })
  return { attributes: { positions: attr(positions), normals: attr(normals), colors: attr(colors) } }
}
