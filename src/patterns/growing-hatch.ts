/**
 * Growing hatch: an organic hatch that keeps growing as a map zooms, instead of being redrawn at
 * each whole zoom. Strokes stand on a lattice that halves with every zoom level. Between level
 * n − 1 and level n each stroke parts at its middle into two, while a new stroke grows from nothing
 * between it and its neighbour, so at every scale the strokes have the size, spacing and weight of
 * the recipe, and no stroke is ever replaced: at the end of one level the field is exactly the
 * start of the next.
 *
 * A tile holds, for one level, every stroke as it is at the level's start (`from`) and at its end
 * (`to`). A renderer moves between the two with the zoom, which a vertex shader does without drawing
 * anything again (`MapGrowingInkLayer`). `growingHatchStrokes` does the same on the CPU.
 *
 * The field is a pure function of the recipe and the level: rows wave with a displacement that gains
 * one finer wave at each level, and strokes stand square to their rows (`contour`), lean by patch
 * (`patch`) or run from one hill's line to the next (`ridge`, `ridge-hatch.ts`). Coverage ∩ land decides only where ink falls, as for the other hatches. No DOM or
 * network access.
 */
import type { HatchEdge, HatchTileAreas, LngLatRings } from './hatch-tiles.js'
import { mercatorUnit } from './hatch-tiles.js'
import type { OrganicHatchRecipe } from './recipe.js'
import { ridgeField } from './ridge-hatch.js'

/** CSS pixels a side of a tile at its own level; at the level before it is half that on screen. */
export const GROWING_TILE_SIZE = 512
/** Tile units per stored integer: positions are kept in 1/32 CSS pixel. */
export const GROWING_INK_UNITS = 32
/** Bytes of one stroke in a tile's buffer (`growingHatchTile`). */
export const GROWING_STROKE_BYTES = 32
/**
 * How far each wave of the rows moves them, CSS pixels, by its age in levels: a wave comes in at a
 * level, doubles in length with the ground at each one after, and flattens out. Their sum stays
 * under `MASK_MARGIN`, so a stroke never stands far from its own cell.
 */
const WAVES = [12, 13, 9, 4, 2] as const
/** Land and coverage are sampled this far outside a tile, CSS pixels. */
const MASK_MARGIN = 48
/** The same for ridges, whose lines roll further. */
const RIDGE_MARGIN = 128

export interface GrowingTileId {
  /** The level: the zoom at which the tile's strokes have reached the recipe's spacing. */
  z: number
  x: number
  y: number
}

/** An even-odd edge set in Web Mercator's unit square, indexed by horizontal bands. */
export interface InkRegion {
  bounds: [number, number, number, number]
  /** x0, y0, x1, y1 of each edge, y0 < y1; `odd` region parity ignores direction. */
  edges: Float64Array
  top: number
  bandHeight: number
  /** `starts[b]`–`starts[b + 1]` index `members`, the edges that touch band b. */
  starts: Uint32Array
  members: Uint32Array
}

export interface PreparedInkAreas {
  land: InkRegion
  coverage: InkRegion[] | null
}

/** Rings as an indexed even-odd region. */
export function inkRegion(rings: LngLatRings): InkRegion {
  const bounds: InkRegion['bounds'] = [Infinity, Infinity, -Infinity, -Infinity]
  const flat: number[] = []
  for (const ring of rings) {
    if (ring.length < 3) continue
    let [px, py] = mercatorUnit(ring[ring.length - 1][0], ring[ring.length - 1][1])
    for (const [lng, lat] of ring) {
      const [x, y] = mercatorUnit(lng, lat)
      if (x < bounds[0]) bounds[0] = x
      if (y < bounds[1]) bounds[1] = y
      if (x > bounds[2]) bounds[2] = x
      if (y > bounds[3]) bounds[3] = y
      if (y > py) flat.push(px, py, x, y)
      else if (y < py) flat.push(x, y, px, py)
      px = x
      py = y
    }
  }
  const edges = Float64Array.from(flat)
  const count = edges.length / 4
  const bands = Math.max(1, Math.min(8192, Math.ceil(count / 6)))
  const top = count ? bounds[1] : 0
  const bandHeight = count ? Math.max((bounds[3] - bounds[1]) / bands, 1e-12) : 1
  const bandOf = (y: number) => Math.min(bands - 1, Math.max(0, Math.floor((y - top) / bandHeight)))
  const starts = new Uint32Array(bands + 1)
  for (let e = 0; e < count; e++)
    for (let b = bandOf(edges[e * 4 + 1]), end = bandOf(edges[e * 4 + 3]); b <= end; b++) starts[b + 1]++
  for (let b = 0; b < bands; b++) starts[b + 1] += starts[b]
  const next = starts.slice(0, bands)
  const members = new Uint32Array(starts[bands])
  for (let e = 0; e < count; e++)
    for (let b = bandOf(edges[e * 4 + 1]), end = bandOf(edges[e * 4 + 3]); b <= end; b++) members[next[b]++] = e
  return { bounds, edges, top, bandHeight, starts, members }
}

/** Projects and indexes the areas once; tiles are made from the result. */
export function prepareInkAreas(areas: HatchTileAreas): PreparedInkAreas {
  return { land: inkRegion(areas.land), coverage: areas.coverage?.map((polygon) => inkRegion(polygon)) ?? null }
}

/** Whether a unit-square point is inside a region. */
export function inkRegionContains(region: InkRegion, x: number, y: number): boolean {
  const { bounds, edges, starts, members } = region
  if (x < bounds[0] || x > bounds[2] || y < bounds[1] || y > bounds[3]) return false
  const band = Math.min(starts.length - 2, Math.max(0, Math.floor((y - region.top) / region.bandHeight)))
  let odd = false
  for (let k = starts[band]; k < starts[band + 1]; k++) {
    const e = members[k] * 4
    const y0 = edges[e + 1]
    const y1 = edges[e + 3]
    if (y < y0 || y >= y1) continue
    if (edges[e] + ((y - y0) / (y1 - y0)) * (edges[e + 2] - edges[e]) < x) odd = !odd
  }
  return odd
}

/** Where ink may fall over a tile and its margin, one byte a CSS pixel; null when nowhere. */
interface InkMask {
  margin: number
  side: number
  land: Uint8Array | null
  coverage: Uint8Array | null
}

/** Fills `mask` where the region covers it: 'none', 'all' (nothing written) or 'some'. */
function fillRegion(region: InkRegion, id: GrowingTileId, mask: Uint8Array, margin: number): 'none' | 'all' | 'some' {
  const side = GROWING_TILE_SIZE + 2 * margin
  const pixel = 1 / (GROWING_TILE_SIZE * 2 ** id.z)
  const ox = id.x / 2 ** id.z - margin * pixel
  const oy = id.y / 2 ** id.z - margin * pixel
  const { bounds, edges, starts, members } = region
  const right = ox + side * pixel
  if (right < bounds[0] || ox > bounds[2] || oy > bounds[3] || oy + side * pixel < bounds[1]) return 'none'
  const crossings: number[] = []
  let filled = 0
  for (let row = 0; row < side; row++) {
    const y = oy + (row + 0.5) * pixel
    if (y < bounds[1] || y >= bounds[3]) continue
    const band = Math.min(starts.length - 2, Math.max(0, Math.floor((y - region.top) / region.bandHeight)))
    crossings.length = 0
    for (let k = starts[band]; k < starts[band + 1]; k++) {
      const e = members[k] * 4
      const y0 = edges[e + 1]
      const y1 = edges[e + 3]
      if (y < y0 || y >= y1) continue
      const x = edges[e] + ((y - y0) / (y1 - y0)) * (edges[e + 2] - edges[e])
      if (x < right) crossings.push(x)
    }
    if (!crossings.length) continue
    crossings.sort((a, b) => a - b)
    if (crossings.length % 2) crossings.push(Infinity)
    for (let k = 0; k < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil((crossings[k] - ox) / pixel - 0.5))
      const to = Math.min(side - 1, Math.floor((crossings[k + 1] - ox) / pixel - 0.5))
      if (to < from) continue
      mask.fill(1, row * side + from, row * side + to + 1)
      filled += to - from + 1
    }
  }
  return filled === 0 ? 'none' : filled === side * side ? 'all' : 'some'
}

function inkMask(areas: PreparedInkAreas, id: GrowingTileId, margin: number): InkMask | null {
  const side = GROWING_TILE_SIZE + 2 * margin
  const land = new Uint8Array(side * side)
  const onLand = fillRegion(areas.land, id, land, margin)
  if (onLand === 'none') return null
  let coverage: Uint8Array | null = null
  if (areas.coverage) {
    const mask = new Uint8Array(side * side)
    let best: 'none' | 'all' | 'some' = 'none'
    // Each polygon is even-odd on its own; together they are a union, so each fills the same mask.
    for (const polygon of areas.coverage) {
      const result = fillRegion(polygon, id, mask, margin)
      if (result === 'all') {
        best = 'all'
        break
      }
      if (result === 'some') best = 'some'
    }
    if (best === 'none') return null
    if (best === 'some') coverage = mask
  }
  return { margin, side, land: onLand === 'all' ? null : land, coverage }
}

const maskAt = ({ margin, side }: InkMask, mask: Uint8Array | null, x: number, y: number): boolean => {
  if (!mask) return true
  const px = Math.floor(x) + margin
  const py = Math.floor(y) + margin
  return px >= 0 && py >= 0 && px < side && py < side && mask[py * side + px] === 1
}

/** Counter-based randomness, 0–1, the same for a lattice cell in whichever tile it is drawn. */
export function growingRandom(seed: number, level: number, column: number, row: number, channel: number): number {
  let h = Math.imul(seed + 0x5bd1e995, 0x9e3779b1) ^ Math.imul(column | 0, 0x85ebca77) ^ Math.imul(row | 0, 0xc2b2ae3d)
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(level * 31 + channel + 1, 0x27d4eb2f), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return ((h ^ (h >>> 16)) >>> 0) / 0x1_0000_0000
}

const smooth = (t: number) => t * t * (3 - 2 * t)

/** A shade over the ground: 0 leaves the stroke its lightest, 1 its heaviest, 0.5 as the recipe says. */
export type InkShade = (x: number, y: number) => number

export interface GrowingHatchOptions {
  /** As `MapHatchLayer`'s: `cut` trims strokes at the coverage's edge; `whole` keeps each by its middle. */
  edge?: HatchEdge
  /** The weight of each stroke by where it stands, in the unit square (relief, say). */
  shade?: InkShade
}

/** One stroke at one end of a level, in the tile's CSS pixels: start, control and end of a quadratic. */
type Stroke = [number, number, number, number, number, number]

/** How far a shade may move a stroke's width from the recipe's. */
const SHADE_WIDTH = { light: 0.5, heavy: 1.45 } as const
const shadeWidth = (shade: number) =>
  shade < 0.5 ? SHADE_WIDTH.light + (1 - SHADE_WIDTH.light) * 2 * shade : 1 + (SHADE_WIDTH.heavy - 1) * (2 * shade - 1)

/** The field at one level: rows, columns and the stroke that stands in each cell. */
function levelField(recipe: OrganicHatchRecipe, level: number) {
  const scale = recipe.scale || 1
  // The lattice divides a tile exactly, so tiles meet and each level halves the one before.
  const columns = Math.max(4, Math.round(GROWING_TILE_SIZE / (recipe.spacing * scale)))
  const rows = Math.max(4, Math.round(GROWING_TILE_SIZE / (recipe.bandHeight * scale)))
  const spacing = GROWING_TILE_SIZE / columns
  const band = GROWING_TILE_SIZE / rows
  const { seed, curvature } = recipe
  const patch = recipe.style === 'patch' ? recipe.patch : undefined
  const strength = (1.5 * curvature) / (4 + curvature)
  const sway = Math.min(curvature, 16) / 8

  /** Value noise and its x slope on a lattice `sx` × `sy` CSS pixels at octave `octave`. */
  const out = { value: 0, dx: 0 }
  const noise = (octave: number, x: number, y: number, sx: number, sy: number, channel: number) => {
    const shift = 2 ** (octave - level)
    const gx = (x * shift) / sx
    const gy = (y * shift) / sy
    const ix = Math.floor(gx)
    const iy = Math.floor(gy)
    const tx = gx - ix
    const wx = smooth(tx)
    const wy = smooth(gy - iy)
    const a = growingRandom(seed, octave, ix, iy, channel)
    const b = growingRandom(seed, octave, ix + 1, iy, channel)
    const c = growingRandom(seed, octave, ix, iy + 1, channel)
    const d = growingRandom(seed, octave, ix + 1, iy + 1, channel)
    const topRow = a + (b - a) * wx
    const bottomRow = c + (d - c) * wx
    out.value = 2 * (topRow + (bottomRow - topRow) * wy) - 1
    out.dx = (2 * ((b - a) * (1 - wy) + (d - c) * wy) * 6 * tx * (1 - tx) * shift) / sx
    return out
  }

  /** The lean and row offset of the patch at a point, and how near its seam the point is (0 at it). */
  const patchAt = (x: number, y: number) => {
    const { patchSize, lean, leanBias } = patch!
    const w = patchSize * scale
    const h = w * 0.5
    const ci = Math.floor(x / w)
    const cj = Math.floor(y / h)
    let best = Infinity
    let second = Infinity
    let bi = 0
    let bj = 0
    for (let j = cj - 1; j <= cj + 1; j++)
      for (let i = ci - 1; i <= ci + 1; i++) {
        const dx = (i + 0.15 + 0.7 * growingRandom(seed, level, i, j, 80)) * w - x
        const dy = ((j + 0.15 + 0.7 * growingRandom(seed, level, i, j, 81)) * h - y) * 2
        const distance = dx * dx + dy * dy
        if (distance < best) {
          second = best
          best = distance
          bi = i
          bj = j
        } else if (distance < second) second = distance
      }
    const u = 2 * growingRandom(seed, level, bi, bj, 82) - 1
    const degrees = Math.max(-lean, Math.min(lean, leanBias + Math.sign(u) * u * u * lean))
    return {
      slope: Math.tan((degrees * Math.PI) / 180),
      phase: 0.5 * (growingRandom(seed, level, bi, bj, 83) - 0.5),
      seam: Math.sqrt(second) - Math.sqrt(best),
    }
  }

  /** The stroke of a cell, in this level's CSS pixels from the world's corner. */
  const stroke = (column: number, row: number): Stroke => {
    const rand = (channel: number) => growingRandom(seed, level, column, row, channel)
    const stagger = growingRandom(seed, level, 0, row, 10) - 0.5
    // New columns stand half-way between the old, give or take, so rows never read as a grid.
    const x = (column + 0.5 * stagger + 0.24 * (rand(1) - 0.5)) * spacing
    const middle = (row + 0.5) * band
    let y = middle
    let slope = 0
    for (let age = 0; age < WAVES.length; age++) {
      const reach = Math.min(strength, 1.1) * WAVES[age] * Math.min(scale, 1)
      const { value, dx } = noise(level - age, x, middle, 95 * scale, 330 * scale, 20)
      y += reach * value
      slope += reach * dx
    }
    const fine = noise(level, x, middle, 26 * scale, 60 * scale, 21)
    y += strength * 2.6 * scale * fine.value
    slope += strength * 2.6 * scale * fine.dx
    y += (growingRandom(seed, level, Math.floor(x / (42 * scale)), row, 11) - 0.5) * 0.16 * band
    let lean =
      Math.max(-0.75, Math.min(0.75, -slope)) + noise(level, x, middle, 30 * scale, 28 * scale, 22).value * 0.09 * sway
    let trim = 0
    if (patch) {
      const own = patchAt(x, middle)
      // In drawing coordinates y runs down, so a stroke whose top leans right has a negative dx/dy.
      lean = lean * 0.35 - own.slope
      y += own.phase * band
      const reach = 5 * scale
      if (own.seam < reach) trim = 0.3 * (1 - own.seam / reach)
    }
    const gap = patch ? 0.075 : 0.095
    const start = (gap * (0.4 + 1.2 * rand(4)) - 0.5 + trim * rand(6)) * band
    const end = (0.5 - gap * (0.4 + 1.2 * rand(5)) - trim * rand(7)) * band
    const bend =
      noise(level, x, middle, 21 * scale, 35 * scale, 23).value * 1.1 * sway * scale + (rand(8) - 0.5) * 0.7 * scale
    const cx = (lean * (start + end)) / 2 + bend * 2
    return [x + lean * start, y + start, x + cx, y + (start + end) / 2, x + lean * end, y + end]
  }
  return { columns, rows, spacing, band, stroke, width: recipe.strokeWidth * scale }
}

/** The part of a quadratic between two of its parameters. */
function part(s: Stroke, t0: number, t1: number): Stroke {
  const at = (p0: number, p1: number, p2: number, u: number, v: number) =>
    (1 - u) * (1 - v) * p0 + ((1 - u) * v + u * (1 - v)) * p1 + u * v * p2
  return [
    at(s[0], s[2], s[4], t0, t0),
    at(s[1], s[3], s[5], t0, t0),
    at(s[0], s[2], s[4], t0, t1),
    at(s[1], s[3], s[5], t0, t1),
    at(s[0], s[2], s[4], t1, t1),
    at(s[1], s[3], s[5], t1, t1),
  ]
}

const TRIM_STEPS = 8
/** The longest run of a stroke on inked ground, as parameters, or null when none of it is. */
function inkedRun(s: Stroke, mask: InkMask, edge: HatchEdge): [number, number] | null {
  if (!mask.land && !mask.coverage) return [0, 1]
  if (
    edge === 'whole' &&
    !maskAt(mask, mask.coverage, 0.25 * s[0] + 0.5 * s[2] + 0.25 * s[4], 0.25 * s[1] + 0.5 * s[3] + 0.25 * s[5])
  )
    return null
  const coverage = edge === 'whole' ? null : mask.coverage
  let best = 0
  let from = 0
  let run = 0
  for (let i = 0; i <= TRIM_STEPS; i++) {
    const t = i / TRIM_STEPS
    const u = 1 - t
    const x = u * u * s[0] + 2 * u * t * s[2] + t * t * s[4]
    const y = u * u * s[1] + 2 * u * t * s[3] + t * t * s[5]
    if (maskAt(mask, mask.land, x, y) && maskAt(mask, coverage, x, y)) {
      run++
      if (run > best) {
        best = run
        from = i - run + 1
      }
    } else run = 0
  }
  // Fewer than three points in a row is a speck, not a stroke.
  return best >= 3 ? [from / TRIM_STEPS, (from + best - 1) / TRIM_STEPS] : null
}

/** A tile's strokes: `count` records of `GROWING_STROKE_BYTES` in one buffer, as the renderer reads them. */
export interface GrowingHatchTile {
  /**
   * Each record, little-endian: 12 Int16 (`from`, then `to`: start, control and end, x then y, in
   * 1/`GROWING_INK_UNITS` CSS pixels from the tile's corner), then 8 bytes: width at `from` and at
   * `to` (1/64 CSS pixel), how it comes (0: it was there; 255: new in this level, growing from its
   * middle; 100: new, whole from the start and thickening from nothing), its own share of the growth's
   * timing, its place in the tile (x and y, 1/256 of a side), and two spare.
   */
  data: ArrayBuffer
  count: number
}

/**
 * The strokes of one tile of one level, or null where nothing is inked. Tiles of a recipe meet
 * without a seam, and a tile at its end (`growth` 1) is its four children at their start.
 */
export function growingHatchTile(
  areas: PreparedInkAreas,
  recipe: OrganicHatchRecipe,
  id: GrowingTileId,
  { edge = 'cut', shade }: GrowingHatchOptions = {},
): GrowingHatchTile | null {
  if (recipe.style === 'ridge') return growingRidgeTile(areas, recipe, id, { edge, shade })
  const mask = inkMask(areas, id, MASK_MARGIN)
  if (!mask) return null
  const now = levelField(recipe, id.z)
  const before = levelField(recipe, id.z - 1)
  const { columns, rows } = now
  // Lattices with an odd count would not halve: the level before is this one with every other line.
  const parentColumns = before.columns
  const parentRows = before.rows
  const left = id.x * GROWING_TILE_SIZE
  const top = id.y * GROWING_TILE_SIZE
  const world = 1 / (GROWING_TILE_SIZE * 2 ** id.z)
  const data = new ArrayBuffer(columns * rows * GROWING_STROKE_BYTES)
  const shorts = new Int16Array(data)
  const bytes = new Uint8Array(data)
  const parents = new Map<number, { stroke: Stroke; run: [number, number] | null; width: number }>()
  const widthAt = (s: Stroke, width: number) =>
    shade ? width * shadeWidth(shade((s[2] + left) * world, (s[3] + top) * world)) : width
  let count = 0
  for (let r = 0; r < rows; r++) {
    const row = id.y * rows + r
    for (let c = 0; c < columns; c++) {
      const column = id.x * columns + c
      const to = now.stroke(column, row)
      for (let k = 0; k < 6; k += 2) {
        to[k] -= left
        to[k + 1] -= top
      }
      const toRun = inkedRun(to, mask, edge)
      const fresh = (column & 1) === 1
      let from: Stroke
      let fromRun: [number, number] | null = null
      let fromWidth = 0
      if (fresh) {
        from = to
      } else {
        const pc = Math.floor(column / 2)
        const pr = Math.floor(row / 2)
        const key = (pr - ((id.y * parentRows) >> 1)) * (parentColumns + 2) + (pc - ((id.x * parentColumns) >> 1))
        let parent = parents.get(key)
        if (!parent) {
          const s = before.stroke(pc, pr)
          for (let k = 0; k < 6; k += 2) {
            s[k] = s[k] * 2 - left
            s[k + 1] = s[k + 1] * 2 - top
          }
          parent = { stroke: s, run: inkedRun(s, mask, edge), width: widthAt(s, before.width) }
          parents.set(key, parent)
        }
        // The parent's upper half becomes the upper child, its lower half the lower one.
        const half = row & 1 ? [0.5, 1] : [0, 0.5]
        if (parent.run) {
          const t0 = Math.max(parent.run[0], half[0])
          const t1 = Math.min(parent.run[1], half[1])
          if (t1 - t0 > 0.02) {
            from = part(parent.stroke, t0, t1)
            fromRun = [t0, t1]
            fromWidth = parent.width
          } else from = to
        } else from = to
      }
      if (!toRun && !fromRun) continue
      let end: Stroke
      let toWidth = 0
      if (toRun) {
        end = part(to, toRun[0], toRun[1])
        toWidth = widthAt(to, now.width)
        if (!fromRun) from = end
      } else {
        // Its ground has run out at this scale: it draws in to its middle.
        const mx = (from[0] + 2 * from[2] + from[4]) / 4
        const my = (from[1] + 2 * from[3] + from[5]) / 4
        end = [mx, my, mx, my, mx, my]
      }
      const at = count * (GROWING_STROKE_BYTES / 2)
      for (let k = 0; k < 6; k++) {
        shorts[at + k] = Math.round(from[k] * GROWING_INK_UNITS)
        shorts[at + 6 + k] = Math.round(end[k] * GROWING_INK_UNITS)
      }
      const b = count * GROWING_STROKE_BYTES + 24
      bytes[b] = Math.min(255, Math.round(fromWidth * 64))
      bytes[b + 1] = Math.min(255, Math.round(toWidth * 64))
      bytes[b + 2] = fromRun ? 0 : GROWS
      bytes[b + 3] = Math.floor(growingRandom(recipe.seed, id.z, column, row, 30) * 256)
      bytes[b + 4] = Math.floor((c * 256) / columns)
      bytes[b + 5] = Math.floor((r * 256) / rows)
      count++
    }
  }
  return count ? { data: data.slice(0, count * GROWING_STROKE_BYTES), count } : null
}

/** What a stroke's record says of how it comes in (`GrowingHatchTile`). */
const GROWS = 255
const THICKENS = 100

/**
 * A tile of the ridge field. The white lines have to stay lines all the way through a level, so
 * every stroke, new ones included, reaches from line to line at every moment: a new stroke stands
 * from the start where the parent field would have put one between two columns, and thickens there.
 * Where a row is hidden by a nearer ridge at one end of the level, it opens from (or closes to) the
 * point where it vanishes, and its twin has the whole of the stroke they came from.
 */
function growingRidgeTile(
  areas: PreparedInkAreas,
  recipe: OrganicHatchRecipe,
  id: GrowingTileId,
  { edge = 'cut', shade }: GrowingHatchOptions,
): GrowingHatchTile | null {
  const mask = inkMask(areas, id, RIDGE_MARGIN)
  if (!mask) return null
  const scale = recipe.scale || 1
  const columns = Math.max(4, Math.round(GROWING_TILE_SIZE / (recipe.spacing * scale)))
  const rows = Math.max(4, Math.round(GROWING_TILE_SIZE / (recipe.bandHeight * scale)))
  const spacing = GROWING_TILE_SIZE / columns
  const rowHeight = GROWING_TILE_SIZE / rows
  const left = id.x * GROWING_TILE_SIZE
  const top = id.y * GROWING_TILE_SIZE
  const world = 1 / (GROWING_TILE_SIZE * 2 ** id.z)
  const { seed, curvature } = recipe
  const field = (level: number, x0: number, x1: number) =>
    ridgeField({ seed, rowHeight, spacing, curvature, scale, level }, { x0, x1 })
  const now = field(id.z, left, left + GROWING_TILE_SIZE)
  const before = field(id.z - 1, left / 2, (left + GROWING_TILE_SIZE) / 2)
  const thick = recipe.strokeWidth * scale
  const width = (s: Stroke) => (shade ? thick * shadeWidth(shade((s[2] + left) * world, (s[3] + top) * world)) : thick)
  const local = (s: Stroke | null, size: number) => s && (s.map((v, k) => v * size - (k % 2 ? top : left)) as Stroke)
  const point = ([x, y]: [number, number], size: number) => local([x, y, x, y, x, y], size)!

  const data = new ArrayBuffer(columns * rows * GROWING_STROKE_BYTES)
  const shorts = new Int16Array(data)
  const bytes = new Uint8Array(data)
  let count = 0
  const add = (c: number, r: number, from: Stroke, to: Stroke, w0: number, w1: number, comes: number) => {
    const at = count * (GROWING_STROKE_BYTES / 2)
    for (let k = 0; k < 6; k++) {
      shorts[at + k] = Math.round(from[k] * GROWING_INK_UNITS)
      shorts[at + 6 + k] = Math.round(to[k] * GROWING_INK_UNITS)
    }
    const b = count * GROWING_STROKE_BYTES + 24
    bytes[b] = Math.min(255, Math.round(w0 * 64))
    bytes[b + 1] = Math.min(255, Math.round(w1 * 64))
    bytes[b + 2] = comes
    bytes[b + 3] = Math.floor(growingRandom(seed, id.z, id.x * columns + c, id.y * rows + r, 30) * 256)
    bytes[b + 4] = Math.floor((c * 256) / columns)
    bytes[b + 5] = Math.floor((r * 256) / rows)
    count++
  }

  const strokes: (Stroke | null)[] = []
  for (let c = 0; c < columns; c++) {
    const column = id.x * columns + c
    const fresh = (column & 1) === 1
    // A row more at either end: a tile can begin or end between a row and its twin.
    for (let r = -1; r <= rows; r++) strokes[r + 1] = now.stroke(column, id.y * rows + r)
    let parentRow = NaN
    let parent: Stroke | null = null
    let parentRun: [number, number] | null = null
    for (let r = 0; r < rows; r++) {
      const row = id.y * rows + r
      const to = local(strokes[r + 1], 1)
      const twin = strokes[r + (row & 1 ? 0 : 2)] !== null
      // Hidden here: its twin has the parent, or, with both hidden, the upper one closes it.
      if (!to && (twin || fresh || row & 1)) continue
      if (row >> 1 !== parentRow) {
        parentRow = row >> 1
        parent = local(before.stroke(column / 2, parentRow), 2)
        parentRun = parent && inkedRun(parent, mask, edge)
      }
      const half = !to || !twin ? [0, 1] : row & 1 ? [0.5, 1] : [0, 0.5]
      const t0 = parentRun ? Math.max(parentRun[0], half[0]) : 1
      const t1 = parentRun ? Math.min(parentRun[1], half[1]) : 0
      const from = parent && t1 - t0 > 0.02 ? part(parent, t0, t1) : null
      if (!to) {
        if (from) add(c, r, from, point(now.place(column, row), 1), width(parent!), 0, 0)
        continue
      }
      const run = inkedRun(to, mask, edge)
      if (run) {
        const end = part(to, run[0], run[1])
        if (from) add(c, r, from, end, fresh ? 0 : width(parent!), width(to), fresh ? THICKENS : 0)
        // Its row was hidden before (it opens from there), or its ground was not inked (it grows).
        else if (!parent) add(c, r, point(before.place(column / 2, parentRow), 2), end, 0, width(to), 0)
        else add(c, r, end, end, 0, width(to), GROWS)
      } else if (from && !fresh) {
        const mx = (from[0] + 2 * from[2] + from[4]) / 4
        const my = (from[1] + 2 * from[3] + from[5]) / 4
        add(c, r, from, [mx, my, mx, my, mx, my], width(parent!), 0, 0)
      }
    }
  }
  return count ? { data: data.slice(0, count * GROWING_STROKE_BYTES), count } : null
}

/** One stroke as drawn at a moment of its level: a quadratic and its width, in the tile's CSS pixels at level's end. */
export interface GrownStroke {
  points: Stroke
  width: number
}

/** How far a new mark has grown when its level is `growth` of the way through; `timing` is its own, 0–1. */
export function markGrowth(growth: number, timing: number): number {
  const start = 0.08 + 0.3 * timing
  const t = Math.max(0, Math.min(1, (growth - start) / 0.62))
  return smooth(t)
}

/**
 * A small correction to every stroke's width through a level, so the hatch keeps one tone while
 * its strokes part and new ones come in (uncorrected it swings by 15% either way).
 */
export function inkBalance(growth: number): number {
  return 1 + 0.13 * Math.sin(2 * Math.PI * growth) + 0.05 * Math.sin(Math.PI * growth)
}

/**
 * A tile's strokes `growth` (0–1) of the way through its level, as the shader draws them: for tests
 * and still exports.
 */
export function growingHatchStrokes(tile: GrowingHatchTile, growth: number): GrownStroke[] {
  const shorts = new Int16Array(tile.data)
  const bytes = new Uint8Array(tile.data)
  const eased = smooth(Math.max(0, Math.min(1, growth)))
  const balance = inkBalance(growth)
  const out: GrownStroke[] = []
  for (let i = 0; i < tile.count; i++) {
    const at = i * (GROWING_STROKE_BYTES / 2)
    const b = i * GROWING_STROKE_BYTES + 24
    const fresh = bytes[b + 2] === GROWS
    const thickens = bytes[b + 2] === THICKENS
    const grown = fresh ? markGrowth(growth, bytes[b + 3] / 256) : 1
    if (grown <= 0) continue
    const p = [0, 1, 2, 3, 4, 5].map(
      (k) => (shorts[at + k] * (1 - eased) + shorts[at + 6 + k] * eased) / GROWING_INK_UNITS,
    )
    const mx = (p[0] + 2 * p[2] + p[4]) / 4
    const my = (p[1] + 2 * p[3] + p[5]) / 4
    const points = p.map((v, k) => (k % 2 ? my + (v - my) * grown : mx + (v - mx) * grown)) as Stroke
    const width =
      balance *
      (fresh
        ? (bytes[b + 1] / 64) * (0.35 + 0.65 * grown)
        : thickens
          ? (bytes[b + 1] / 64) * markGrowth(growth, bytes[b + 3] / 256)
          : ((1 - eased) * bytes[b] + eased * bytes[b + 1]) / 64)
    if (width > 0.01) out.push({ points, width })
  }
  return out
}
