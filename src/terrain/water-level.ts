/**
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md
 *
 * The ground at or below a level: which cells of a window they are, how much of it they cover and
 * how deep the lowest lies. Either every such cell, or only those that join up with a chosen point.
 *
 * This is a picture of heights, not a flood model. It draws a flat level through bare ground: it
 * knows nothing of how water would get there, how much there is, how fast it moves, what soaks
 * away, or of culverts, bridges, dikes and buildings. It cannot say what would flood.
 *
 * No DOM, MapLibre or Node APIs.
 */
import { groundWindowCell, type GroundWindow } from './dem-grid.js'
import type { LandformPoint } from './landform.js'

export interface WaterLevelOptions {
  /** Keep only the cells that join up with this point, side to side, all at or below the level. */
  connectedTo?: LandformPoint
}

export interface WaterLevel {
  levelMeters: number
  /** 1 where the ground is at or below the level (and joined to the point, when one was given). */
  mask: Uint8Array
  cells: number
  /** Share of the cells that have a height, 0 to 1. */
  shareCovered: number
  areaSquareMeters: number
  /** The level above the lowest cell covered; 0 with none. */
  deepestMeters: number
  /** That cell, or null with none. */
  deepestCell: [col: number, row: number] | null
  /** The covered ground meets the window's edge or a gap in the heights, so more may lie beyond. */
  reachesEdge: boolean
  /** With `connectedTo`: whether the point is itself at or below the level. Nothing is covered when it is not. */
  pointCovered: boolean | null
}

/** Lowest and highest ground in a window, for the ends of a level slider; null when it has none. */
export function groundHeightRange(elevations: ArrayLike<number>): { minMeters: number; maxMeters: number } | null {
  let min = Infinity,
    max = -Infinity
  for (let i = 0; i < elevations.length; i++) {
    const z = elevations[i]
    if (!Number.isFinite(z)) continue
    if (z < min) min = z
    if (z > max) max = z
  }
  return max >= min ? { minMeters: min, maxMeters: max } : null
}

/** The cells of a window at or below a level. */
export function groundAtOrBelow(
  window: GroundWindow,
  levelMeters: number,
  options: WaterLevelOptions = {},
): WaterLevel {
  if (!Number.isFinite(levelMeters)) throw new Error('A level is a height in metres')
  const { width: w, height: h, elevations: z, cellSizeMeters } = window
  const total = w * h
  const mask = new Uint8Array(total)
  let withGround = 0
  for (let k = 0; k < total; k++) if (Number.isFinite(z[k])) withGround++

  let pointCovered: boolean | null = null
  if (options.connectedTo) {
    const at = options.connectedTo
    const [c, r] = ('cell' in at ? at.cell : groundWindowCell(window, ...at.lngLat)).map(Math.round)
    const start = c >= 0 && r >= 0 && c < w && r < h ? r * w + c : -1
    // A gap (NaN) is never at or below a level.
    pointCovered = start >= 0 && z[start] <= levelMeters
    if (pointCovered) flood(z, w, h, levelMeters, start, mask)
  } else for (let k = 0; k < total; k++) if (z[k] <= levelMeters) mask[k] = 1

  let cells = 0,
    lowest = -1,
    reachesEdge = false
  for (let r = 0, k = 0; r < h; r++)
    for (let c = 0; c < w; c++, k++) {
      if (!mask[k]) continue
      cells++
      if (lowest < 0 || z[k] < z[lowest]) lowest = k
      if (
        !reachesEdge &&
        (r === 0 ||
          c === 0 ||
          r === h - 1 ||
          c === w - 1 ||
          Number.isNaN(z[k - 1]) ||
          Number.isNaN(z[k + 1]) ||
          Number.isNaN(z[k - w]) ||
          Number.isNaN(z[k + w]))
      )
        reachesEdge = true
    }
  return {
    levelMeters,
    mask,
    cells,
    shareCovered: withGround ? cells / withGround : 0,
    areaSquareMeters: cells * cellSizeMeters ** 2,
    deepestMeters: lowest < 0 ? 0 : levelMeters - z[lowest],
    deepestCell: lowest < 0 ? null : [lowest % w, Math.floor(lowest / w)],
    reachesEdge,
    pointCovered,
  }
}

/**
 * Marks the cells joined to `start`. Sides only: two hollows that touch at a corner are parted by
 * the ridge between them. Each cell enters the stack once, so it never outgrows the window.
 */
function flood(z: Float32Array, w: number, h: number, level: number, start: number, mask: Uint8Array) {
  const stack = new Int32Array(w * h)
  let top = 0
  stack[top++] = start
  mask[start] = 1
  while (top) {
    const k = stack[--top]
    const c = k % w
    if (c > 0 && !mask[k - 1] && z[k - 1] <= level) mask[(stack[top++] = k - 1)] = 1
    if (c < w - 1 && !mask[k + 1] && z[k + 1] <= level) mask[(stack[top++] = k + 1)] = 1
    if (k >= w && !mask[k - w] && z[k - w] <= level) mask[(stack[top++] = k - w)] = 1
    if (k < w * (h - 1) && !mask[k + w] && z[k + w] <= level) mask[(stack[top++] = k + w)] = 1
  }
}
