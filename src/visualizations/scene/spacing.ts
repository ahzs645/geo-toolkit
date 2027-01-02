import type { PointSceneProps } from './types.js'

type Box = PointSceneProps['bounds']

/** Cells along the longer side of a scene. Wider than most gaps and narrower than most crowns. */
const ALONG = 64
/** Stored in a byte per cell: the doublings of the count. A million returns in one cell is the most. */
const DOUBLINGS = 20
/** The thinnest part of a crown counts as a sixteenth of the usual density. */
const SPARSEST = 1 / 16
/** With no more points than this in a cell and all round it, they are strays. They stay as small as most points. */
const STRAYS = 2

export interface SpacingGrid {
  /** Columns, rows and layers. Columns are a multiple of four. */
  size: [number, number, number]
  /** West, south and bottom edge, then one over the extent along each axis. */
  low: [number, number, number]
  scale: [number, number, number]
  /** Width of a cell in metres. Divided by 2^(10 × value / 255) it is the distance between points. */
  cell: number
  values: Uint8Array
}

/**
 * How far apart the points of a scene are, cell by cell. Every point in a cell covers its share of the cell's face, so
 * n of them stand width / √n apart as they are seen. Sets that come and go with the view are added and taken away
 * without counting the others again.
 */
export function pointSpacing() {
  let box = '',
    counts = new Uint32Array(),
    grid: SpacingGrid | null = null
  const counted = new Set<Float32Array>()
  const add = (positions: Float32Array, sign: 1 | -1) => {
    const { size, low, cell } = grid!
    const [nx, ny, nz] = size
    for (let i = 0; i < positions.length; i += 3) {
      const x = Math.min(nx - 1, Math.max(0, Math.floor((positions[i] - low[0]) / cell)))
      const y = Math.min(ny - 1, Math.max(0, Math.floor((positions[i + 1] - low[1]) / cell)))
      const z = Math.min(nz - 1, Math.max(0, Math.floor((positions[i + 2] - low[2]) / cell)))
      counts[(z * ny + y) * nx + x] += sign
    }
  }
  /** The grid for these sets, and the same object while they are the same. */
  return (bounds: Box, sets: readonly Float32Array[]) => {
    const key = bounds.join()
    let changed = key !== box || !grid
    if (changed) {
      box = key
      const span = [0, 1, 2].map((i) => Math.max(1e-3, bounds[i + 3] - bounds[i]))
      const cell = Math.max(span[0], span[1], span[2]) / ALONG
      const cells = span.map((s) => Math.max(1, Math.ceil(s / cell - 1e-6)))
      const size: SpacingGrid['size'] = [Math.ceil(cells[0] / 4) * 4, cells[1], cells[2]]
      const scale = size.map((n) => 1 / (n * cell)) as SpacingGrid['scale']
      counts = new Uint32Array(size[0] * size[1] * size[2])
      grid = { size, low: [bounds[0], bounds[1], bounds[2]], scale, cell, values: new Uint8Array() }
      counted.clear()
    }
    const wanted = new Set(sets)
    for (const old of counted)
      if (!wanted.has(old)) {
        add(old, -1)
        counted.delete(old)
        changed = true
      }
    for (const set of wanted)
      if (!counted.has(set)) {
        add(set, 1)
        counted.add(set)
        changed = true
      }
    if (changed) grid = { ...grid!, values: encode(counts, grid!.size) }
    return grid!
  }
}

function encode(counts: Uint32Array, [nx, ny, nz]: SpacingGrid['size']) {
  const filled = counts.filter(Boolean).sort()
  // The density that half of all points stand in or above, rather than half of the cells.
  let total = 0
  for (const n of filled) total += n
  let usual = 1
  for (let i = filled.length - 1, seen = 0; i >= 0 && seen < total / 2; i--) seen += usual = filled[i]
  const least = Math.max(1, usual * SPARSEST)
  const doublings = (n: number) => Math.min(255, Math.round((255 * Math.log2(Math.max(least, n))) / DOUBLINGS))
  const values = new Uint8Array(counts.length)
  const sums = new Uint32Array(counts.length)
  const near = new Uint8Array(counts.length)
  // Values are read between cells. An empty one takes after its neighbours, or points at an edge would swell.
  for (let z = 0, i = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++, i++) {
        if (!counts[i]) continue
        let about = counts[i]
        if (about <= STRAYS)
          for (let c = Math.max(0, z - 1); c <= Math.min(nz - 1, z + 1); c++)
            for (let b = Math.max(0, y - 1); b <= Math.min(ny - 1, y + 1); b++)
              for (let a = Math.max(0, x - 1); a <= Math.min(nx - 1, x + 1); a++) {
                const k = (c * ny + b) * nx + a
                if (k !== i) about += counts[k]
              }
        const value = (values[i] = doublings(about <= STRAYS ? usual : counts[i]))
        for (let c = Math.max(0, z - 1); c <= Math.min(nz - 1, z + 1); c++)
          for (let b = Math.max(0, y - 1); b <= Math.min(ny - 1, y + 1); b++)
            for (let a = Math.max(0, x - 1); a <= Math.min(nx - 1, x + 1); a++) {
              const k = (c * ny + b) * nx + a
              if (counts[k]) continue
              sums[k] += value
              near[k]++
            }
      }
  for (let i = 0; i < counts.length; i++) if (near[i]) values[i] = Math.round(sums[i] / near[i])
  return values
}
