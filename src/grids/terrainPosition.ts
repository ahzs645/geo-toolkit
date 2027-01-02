import { validateDrainageGrid, type DrainageSurface } from './drainageGrid.js'

/**
 * Topographic position index, in metres. Subtract the mean of the other cell
 * centres in a circular neighbourhood from each elevation. A partial disc on
 * a slope would introduce a directional bias. Require the full neighbourhood,
 * including a neighbour along each axis, and return NaN elsewhere.
 *
 * `maxGapShare` lets a small gap count as part of a neighbourhood instead of blanking every cell
 * within the radius. Each enclosed gap up to that share of the circle's area takes heights
 * interpolated from the cells round it, for the means only. Sloping ground across a gap stays
 * neutral, and the missing cells themselves stay NaN. Larger gaps and gaps at the grid's edge are
 * never filled. The default, 0, fills none.
 */
export function terrainPositionIndex(
  grid: DrainageSurface,
  radiusM: number,
  { maxGapShare = 0 }: { maxGapShare?: number } = {},
): Float64Array {
  const { width, height, cellM: dx, cellHeightM: dy = dx } = grid
  const n = validateDrainageGrid(grid, grid.values.length)
  if (!Number.isFinite(radiusM) || radiusM <= 0) throw Error('Choose a positive terrain position radius in metres.')
  if (!(maxGapShare >= 0 && maxGapShare < 1)) throw Error('Choose a gap share from 0 to less than 1.')
  const index = new Float64Array(n).fill(NaN)
  // Keep nominal boundary cells when decimal ground spacings round up slightly.
  const limit = radiusM * (1 + 4 * Number.EPSILON)
  const rx = Math.floor(limit / dx)
  const ry = Math.floor(limit / dy)
  if (rx < 1 || ry < 1 || 2 * rx >= width || 2 * ry >= height) return index

  const values = maxGapShare
    ? bridgeGaps(grid, Math.floor((maxGapShare * Math.PI * radiusM * radiusM) / (dx * dy)))
    : grid.values

  // Sum each disc one chord at a time, using prefixes along its longer axis.
  // This also bounds the number of chords for long, thin rectangular grids.
  const transpose = ry > rx
  const [cols, rows, stepX, stepY, spacingX, spacingY] = transpose
    ? [height, width, width, 1, dy, dx]
    : [width, height, 1, width, dx, dy]
  const stride = cols + 1
  const sums = new Float64Array(stride * rows)
  const gaps = new Uint32Array(stride * rows)
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * stride + col
      const z = values[row * stepY + col * stepX]
      const valid = Number.isFinite(z)
      sums[i + 1] = sums[i] + (valid ? z : 0)
      gaps[i + 1] = gaps[i] + (valid ? 0 : 1)
    }
  }
  const halfWidth = Math.max(rx, ry)
  const halfHeight = Math.min(rx, ry)
  const chords: [number, number][] = []
  let neighbours = -1 // Exclude the centre.
  for (let y = -halfHeight; y <= halfHeight; y++) {
    let x = halfWidth
    while (x > 0 && Math.hypot(x * spacingX, y * spacingY) > limit) x--
    chords.push([y * stride - x, y * stride + x + 1])
    neighbours += 2 * x + 1
  }
  for (let row = halfHeight; row < rows - halfHeight; row++) {
    for (let col = halfWidth; col < cols - halfWidth; col++) {
      const cell = row * stepY + col * stepX
      const i = row * stride + col
      let sum = 0
      for (const [left, right] of chords) {
        if (gaps[i + right] !== gaps[i + left]) {
          sum = NaN
          break
        }
        sum += sums[i + right] - sums[i + left]
      }
      // A bridged cell lends its height to its neighbours' means and gets no result of its own.
      index[cell] = grid.values[cell] - (sum - values[cell]) / neighbours
    }
  }
  return index
}

/**
 * A copy of the heights with each enclosed gap of at most `maxCells` cells filled. The filled
 * heights solve Laplace's equation with the surrounding cells fixed, so a plane carries on across.
 */
function bridgeGaps({ width, height, values, cellM: dx, cellHeightM: dy = dx }: DrainageSurface, maxCells: number) {
  const filled = Float64Array.from(values)
  const seen = new Uint8Array(values.length)
  const across = 1 / (dx * dx)
  const down = 1 / (dy * dy)
  const total = 2 * (across + down)
  for (let start = 0; start < values.length; start++) {
    if (seen[start] || Number.isFinite(values[start])) continue
    seen[start] = 1
    const gap = [start]
    let enclosed = true
    let sum = 0
    let count = 0
    for (let at = 0; at < gap.length; at++) {
      const cell = gap[at]
      const x = cell % width
      const y = (cell - x) / width
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        enclosed = false
      }
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(width - 1, x + 1); col++) {
          const next = row * width + col
          if (Number.isFinite(values[next])) {
            sum += values[next]
            count++
          } else if (!seen[next]) {
            seen[next] = 1
            gap.push(next)
          }
        }
      }
    }
    if (!enclosed || gap.length > maxCells) continue
    for (const cell of gap) filled[cell] = sum / count
    for (let pass = 0; pass < 2000; pass++) {
      let change = 0
      for (const cell of gap) {
        const z =
          (across * (filled[cell - 1] + filled[cell + 1]) + down * (filled[cell - width] + filled[cell + width])) /
          total
        change = Math.max(change, Math.abs(z - filled[cell]))
        filled[cell] = z
      }
      if (change < 1e-7) break
    }
  }
  return filled
}

export type TerrainPosition = 'ridge' | 'neutral' | 'hollow' | 'no-data'

/** Relative highs and lows at a caller-selected relief threshold. A planar slope is neutral. */
export function classifyTerrainPosition(indexM: number, thresholdM: number): TerrainPosition {
  if (!Number.isFinite(thresholdM) || thresholdM <= 0) throw Error('Choose a positive relief threshold in metres.')
  if (!Number.isFinite(indexM)) return 'no-data'
  if (indexM >= thresholdM) return 'ridge'
  if (indexM <= -thresholdM) return 'hollow'
  return 'neutral'
}
