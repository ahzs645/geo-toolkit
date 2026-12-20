/** Row major. Origin at the upper left corner, x right, y down, distances and elevations in metres. */
export interface HydroGrid {
  width: number
  height: number
  cellM: number
  elevationM: ArrayLike<number>
}
export type LocalPoint = readonly [number, number]
export function cellCenter(grid: HydroGrid, index: number): LocalPoint {
  return [((index % grid.width) + 0.5) * grid.cellM, (Math.floor(index / grid.width) + 0.5) * grid.cellM]
}
export function checkGrid(g: HydroGrid) {
  const { width, height, cellM, elevationM } = g
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 3 ||
    height < 3 ||
    width * height !== elevationM.length ||
    !Number.isFinite(cellM) ||
    cellM <= 0
  )
    throw new Error('Use a rectangular grid at least 3 by 3 with positive cell size.')
  let valid = 0
  for (let i = 0; i < elevationM.length; i++) {
    if (Number.isFinite(elevationM[i])) valid++
    else if (!Number.isNaN(elevationM[i])) throw new Error('Use NaN for missing elevation.')
  }
  if (!valid) throw new Error('No elevations in the grid.')
}

export interface Drainage {
  grid: HydroGrid
  filledM: Float64Array
  /** Downstream cell index or -1 at an outlet, -2 on missing ground. */
  next: Int32Array
  /** Includes the cell itself. */
  areaM2: Float64Array
  /** Strahler order on the extracted network, zero elsewhere. */
  order: Uint16Array
  /** Upstream to downstream, with missing cells excluded. */
  sequence: Int32Array
  /** True where contributing area may be truncated by the DEM or a void. */
  edge: Uint8Array
  fillVolumeM3: number
  maxFillM: number
}

const dx = [1, 0, -1, 0, 1, -1, -1, 1]
const dy = [0, 1, 0, -1, 1, 1, -1, -1]
/** Priority-Flood after Barnes et al. (2014). Open edge and void-adjacent
 * cells seed the queue. On flats a cell follows the earlier settled parent,
 * so no artificial gradient is added to the physical elevations. */
export function extractDrainage(grid: HydroGrid, thresholdM2: number): Drainage {
  checkGrid(grid)
  if (!(Number.isFinite(thresholdM2) && thresholdM2 > 0)) throw new Error('Use a positive stream initiation area.')
  const { width: w, height: h, cellM, elevationM: z } = grid
  const n = w * h,
    filledM = Float64Array.from(z),
    next = new Int32Array(n).fill(-2)
  const edge = new Uint8Array(n),
    areaM2 = new Float64Array(n),
    order = new Uint16Array(n)
  const heap: number[] = []
  function push(i: number) {
    let k = heap.length
    while (k > 0) {
      const p = (k - 1) >> 1
      if (filledM[heap[p]] <= filledM[i]) break
      heap[k] = heap[p]
      k = p
    }
    heap[k] = i
  }
  function pop() {
    const first = heap[0],
      tail = heap.pop()!
    if (heap.length) {
      let k = 0
      while (2 * k + 1 < heap.length) {
        let j = 2 * k + 1
        if (j + 1 < heap.length && filledM[heap[j + 1]] < filledM[heap[j]]) j++
        if (filledM[tail] <= filledM[heap[j]]) break
        heap[k] = heap[j]
        k = j
      }
      heap[k] = tail
    }
    return first
  }
  const offsets = dx.map((x, i) => x + w * dy[i])
  let count = 0
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(z[i])) continue
    count++
    areaM2[i] = cellM * cellM
    if (i < w || i >= n - w || i % w === 0 || i % w === w - 1 || offsets.some((d) => !Number.isFinite(z[i + d]))) {
      edge[i] = 1
      next[i] = -1
      push(i)
    }
  }
  let fillVolumeM3 = 0,
    maxFillM = 0
  while (heap.length) {
    const i = pop(),
      x = i % w
    for (let d = 0; d < 8; d++) {
      const j = i + offsets[d]
      if (x + dx[d] < 0 || x + dx[d] >= w || next[j] !== -2 || !Number.isFinite(z[j])) continue
      next[j] = i
      filledM[j] = Math.max(z[j], filledM[i])
      const rise = filledM[j] - z[j]
      fillVolumeM3 += rise * cellM * cellM
      maxFillM = Math.max(maxFillM, rise)
      push(j)
    }
  }
  // D8 steepest positive drop per unit distance. An edge may drain inward.
  const indegree = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (next[i] === -2) continue
    let best = 0
    const x = i % w
    for (let d = 0; d < 8; d++) {
      if (x + dx[d] < 0 || x + dx[d] >= w) continue
      const j = i + offsets[d]
      const slope = (filledM[i] - filledM[j]) / (d < 4 ? 1 : Math.SQRT2)
      if (slope > best) {
        next[i] = j
        best = slope
      }
    }
    if (next[i] >= 0) indegree[next[i]]++
  }
  const sequence = new Int32Array(count),
    ties = new Uint8Array(n)
  let length = 0
  for (let i = 0; i < n; i++) if (next[i] !== -2 && !indegree[i]) sequence[length++] = i
  for (let k = 0; k < length; k++) {
    const i = sequence[k],
      j = next[i]
    if (areaM2[i] >= thresholdM2) order[i] = order[i] ? order[i] + ties[i] : 1
    if (j < 0) continue
    edge[j] |= edge[i]
    areaM2[j] += areaM2[i]
    if (order[i] > order[j]) {
      order[j] = order[i]
      ties[j] = 0
    } else if (order[i] && order[i] === order[j]) ties[j] = 1
    if (!--indegree[j]) sequence[length++] = j
  }
  if (length !== count) throw new Error('Drainage cycle detected.')
  return { grid, filledM, next, areaM2, order, sequence, edge, fillVolumeM3, maxFillM }
}

export function delineateWatershed(flow: Drainage, outlet: number) {
  const { sequence, next, areaM2, edge } = flow
  if (!Number.isInteger(outlet) || outlet < 0 || outlet >= next.length || next[outlet] === -2)
    throw new Error('Pick an outlet on valid terrain.')
  const mask = new Uint8Array(next.length)
  mask[outlet] = 1
  for (let k = sequence.length - 1; k >= 0; k--) {
    const i = sequence[k]
    if (next[i] >= 0 && mask[next[i]]) mask[i] = 1
  }
  return { mask, areaM2: areaM2[outlet], edgeAffected: Boolean(edge[outlet]) }
}

/** Maximal downstream polylines, split at confluences. Junctions belong to both incident lines. */
export function drainageLines(flow: Drainage) {
  const { next, order, sequence } = flow
  const incoming = new Uint8Array(next.length)
  for (const i of sequence) if (order[i] && next[i] >= 0) incoming[next[i]]++
  const lines: { cells: number[]; order: number }[] = []
  for (const start of sequence) {
    if (!order[start] || incoming[start] === 1 || next[start] < 0) continue
    const cells = [start]
    let i = start
    do {
      i = next[i]
      cells.push(i)
    } while (incoming[i] === 1 && next[i] >= 0)
    lines.push({ cells, order: order[start] })
  }
  return lines
}
