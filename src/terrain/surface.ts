/**
 * The ground of a 3D map from several height grids, with a world terrain below them: where grids overlap the first one
 * with a height there wins. Heights come out in metres.
 */
export interface SurfaceGrid {
  /** Row by row from the top left; NaN is no data. */
  values: ArrayLike<number>
  width: number
  height: number
  /** The outer corner of the first cell, in the grid's own coordinates. */
  left: number
  top: number
  cellX: number
  cellY: number
  /** From longitude and latitude to the grid's own coordinates. Left out, they are the same. */
  forward?: (at: [number, number]) => [number, number]
  /** West, south, east, north. */
  bounds: readonly [number, number, number, number]
  /** Metres in one unit of the values: 0.3048 for feet. Default 1. */
  metres?: number
}

/**
 * The height at a place of the grid's own coordinates, in metres, mixed from the four cells around it. NaN outside the
 * grid and in a cell without data; next to such a cell the others count alone.
 */
export function surfaceGridHeight(grid: SurfaceGrid, x: number, y: number): number {
  const across = (x - grid.left) / grid.cellX
  const down = (grid.top - y) / grid.cellY
  if (!(across >= 0 && down >= 0 && across <= grid.width && down <= grid.height)) return NaN
  const { width, height, values } = grid
  const own = values[Math.min(height - 1, Math.floor(down)) * width + Math.min(width - 1, Math.floor(across))]
  if (!Number.isFinite(own)) return NaN
  const u = Math.max(0, Math.min(width - 1, across - 0.5))
  const v = Math.max(0, Math.min(height - 1, down - 0.5))
  const c = Math.min(width - 1, Math.floor(u))
  const r = Math.min(height - 1, Math.floor(v))
  let sum = 0
  let weight = 0
  for (let j = 0; j < 2; j++)
    for (let i = 0; i < 2; i++) {
      const share = (i ? u - c : 1 - (u - c)) * (j ? v - r : 1 - (v - r))
      if (!share) continue
      const value = values[Math.min(height - 1, r + j) * width + Math.min(width - 1, c + i)]
      if (!Number.isFinite(value)) continue
      sum += value * share
      weight += share
    }
  return weight ? (sum / weight) * (grid.metres ?? 1) : NaN
}

/** The height of the first grid that has one at a place, in metres, or null. */
export function surfaceHeight(grids: readonly SurfaceGrid[], lng: number, lat: number): number | null {
  for (const grid of grids) {
    const [west, south, east, north] = grid.bounds
    if (lng < west || lng > east || lat < south || lat > north) continue
    const [x, y] = grid.forward ? grid.forward([lng, lat]) : [lng, lat]
    const height = surfaceGridHeight(grid, x, y)
    if (!Number.isNaN(height)) return height
  }
  return null
}

type Tile = { z: number; x: number; y: number }
const latitudeOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

/** Whether a grid reaches into a web map tile. */
export function surfaceTouches(grid: Pick<SurfaceGrid, 'bounds'>, { z, x, y }: Tile): boolean {
  const n = 2 ** z
  const [west, south, east, north] = grid.bounds
  return (
    (x / n) * 360 - 180 < east &&
    ((x + 1) / n) * 360 - 180 > west &&
    latitudeOf((y + 1) / n) < north &&
    latitudeOf(y / n) > south
  )
}

/** The zoom of 256-pixel tiles that shows every cell of the finest grid, up to `most`. */
export function surfaceZoom(grids: readonly SurfaceGrid[], least = 0, most = 17): number {
  const finest = Math.min(...grids.map(({ bounds: [west, , east], width }) => (east - west) / width))
  return Number.isFinite(finest) && finest > 0
    ? Math.max(least, Math.min(most, Math.ceil(Math.log2(360 / (finest * 256)))))
    : least
}

/** Where a pixel's own coordinates are worked out exactly; between them they are straight lines. */
const KNOTS = 16

/**
 * Writes the heights of the grids into a tile of `size` by `size` pixels that holds the ground below them. The first
 * grid wins, so the last is written first.
 */
export function drawSurfaceTile(heights: Float32Array, size: number, tile: Tile, grids: readonly SurfaceGrid[]): void {
  const n = 2 ** tile.z
  for (const grid of [...grids].reverse()) {
    if (!surfaceTouches(grid, tile)) continue
    const knots = new Float64Array((KNOTS + 1) ** 2 * 2)
    for (let j = 0; j <= KNOTS; j++)
      for (let i = 0; i <= KNOTS; i++) {
        const lng = ((tile.x + i / KNOTS) / n) * 360 - 180
        const lat = latitudeOf((tile.y + j / KNOTS) / n)
        const [x, y] = grid.forward ? grid.forward([lng, lat]) : [lng, lat]
        knots.set([x, y], (j * (KNOTS + 1) + i) * 2)
      }
    for (let row = 0; row < size; row++) {
      const v = ((row + 0.5) / size) * KNOTS
      const j = Math.min(KNOTS - 1, Math.floor(v))
      for (let col = 0; col < size; col++) {
        const u = ((col + 0.5) / size) * KNOTS
        const i = Math.min(KNOTS - 1, Math.floor(u))
        const at = (j * (KNOTS + 1) + i) * 2
        const under = at + (KNOTS + 1) * 2
        const s = u - i
        const t = v - j
        const mixed = (k: number) =>
          (knots[at + k] * (1 - s) + knots[at + 2 + k] * s) * (1 - t) +
          (knots[under + k] * (1 - s) + knots[under + 2 + k] * s) * t
        const height = surfaceGridHeight(grid, mixed(0), mixed(1))
        if (!Number.isNaN(height)) heights[row * size + col] = height
      }
    }
  }
}

/** The part of a tile that a tile further in covers, mixed between its pixels. */
export function enlargeSurfaceTile(from: Float32Array, fromTile: Tile, tile: Tile, size: number): Float32Array {
  const scale = 2 ** (tile.z - fromTile.z)
  const heights = new Float32Array(size * size)
  const place = (at: number, pixel: number) =>
    Math.max(0, Math.min(size - 1, ((at + (pixel + 0.5) / size) / scale) * size - 0.5))
  const left = tile.x - fromTile.x * scale
  const top = tile.y - fromTile.y * scale
  for (let row = 0; row < size; row++) {
    const v = place(top, row)
    const r = Math.min(size - 2, Math.floor(v))
    for (let col = 0; col < size; col++) {
      const u = place(left, col)
      const c = Math.min(size - 2, Math.floor(u))
      const i = r * size + c
      const [s, t] = [u - c, v - r]
      heights[row * size + col] =
        (from[i] * (1 - s) + from[i + 1] * s) * (1 - t) + (from[i + size] * (1 - s) + from[i + size + 1] * s) * t
    }
  }
  return heights
}

/** The heights as the pixels of a Terrarium tile. No data is 0. */
export function surfaceTileRgba(heights: Float32Array): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(heights.length * 4)
  for (let i = 0; i < heights.length; i++) {
    const packed = Math.max(0, Math.round(((Number.isFinite(heights[i]) ? heights[i] : 0) + 32768) * 256))
    rgba[i * 4] = packed >> 16
    rgba[i * 4 + 1] = (packed >> 8) & 255
    rgba[i * 4 + 2] = packed & 255
    rgba[i * 4 + 3] = 255
  }
  return rgba
}
