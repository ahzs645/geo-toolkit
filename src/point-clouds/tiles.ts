/** Squares over a cloud, each with its points in a random order: any first part of a square's points is an even thinning. */
import type { PointCloud } from './cloud.js'

export type PointTiles = {
  columns: number
  rows: number
  /** The side of a square and the lower left corner, in the whole numbers of x and y. */
  side: number
  x: number
  y: number
  /** Places of points, square after square, rows from the south. */
  order: Uint32Array
  /** Where the points of a square start in `order`; one more at the end. */
  starts: Uint32Array
}
/** More where a cloud is large: each square is drawn on its own. */
const perTile = (count: number) => Math.max(8192, count / 2048)
/** The squares are of the coordinates' whole numbers, so x and y need the same scale; where they differ, a square is a rectangle. */
export function makePointTiles({ count, x, y }: Pick<PointCloud, 'count' | 'x' | 'y'>): PointTiles {
  let [left, right, low, high] = [2147483647, -2147483648, 2147483647, -2147483648]
  for (let i = 0; i < count; i++) {
    if (x[i] < left) left = x[i]
    if (x[i] > right) right = x[i]
    if (y[i] < low) low = y[i]
    if (y[i] > high) high = y[i]
  }
  if (!count) left = right = low = high = 0
  const [wide, tall] = [right - left + 1, high - low + 1]
  const side = Math.ceil(
    Math.max(Math.sqrt((wide * tall) / Math.max(1, count / perTile(count))), wide / 256, tall / 256, 1),
  )
  const [columns, rows] = [Math.ceil(wide / side), Math.ceil(tall / side)]
  const starts = new Uint32Array(columns * rows + 1)
  const tile = (i: number) => Math.floor((y[i] - low) / side) * columns + Math.floor((x[i] - left) / side)
  for (let i = 0; i < count; i++) starts[tile(i) + 1]++
  for (let t = 0; t < columns * rows; t++) starts[t + 1] += starts[t]
  const next = starts.slice()
  const order = new Uint32Array(count)
  for (let i = 0; i < count; i++) order[next[tile(i)]++] = i
  // The same order every time: a small generator of its own (mulberry32).
  let seed = 1
  const random = (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % below
  }
  for (let t = 0; t < columns * rows; t++)
    for (let i = starts[t + 1] - 1, from = starts[t]; i > from; i--) {
      const other = from + random(i - from + 1)
      const kept = order[i]
      order[i] = order[other]
      order[other] = kept
    }
  return { columns, rows, side, x: left, y: low, order, starts }
}
const known = new WeakMap<PointCloud['x'], PointTiles>()
/** The squares of a cloud, made once. A cloud from `createPointCloudReader` has them already. */
export function pointTiles(cloud: PointCloud): PointTiles {
  let tiles = known.get(cloud.x)
  if (!tiles) known.set(cloud.x, (tiles = makePointTiles(cloud)))
  return tiles
}
export const keepPointTiles = (cloud: PointCloud, tiles: PointTiles) => void known.set(cloud.x, tiles)

/** How a cloud is coloured. Tables hold red, green and blue from 0 to 255 in threes. */
export type PointPaint =
  /** 256 colours from `low` to `high`: heights in the cloud's coordinates. */
  | { by: 'z' | 'intensity'; low: number; high: number; table: Uint8Array }
  /** By class code. */
  | { by: 'class'; table: Uint8Array }
  /** By return number, 0 to 15, or that of the last where a pulse had one return only with `single`. */
  | { by: 'return'; table: Uint8Array }
  | { by: 'rgb' }
/** Writes the colour of point `i` at `to`. */
export function pointPainter(cloud: PointCloud, paint: PointPaint): (i: number, out: Uint8Array, to: number) => void {
  const { z, intensity, classes, returns, rgb, scale, offset } = cloud
  const from = (table: Uint8Array, line: number, out: Uint8Array, to: number) => {
    out[to] = table[line * 3]
    out[to + 1] = table[line * 3 + 1]
    out[to + 2] = table[line * 3 + 2]
  }
  if (paint.by === 'z' || paint.by === 'intensity') {
    const { table, low, high } = paint
    const [values, factor, add] = paint.by === 'z' ? [z, scale[2], offset[2] - low] : [intensity, 1, -low]
    const step = high > low ? 255.999 / (high - low) : 0
    return (i, out, to) => from(table, Math.max(0, Math.min(255, Math.floor((values[i] * factor + add) * step))), out, to) // prettier-ignore
  }
  if (paint.by === 'class') return (i, out, to) => from(paint.table, classes[i], out, to)
  if (paint.by === 'return') return (i, out, to) => from(paint.table, returns[i] & 15, out, to)
  return (i, out, to) => (rgb ? from(rgb, i, out, to) : out.fill(128, to, to + 3))
}
/** The point nearest to a place, within `reach` of it, both in coordinates; the highest where several are as near. */
export function nearestPoint(
  cloud: PointCloud,
  at: [number, number],
  reach: number,
  passes: (i: number) => boolean = () => true,
): number | null {
  // prettier-ignore
  const tiles = pointTiles(cloud)
  const { scale, offset, x, y, z } = cloud
  const [px, py] = [(at[0] - offset[0]) / scale[0], (at[1] - offset[1]) / scale[1]]
  const [rx, ry] = [reach / scale[0], reach / scale[1]]
  const column = (v: number) => Math.max(0, Math.min(tiles.columns - 1, Math.floor((v - tiles.x) / tiles.side)))
  const row = (v: number) => Math.max(0, Math.min(tiles.rows - 1, Math.floor((v - tiles.y) / tiles.side)))
  let best: number | null = null
  let near = 1
  for (let r = row(py - ry); r <= row(py + ry); r++)
    for (let c = column(px - rx); c <= column(px + rx); c++) {
      const t = r * tiles.columns + c
      for (let n = tiles.starts[t]; n < tiles.starts[t + 1]; n++) {
        const i = tiles.order[n]
        const away = ((x[i] - px) / rx) ** 2 + ((y[i] - py) / ry) ** 2
        if (away > near || (away === near && best !== null && z[i] <= z[best]) || !passes(i)) continue
        near = away
        best = i
      }
    }
  return best
}
