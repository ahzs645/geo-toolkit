/**
 * Local surface routing. Contributing areas include each supported cell once.
 * Off-grid ground and holes contribute no runoff. No rain, infiltration, drains
 * or water levels are modelled. Flat and filled areas can have arbitrary routes.
 */
import {
  downstream as nextCell,
  fillDepressions as fillSurface,
  flowDirections as squareFlowDirections,
  MISSING,
  OUTLET,
} from '../analysis/flow.js'
import {
  drainageCellCentre,
  validateDrainageGrid,
  type DrainageGrid,
  type DrainageSurface,
  type DrainageToLonLat,
} from './drainageGrid.js'

/** D8 neighbour order: E, SE, S, SW, W, NW, N, NE (rows run south). */
export const D8_ROW_OFFSETS = [0, 1, 1, 1, 0, -1, -1, -1] as const
export const D8_COLUMN_OFFSETS = [1, 1, 0, -1, -1, -1, 0, 1] as const
export { MISSING, OUTLET }

export interface FilledSurface {
  filled: DrainageSurface
  /** Filled minus original in metres, including the routing gradient. Missing cells stay NaN. Routing adjustment only. */
  depth: Float64Array
}

/**
 * Priority-Flood+ε (Barnes, Lehman & Mulla 2014). Seed at the grid edge and
 * every cell next to a missing one. Raise depressions to the spill level plus `epsilon`
 * per cell, so every filled cell has a strictly lower neighbour and D8 never stalls on a flat.
 * Raised cells use a FIFO queue. Set epsilon to zero only for spill levels, since true flats can then remain.
 */
export function fillDepressions(grid: DrainageSurface, { epsilon = 1e-5 }: { epsilon?: number } = {}): FilledSurface {
  validateDrainageGrid(grid, grid.values.length)
  if (!Number.isFinite(epsilon) || epsilon < 0) throw Error('Choose a nonnegative routing gradient.')
  // Flooding depends on adjacency, not spacing. Keep the rectangular
  // cell metadata when adapting the shared surface back to a dense grid.
  const { filled, depth } = fillSurface(grid, { epsilon })
  return { filled: { ...grid, ...filled }, depth }
}

/**
 * Static capacity to the spill surface under eight-way connectivity. Edges
 * and gaps are open outlets. No routing gradient, storm, infiltration or
 * pipe network is included. Missing depths and unsupported totals are NaN.
 */
export function depressionStorage(grid: DrainageSurface) {
  const { depth: depthM } = fillDepressions(grid, { epsilon: 0 })
  const cellArea = grid.cellM * (grid.cellHeightM ?? grid.cellM)
  let coveredCells = 0
  let storedCells = 0
  let maxDepthM = 0
  let sum = 0
  for (let i = 0; i < depthM.length; i++) {
    const depth = depthM[i]
    if (!Number.isFinite(depth)) continue
    coveredCells++
    // Even a constant raster can vary by a few ulps after bilinear sampling.
    // Ignore only floating-point noise so it cannot inflate the wetted area.
    if (depth <= 8 * Number.EPSILON * Math.max(1, Math.abs(grid.values[i]))) {
      depthM[i] = 0
      continue
    }
    storedCells++
    sum += depth
    maxDepthM = Math.max(maxDepthM, depth)
  }
  return {
    depthM,
    coveredCells,
    areaM2: coveredCells ? storedCells * cellArea : NaN,
    volumeM3: coveredCells ? sum * cellArea : NaN,
    maxDepthM: coveredCells ? maxDepthM : NaN,
  }
}

/**
 * Each cell drains to the neighbour with the steepest drop per ground distance.
 * Ties follow the documented D8 order. Boundary cells may still drain inwards.
 * {@link OUTLET} where no neighbour is lower — on a filled surface, only cells on the grid edge or
 * beside missing data — and {@link MISSING} for missing cells.
 */
export function flowDirections(filled: DrainageSurface): Int8Array {
  const { width: w, height: h, values: z } = filled
  validateDrainageGrid(filled, z.length)
  const dx = filled.cellM,
    dy = filled.cellHeightM ?? dx
  if (dx === dy) return squareFlowDirections(filled)
  // Compare gradients in units of east-west cell width for rectangular cells.
  const vertical = dx / dy
  const diagonal = dx / Math.hypot(dx, dy)
  const dirs = new Int8Array(w * h)
  for (let row = 0; row < h; row++)
    for (let col = 0; col < w; col++) {
      const i = row * w + col,
        zi = z[i]
      if (!Number.isFinite(zi)) {
        dirs[i] = MISSING
        continue
      }
      let best = 0,
        dir = OUTLET
      for (let k = 0; k < 8; k++) {
        const r = row + D8_ROW_OFFSETS[k],
          q = col + D8_COLUMN_OFFSETS[k]
        if (r < 0 || q < 0 || r >= h || q >= w) continue
        const zj = z[r * w + q]
        if (!Number.isFinite(zj)) continue
        const drop = (zi - zj) * (k & 1 ? diagonal : k & 2 ? vertical : 1)
        if (drop > best) {
          best = drop
          dir = k
        }
      }
      dirs[i] = dir
    }
  return dirs
}

/** Downstream cell of `i`, or −1 at an outlet or a missing cell. */
export function downstream(dirs: Int8Array, width: number, i: number): number {
  return nextCell(dirs, width, i)
}

/** Contributing area in m² of every cell, itself included; 0 for missing cells. */
export function flowAccumulation(
  dirs: Int8Array,
  grid: Pick<DrainageGrid, 'width' | 'cellM' | 'cellHeightM'>,
): Float64Array {
  const n = dirs.length,
    w = grid.width,
    area = grid.cellM * (grid.cellHeightM ?? grid.cellM)
  if (!Number.isInteger(w) || w < 1 || n % w || !Number.isFinite(area) || !(grid.cellM > 0 && area > 0))
    throw Error('Choose positive grid spacings and a matching row width.')
  let supported = 0
  const acc = new Float64Array(n),
    inflow = new Uint8Array(n),
    queue = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    if (dirs[i] === MISSING) continue
    supported++
    acc[i] = area
    if (dirs[i] === OUTLET) continue
    const j = downstream(dirs, w, i)
    if (
      dirs[i] < 0 ||
      dirs[i] > 7 ||
      j < 0 ||
      j >= n ||
      dirs[j] === MISSING ||
      (i % w) + D8_COLUMN_OFFSETS[dirs[i]] !== j % w
    )
      throw Error('D8 flow points outside supported terrain.')
    inflow[j]++
  }
  let head = 0,
    tail = 0
  for (let i = 0; i < n; i++) if (dirs[i] !== MISSING && !inflow[i]) queue[tail++] = i
  while (head < tail) {
    const i = queue[head++],
      j = downstream(dirs, w, i)
    if (j < 0) continue
    acc[j] += acc[i]
    if (!--inflow[j]) queue[tail++] = j
  }
  if (tail !== supported) throw Error('The supplied D8 grid contains a cycle.')
  return acc
}

export interface StreamProperties {
  id: string
  /** Contributing area at the segment's downstream end, hectares. */
  areaHa: number
  lengthM: number
}
export type StreamCollection = GeoJSON.FeatureCollection<GeoJSON.LineString, StreamProperties>

interface StreamSegment {
  cells: number[]
  lengthM: number
}

/** Cell paths of stream segments, split at confluences, heads shorter than `minLengthM` dropped. */
function streamSegments(
  acc: Float64Array,
  dirs: Int8Array,
  grid: DrainageSurface,
  thresholdM2: number,
  minLengthM: number,
): StreamSegment[] {
  const n = validateDrainageGrid(grid, dirs.length),
    w = grid.width
  if (
    acc.length !== n ||
    !Number.isFinite(thresholdM2) ||
    thresholdM2 < 0 ||
    !Number.isFinite(minLengthM) ||
    minLengthM < 0
  )
    throw Error('Choose nonnegative stream thresholds and matching flow grids.')
  const dx = grid.cellM,
    dy = grid.cellHeightM ?? dx
  const diagonal = dx === dy ? dx * Math.SQRT2 : Math.hypot(dx, dy)
  const inflow = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (dirs[i] === MISSING || !(acc[i] >= thresholdM2)) continue
    const j = downstream(dirs, w, i)
    if (j >= 0) inflow[j]++
  }
  const segments: StreamSegment[] = []
  for (let start = 0; start < n; start++) {
    if (dirs[start] === MISSING || !(acc[start] >= thresholdM2) || inflow[start] === 1) continue
    const cells = [start]
    let lengthM = 0,
      i = start
    for (;;) {
      const j = downstream(dirs, w, i)
      if (j < 0) break
      if (j >= n || dirs[j] === MISSING || cells.length >= n) throw Error('Invalid downstream path.')
      lengthM += dirs[i] & 1 ? diagonal : dirs[i] & 2 ? dy : dx
      cells.push(j)
      if (inflow[j] !== 1) break
      i = j
    }
    if (cells.length < 2) continue
    const head = inflow[start] === 0,
      endsAtConfluence = inflow[cells[cells.length - 1]] > 1
    if (head && endsAtConfluence && lengthM < minLengthM) continue
    segments.push({ cells, lengthM })
  }
  return segments
}

/**
 * Stream lines where the contributing area reaches `thresholdM2`, in lon/lat, one feature per
 * reach between heads, confluences and outlets. First-order reaches shorter than `minLengthM`
 * that end at a confluence are dropped as stubs.
 */
export function extractStreams(
  acc: Float64Array,
  dirs: Int8Array,
  grid: DrainageSurface,
  toLonLat: DrainageToLonLat,
  {
    thresholdM2,
    minLengthM = 5 * Math.max(grid.cellM, grid.cellHeightM ?? grid.cellM),
    idPrefix = 'stream',
  }: { thresholdM2: number; minLengthM?: number; idPrefix?: string },
): StreamCollection {
  return {
    type: 'FeatureCollection',
    features: streamSegments(acc, dirs, grid, thresholdM2, minLengthM).map((segment, index) => ({
      type: 'Feature',
      properties: {
        id: `${idPrefix}-${index + 1}`,
        areaHa: acc[segment.cells[segment.cells.length - 1]] / 10_000,
        lengthM: segment.lengthM,
      },
      geometry: { type: 'LineString', coordinates: segment.cells.map((i) => toLonLat(drainageCellCentre(grid, i))) },
    })),
  }
}
