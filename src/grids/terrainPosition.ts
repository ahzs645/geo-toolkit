import { validateDrainageGrid, type DrainageSurface } from './drainageGrid.js'

/**
 * Topographic position index, in metres. Subtract the mean of the other cell
 * centres in a circular neighbourhood from each elevation. A partial disc on
 * a slope would introduce a directional bias. Require the full neighbourhood,
 * including a neighbour along each axis, and return NaN elsewhere.
 */
export function terrainPositionIndex(grid: DrainageSurface, radiusM: number): Float64Array {
  const { width, height, values, cellM: dx, cellHeightM: dy = dx } = grid
  const n = validateDrainageGrid(grid, values.length)
  if (!Number.isFinite(radiusM) || radiusM <= 0) throw Error('Choose a positive terrain position radius in metres.')
  const index = new Float64Array(n).fill(NaN)
  // Keep nominal boundary cells when decimal ground spacings round up slightly.
  const limit = radiusM * (1 + 4 * Number.EPSILON)
  const rx = Math.floor(limit / dx)
  const ry = Math.floor(limit / dy)
  if (rx < 1 || ry < 1 || 2 * rx >= width || 2 * ry >= height) return index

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
      index[cell] = values[cell] - (sum - values[cell]) / neighbours
    }
  }
  return index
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
