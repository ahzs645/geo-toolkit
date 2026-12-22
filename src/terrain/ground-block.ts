/**
 * A window of ground lifted out as a solid block: the ground on top, walls down to a flat base. It
 * is closed, so it can be 3D printed, and small enough to turn on a phone (`maxVertices`).
 *
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md: the round block with a
 * clean rim, the vertex budgets for a phone and a desktop, and the base depth taken from the relief.
 * Written here: the rim is cut through the cells it crosses rather than by moving vertices onto the
 * circle (which folds some triangles and leaves gaps where they are dropped), the square block, the
 * filled holes and the check that a mesh is closed.
 *
 * Local metres: x east, y north, z up, (0, 0) at the window's centre and z 0 at the block's base.
 * Triangles run counter-clockwise seen from outside.
 *
 * No DOM, three.js or Node APIs.
 */
import type { GroundWindow } from './dem-grid.js'

export type GroundBlockShape = 'round' | 'square'

export interface GroundBlockOptions {
  /** Default round. */
  shape?: GroundBlockShape
  /** Half the block's width, metres; the widest that fits in the window when left out or too large. */
  radiusMeters?: number
  /** Heights are drawn this many times their own (default 1). */
  exaggeration?: number
  /** Most vertices on the top surface (default 200,000). A block of finer cells than that takes a coarser step. */
  maxVertices?: number
  /** Metres between vertices, when coarser than `maxVertices` asks for. Never finer than the window's cells. */
  stepMeters?: number
  /**
   * Metres of ground kept under the lowest point, before exaggeration. Default 15% of the relief or
   * 2.5% of the radius, whichever is more, so flat ground is still a slab with visible sides.
   */
  baseDepthMeters?: number
}

/** Good budgets for `maxVertices`: a phone's GPU and memory, and a desktop's. */
export const GROUND_BLOCK_VERTICES = { phone: 80_000, desktop: 200_000 } as const

export interface GroundBlockMesh {
  /** x, y, z per vertex. */
  positions: Float32Array
  /** Unit normals per vertex. */
  normals: Float32Array
  indices: Uint32Array
}

export interface GroundBlock {
  shape: GroundBlockShape
  /**
   * The ground, smooth-shaded. `uvs` places a north-up picture of the whole window: u from its west
   * edge to its east, v from its north edge (0) to its south (1), as image rows run and as glTF reads it.
   */
  top: GroundBlockMesh & { uvs: Float32Array }
  /** The walls and base, with their own copies of the rim so the edge stays sharp. */
  sides: GroundBlockMesh
  /** Half the block's width as cut, metres. */
  radiusMeters: number
  /** Metres between vertices of the top. */
  stepMeters: number
  exaggeration: number
  /** True elevations of the block's lowest and highest ground, and of its base (z 0). */
  minElevation: number
  maxElevation: number
  baseElevation: number
  /** The share of the top that had no elevation and was filled in from the ground round it, 0–1. */
  filledShare: number
}

/** Corners this near the rim, in steps, are taken as on it, so no sliver is cut beside them. */
const ON_RIM = 0.03
/** Fewer steps than this across the radius is not a shape worth drawing. */
const MIN_STEPS = 4

/**
 * The elevation at a position in cells (whole numbers are cell centres), bilinear; past the window's
 * edge the nearest cell's. NaN only where all the cells round it are missing.
 */
export function groundElevationAt(
  window: Pick<GroundWindow, 'width' | 'height' | 'elevations'>,
  col: number,
  row: number,
): number {
  const { width, height, elevations } = window
  const x = Math.min(width - 1, Math.max(0, col)),
    y = Math.min(height - 1, Math.max(0, row))
  const c0 = Math.floor(x),
    r0 = Math.floor(y)
  const c1 = Math.min(width - 1, c0 + 1),
    r1 = Math.min(height - 1, r0 + 1)
  const fx = x - c0,
    fy = y - r0
  let sum = 0,
    weight = 0
  const add = (value: number, w: number) => {
    if (w > 0 && Number.isFinite(value)) {
      sum += value * w
      weight += w
    }
  }
  add(elevations[r0 * width + c0], (1 - fx) * (1 - fy))
  add(elevations[r0 * width + c1], fx * (1 - fy))
  add(elevations[r1 * width + c0], (1 - fx) * fy)
  add(elevations[r1 * width + c1], fx * fy)
  return weight > 0 ? sum / weight : NaN
}

/**
 * Fills missing values in place from the values round them: inwards from a hole's edge, then smoothed
 * so the patch is a sheet stretched over the hole. Every filled value lies between its neighbours', so
 * a hole never becomes a spike. A grid with no values at all is left alone.
 */
function fillMissing(grid: Float32Array, width: number, height: number): void {
  const missing: number[] = []
  for (let i = 0; i < grid.length; i++) if (!Number.isFinite(grid[i])) missing.push(i)
  if (!missing.length || missing.length === grid.length) return
  const mean = (i: number) => {
    const c = i % width,
      r = (i - c) / width
    let sum = 0,
      count = 0
    const add = (value: number) => {
      if (Number.isFinite(value)) {
        sum += value
        count++
      }
    }
    if (c > 0) add(grid[i - 1])
    if (c < width - 1) add(grid[i + 1])
    if (r > 0) add(grid[i - width])
    if (r < height - 1) add(grid[i + width])
    return count ? sum / count : NaN
  }
  // Ring by ring: a ring's values are worked out before any is written, so the scan order leaves no streaks.
  const order: number[] = []
  const queued = new Uint8Array(grid.length)
  let ring = missing.filter((i) => Number.isFinite(mean(i)))
  for (const i of ring) queued[i] = 1
  while (ring.length) {
    const values = ring.map(mean)
    ring.forEach((i, k) => (grid[i] = values[k]))
    order.push(...ring)
    const next: number[] = []
    for (const i of ring) {
      const c = i % width
      for (const n of [c > 0 ? i - 1 : -1, c < width - 1 ? i + 1 : -1, i - width, i + width])
        if (n >= 0 && n < grid.length && !queued[n] && !Number.isFinite(grid[n])) {
          queued[n] = 1
          next.push(n)
        }
    }
    ring = next
  }
  for (let pass = 0; pass < 100; pass++) {
    let largest = 0
    for (const i of order) {
      const value = mean(i)
      largest = Math.max(largest, Math.abs(value - grid[i]))
      grid[i] = value
    }
    if (largest < 0.005) break
  }
}

/** Unit normals from the triangles meeting at each vertex, weighted by their area. */
function smoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length)
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3,
      b = indices[t + 1] * 3,
      c = indices[t + 2] * 3
    const ux = positions[b] - positions[a],
      uy = positions[b + 1] - positions[a + 1],
      uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a],
      vy = positions[c + 1] - positions[a + 1],
      vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx
    for (const i of [a, b, c]) {
      normals[i] += nx
      normals[i + 1] += ny
      normals[i + 2] += nz
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2])
    if (length > 0) for (let k = 0; k < 3; k++) normals[i + k] /= length
    else normals[i + 2] = 1
  }
  return normals
}

/** The ground of a window as a closed block, or null where the window has no elevations or is only a few cells wide. */
export function groundBlock(window: GroundWindow, options: GroundBlockOptions = {}): GroundBlock | null {
  const { shape = 'round', exaggeration = 1, maxVertices = GROUND_BLOCK_VERTICES.desktop } = options
  if (!(exaggeration > 0)) throw new RangeError('A ground block needs a positive exaggeration')
  const { width, height, cellSizeMeters: cell } = window
  const [centerCol, centerRow] = window.centerCell
  // Vertices stand on cell centres where the step allows, so the ground is read, not resampled.
  const anchorCol = Math.round(centerCol),
    anchorRow = Math.round(centerRow)
  const round = shape === 'round'
  const [midCol, midRow] = round ? [centerCol, centerRow] : [anchorCol, anchorRow]
  const widest = Math.min(midCol, midRow, width - 1 - midCol, height - 1 - midRow)
  const wanted = Math.min(widest, options.radiusMeters === undefined ? Infinity : options.radiusMeters / cell)
  if (!(wanted >= MIN_STEPS)) return null
  // Steps across the radius that fit the budget: πn² + 8n vertices in a round block, (2n + 1)² in a square one.
  const budget = Math.max(200, maxVertices)
  const across = round
    ? (Math.sqrt(16 + Math.PI * budget) - 4) / Math.PI
    : Math.floor((Math.sqrt(budget) - 1) / 2 + 1e-9)
  const step = Math.max(1, wanted / across, Math.min((options.stepMeters ?? 0) / cell, wanted / MIN_STEPS))
  const half = round ? Math.ceil((wanted + 1) / step) : Math.floor(wanted / step + 1e-6)
  const radius = round ? wanted : half * step

  const size = 2 * half + 1
  const heights = new Float32Array(size * size)
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++)
      heights[j * size + i] = groundElevationAt(window, anchorCol + (i - half) * step, anchorRow + (j - half) * step)
  const known = Uint8Array.from(heights, (h) => (Number.isFinite(h) ? 1 : 0))
  if (!known.includes(1)) return null
  fillMissing(heights, size, size)

  // Positions in cells east and south of the block's middle until the base is known.
  const xs: number[] = [],
    ys: number[] = [],
    elevations: number[] = []
  const rim: number[] = []
  const offsetX = anchorCol - midCol,
    offsetY = anchorRow - midRow
  const at = (i: number, offset: number) => offset + (i - half) * step
  const vertex = (x: number, y: number, elevation: number, onRim: boolean) => {
    xs.push(x)
    ys.push(y)
    elevations.push(elevation)
    rim.push(onRim ? 1 : 0)
    return xs.length - 1
  }

  const grid = new Int32Array(size * size).fill(-1)
  const tolerance = ON_RIM * step
  let filled = 0
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const x = at(i, offsetX),
        y = at(j, offsetY)
      const distance = round ? Math.hypot(x, y) : 0
      if (round && distance > radius + tolerance) continue
      const onRim = round ? distance > radius - tolerance : i === 0 || j === 0 || i === size - 1 || j === size - 1
      grid[j * size + i] = vertex(x, y, heights[j * size + i], onRim)
      if (!known[j * size + i]) filled++
    }
  const gridVertices = xs.length

  // The rim crosses a grid line once between a corner inside and one outside; both cells beside that
  // line share the one vertex made there, which is what keeps the surface whole.
  const crossings = new Map<number, number>()
  const crossing = (inside: number, outside: number): number => {
    const corner = grid[inside]
    if (rim[corner]) return corner
    const horizontal = Math.abs(inside - outside) === 1
    const key = Math.min(inside, outside) * 2 + (horizontal ? 0 : 1)
    const made = crossings.get(key)
    if (made !== undefined) return made
    const x0 = xs[corner],
      y0 = ys[corner]
    const toward = Math.sign(outside - inside)
    const x = horizontal ? toward * Math.sqrt(Math.max(0, radius * radius - y0 * y0)) : x0
    const y = horizontal ? y0 : toward * Math.sqrt(Math.max(0, radius * radius - x0 * x0))
    const share = Math.min(1, (Math.abs(x - x0) + Math.abs(y - y0)) / step)
    const elevation = heights[inside] + (heights[outside] - heights[inside]) * share
    const index = vertex(x, y, elevation, true)
    crossings.set(key, index)
    return index
  }

  const top: number[] = []
  const rimEdges = new Map<number, [number, number]>()
  // Rim vertices stay well under 2²⁶, so a pair of them is one exact number.
  const edgeKey = (a: number, b: number) => a * 0x4000000 + b
  const edge = (a: number, b: number) => {
    if (rim[a] && rim[b] && !rimEdges.delete(edgeKey(b, a))) rimEdges.set(edgeKey(a, b), [a, b])
  }
  const triangle = (a: number, b: number, c: number) => {
    top.push(a, b, c)
    edge(a, b)
    edge(b, c)
    edge(c, a)
  }
  for (let j = 0; j < size - 1; j++)
    for (let i = 0; i < size - 1; i++) {
      // Counter-clockwise from above: north-west, south-west, south-east, north-east.
      const nw = j * size + i
      const corners = [nw, nw + size, nw + size + 1, nw + 1]
      const inside = corners.map((c) => grid[c] >= 0)
      if (inside.every(Boolean)) {
        const [a, b, c, d] = corners.map((k) => grid[k])
        // Split along the gentler diagonal, so a bank or ditch at an angle is not notched.
        if (Math.abs(elevations[a] - elevations[c]) <= Math.abs(elevations[b] - elevations[d])) {
          triangle(a, b, c)
          triangle(a, c, d)
        } else {
          triangle(b, c, d)
          triangle(b, d, a)
        }
        continue
      }
      if (!inside.some(Boolean)) continue
      const outline: number[] = []
      const put = (v: number) => {
        if (outline[outline.length - 1] !== v && outline[0] !== v) outline.push(v)
      }
      for (let k = 0; k < 4; k++) {
        const next = (k + 1) % 4
        if (inside[k]) put(grid[corners[k]])
        if (inside[k] !== inside[next])
          put(inside[k] ? crossing(corners[k], corners[next]) : crossing(corners[next], corners[k]))
      }
      for (let k = 1; k + 1 < outline.length; k++) triangle(outline[0], outline[k], outline[k + 1])
    }

  // Grid corners the rim's cells left out (a lone corner on the rim) are dropped with their numbers.
  const used = new Int32Array(xs.length).fill(-1)
  let count = 0
  for (const v of top) if (used[v] < 0) used[v] = count++
  let minElevation = Infinity,
    maxElevation = -Infinity
  for (let v = 0; v < xs.length; v++)
    if (used[v] >= 0) {
      minElevation = Math.min(minElevation, elevations[v])
      maxElevation = Math.max(maxElevation, elevations[v])
    }
  const baseDepth = options.baseDepthMeters ?? Math.max(0.15 * (maxElevation - minElevation), 0.025 * radius * cell)
  if (!(baseDepth > 0)) throw new RangeError('A ground block needs a base below its lowest ground')
  const baseElevation = minElevation - baseDepth

  const positions = new Float32Array(count * 3),
    uvs = new Float32Array(count * 2)
  for (let v = 0; v < xs.length; v++) {
    const index = used[v]
    if (index < 0) continue
    positions[index * 3] = (xs[v] + midCol - centerCol) * cell
    positions[index * 3 + 1] = -(ys[v] + midRow - centerRow) * cell
    positions[index * 3 + 2] = (elevations[v] - baseElevation) * exaggeration
    uvs[index * 2] = (midCol + xs[v] + 0.5) / width
    uvs[index * 2 + 1] = (midRow + ys[v] + 0.5) / height
  }
  const indices = Uint32Array.from(top, (v) => used[v])
  const edges = [...rimEdges.values()].map(([a, b]) => [used[a], used[b]] as const)
  return {
    shape,
    top: { positions, normals: smoothNormals(positions, indices), uvs, indices },
    sides: blockSides(positions, edges, round),
    radiusMeters: radius * cell,
    stepMeters: step * cell,
    exaggeration,
    minElevation,
    maxElevation,
    baseElevation,
    filledShare: filled / gridVertices,
  }
}

/** Walls under each rim edge (which run counter-clockwise from above) and the flat base. */
function blockSides(top: Float32Array, edges: readonly (readonly [number, number])[], round: boolean): GroundBlockMesh {
  const positions = new Float32Array((edges.length * 6 + 1) * 3),
    normals = new Float32Array(positions.length)
  const indices = new Uint32Array(edges.length * 9)
  let v = 0,
    t = 0
  const put = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => {
    positions.set([x, y, z], v * 3)
    normals.set([nx, ny, nz], v * 3)
    return v++
  }
  const middle = put(0, 0, 0, 0, 0, -1)
  for (const [a, b] of edges) {
    const ax = top[a * 3],
      ay = top[a * 3 + 1],
      bx = top[b * 3],
      by = top[b * 3 + 1]
    const length = Math.hypot(bx - ax, by - ay)
    // A round wall is shaded as the cylinder it stands for; a square one is flat along each side.
    const outward = (x: number, y: number): [number, number] => {
      const r = Math.hypot(x, y)
      return round ? [x / r, y / r] : [(by - ay) / length, (ax - bx) / length]
    }
    const na = outward(ax, ay),
      nb = outward(bx, by)
    const a1 = put(ax, ay, top[a * 3 + 2], ...na, 0),
      b1 = put(bx, by, top[b * 3 + 2], ...nb, 0)
    const a0 = put(ax, ay, 0, ...na, 0),
      b0 = put(bx, by, 0, ...nb, 0)
    const baseA = put(ax, ay, 0, 0, 0, -1),
      baseB = put(bx, by, 0, 0, 0, -1)
    indices.set([a0, b0, b1, a0, b1, a1, middle, baseB, baseA], t)
    t += 9
  }
  return { positions, normals, indices }
}

export interface ClosedMeshReport {
  /** Every edge is shared by exactly two triangles that run along it in opposite directions. */
  closed: boolean
  triangles: number
  /** Edges that break the rule. */
  badEdges: number
  /** Triangles with two corners in the same place. */
  collapsed: number
  /** The enclosed volume, cubic units; negative when the faces point inwards. */
  volume: number
}

/**
 * Whether meshes together enclose a solid, as a slicer needs. Vertices in exactly the same place count
 * as one, so it reads a file's separate triangles (STL) as well as an indexed mesh.
 */
export function checkClosedMesh(
  meshes: readonly { positions: ArrayLike<number>; indices?: ArrayLike<number> }[],
): ClosedMeshReport {
  const places = new Map<string, number>()
  const edges = new Map<number, number>()
  let triangles = 0,
    collapsed = 0,
    six = 0
  for (const { positions: p, indices } of meshes) {
    const place = new Int32Array(p.length / 3)
    for (let i = 0; i < place.length; i++) {
      // `+ 0` makes −0 and 0 the same place.
      const key = `${p[i * 3] + 0},${p[i * 3 + 1] + 0},${p[i * 3 + 2] + 0}`
      let id = places.get(key)
      if (id === undefined) places.set(key, (id = places.size))
      place[i] = id
    }
    const count = indices ? indices.length : place.length
    for (let t = 0; t + 2 < count; t += 3) {
      const [i, j, k] = indices ? [indices[t], indices[t + 1], indices[t + 2]] : [t, t + 1, t + 2]
      triangles++
      const ids = [place[i], place[j], place[k]]
      if (ids[0] === ids[1] || ids[1] === ids[2] || ids[2] === ids[0]) {
        collapsed++
        continue
      }
      for (let e = 0; e < 3; e++) {
        const a = ids[e],
          b = ids[(e + 1) % 3]
        // +1 one way and +2³ the other: a good edge comes to exactly 9.
        const key = Math.min(a, b) * 0x4000000 + Math.max(a, b)
        edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : 8))
      }
      const [a, b, c] = [i * 3, j * 3, k * 3]
      six +=
        p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])
    }
  }
  let badEdges = 0
  for (const uses of edges.values()) if (uses !== 9) badEdges++
  return { closed: triangles > 0 && badEdges === 0 && collapsed === 0, triangles, badEdges, collapsed, volume: six / 6 }
}
