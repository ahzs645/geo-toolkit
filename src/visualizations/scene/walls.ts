/**
 * Trim only the part of a column side completely covered by an adjacent solid column.
 * Positive distances shorten the side from below; negative ones shorten it from above.
 * Leave cells spanning multiple levels, nonregular spacing and sparse extents untouched.
 */
export function coveredWalls(xyz: Float32Array, heights: Float32Array, size: number, capacity: number) {
  let west = Infinity,
    south = Infinity,
    east = -Infinity,
    north = -Infinity
  for (let i = 0; i < xyz.length; i += 3) {
    west = Math.min(west, xyz[i])
    east = Math.max(east, xyz[i])
    south = Math.min(south, xyz[i + 1])
    north = Math.max(north, xyz[i + 1])
  }
  // Add a rim of empty cells so a row edge never wraps around to another row.
  const width = (east - west) / size + 3,
    height = (north - south) / size + 3
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width * height > Math.max(65536, heights.length * 8)
  )
    return null
  const grid = new Uint32Array(width * height)
  const cell = (i: number) => (xyz[i * 3] - west) / size + 1 + width * ((xyz[i * 3 + 1] - south) / size + 1)
  for (let i = 0; i < heights.length; i++) {
    if (!Number.isInteger((xyz[i * 3] - west) / size) || !Number.isInteger((xyz[i * 3 + 1] - south) / size)) return null
    const k = cell(i)
    if (grid[k]) return null
    grid[k] = i + 1
  }
  const trim = new Float32Array(capacity * 4)
  const offsets = [-1, 1, -width, width]
  for (let i = 0; i < heights.length; i++) {
    const k = cell(i)
    const bottom = xyz[i * 3 + 2] - heights[i] * 0.5,
      top = bottom + heights[i]
    for (let axis = 0; axis < 4; axis++) {
      const j = grid[k + offsets[axis]] - 1
      if (j < 0) continue
      const low = xyz[j * 3 + 2] - heights[j] * 0.5,
        high = low + heights[j]
      if (low <= bottom && high > bottom) trim[i * 4 + axis] = Math.min(high, top) - bottom
      else if (high >= top && low < top) trim[i * 4 + axis] = Math.max(low, bottom) - top
    }
  }
  return trim
}
