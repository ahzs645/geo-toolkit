import { cloudBox, type PointCloud } from './cloud.js'

/** A grid of heights in the units of the cloud, row by row from the top left; NaN is no data. */
export type PointSurface = {
  values: Float32Array
  width: number
  height: number
  /** The outer corner of the first cell, and the side of a cell, in the cloud's coordinates. */
  left: number
  top: number
  cell: number
}
/**
 * The surface of the points that pass, to look at: their mean height in cells large enough to have some, at most `most`
 * to a side, with gaps of up to `gap` cells filled from their edges inwards.
 */
export function pointSurface(
  cloud: PointCloud,
  { passes, most = 1000, gap = 24 }: { passes?: (i: number) => boolean; most?: number; gap?: number } = {},
): PointSurface {
  const { x, y, z, count, scale, offset } = cloud
  const { min, max } = cloudBox(cloud)
  const [across, down] = [max[0] - min[0], max[1] - min[1]]
  let used = count
  if (passes) {
    used = 0
    for (let i = 0; i < count; i++) if (passes(i)) used++
  }
  const cell = Math.max(Math.max(across, down) / most, 1.5 * Math.sqrt((across * down) / Math.max(1, used))) || 1
  const [width, height] = [across, down].map((side) => Math.max(1, Math.ceil(side / cell)))
  const size = width * height
  const [sums, counts] = [new Float64Array(size), new Uint32Array(size)]
  for (let i = 0; i < count; i++) {
    if (passes && !passes(i)) continue
    const col = Math.min(width - 1, Math.floor((x[i] * scale[0] + offset[0] - min[0]) / cell))
    const row = Math.min(height - 1, Math.floor((max[1] - (y[i] * scale[1] + offset[1])) / cell))
    sums[row * width + col] += z[i]
    counts[row * width + col]++
  }
  const values = new Float32Array(size)
  for (let i = 0; i < size; i++) values[i] = counts[i] ? (sums[i] / counts[i]) * scale[2] + offset[2] : NaN
  const around = (i: number) => {
    const [col, row] = [i % width, Math.floor(i / width)]
    const out: number[] = []
    for (let r = Math.max(0, row - 1); r <= Math.min(height - 1, row + 1); r++)
      for (let c = Math.max(0, col - 1); c <= Math.min(width - 1, col + 1); c++)
        if (r !== row || c !== col) out.push(r * width + c)
    return out
  }
  // Each round fills the empty cells beside filled ones with the mean of those, and only looks at their neighbours next.
  let edge: number[] = []
  for (let i = 0; i < size; i++)
    if (Number.isNaN(values[i]) && around(i).some((n) => !Number.isNaN(values[n]))) edge.push(i)
  for (let round = 0; round < gap && edge.length; round++) {
    const found = edge.map((i) => {
      const near = around(i).flatMap((n) => (Number.isNaN(values[n]) ? [] : [values[n]]))
      return near.reduce((a, b) => a + b, 0) / near.length
    })
    edge.forEach((i, k) => (values[i] = found[k]))
    edge = [...new Set(edge.flatMap((i) => around(i).filter((n) => Number.isNaN(values[n]))))]
  }
  return { values, width, height, left: min[0], top: max[1], cell }
}
/**
 * The slope of each cell, or the way it faces clockwise from north (-1 where it is flat), in degrees, from the 3 by 3
 * cells round it as in ArcGIS. `unit` is the length of one unit of height in units of the coordinates.
 */
export function surfaceAngles(
  { values, width, height, cell }: Pick<PointSurface, 'values' | 'width' | 'height' | 'cell'>,
  what: 'slope' | 'aspect',
  unit: number | [x: number, y: number] = 1,
): Float32Array {
  const [ux, uy] = typeof unit === 'number' ? [unit, unit] : unit
  const out = new Float32Array(values.length).fill(NaN)
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const own = values[row * width + col]
      if (Number.isNaN(own)) continue
      const at = (dy: number, dx: number) => {
        const [r, c] = [row + dy, col + dx]
        const v = r < 0 || c < 0 || r >= height || c >= width ? own : values[r * width + c]
        return Number.isNaN(v) ? own : v
      }
      const [nw, ne, sw, se] = [at(-1, -1), at(-1, 1), at(1, -1), at(1, 1)]
      const x = ((ne + 2 * at(0, 1) + se - (nw + 2 * at(0, -1) + sw)) / (8 * cell)) * ux
      const y = ((sw + 2 * at(1, 0) + se - (nw + 2 * at(-1, 0) + ne)) / (8 * cell)) * uy
      const angle = (Math.atan2(-x, y) * 180) / Math.PI
      out[row * width + col] =
        what === 'slope' ? (Math.atan(Math.hypot(x, y)) * 180) / Math.PI : !x && !y ? -1 : (angle + 360) % 360
    }
  return out
}
