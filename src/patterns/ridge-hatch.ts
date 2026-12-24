/**
 * Ridge hatching: the hand-drawn hatch of the Rainforest to Rockies map (brand guidelines, page 8),
 * drawn the way that drawing works. What makes it is not the strokes but the white lines between
 * their rows: long rolling lines that swell apart, pinch to a wedge and stop.
 *
 * They read as the ridges of low hills, one behind another, and that is how they are made. Every row
 * has a ridge of its own; all of them roll together over the same slow waves, and each wavers a
 * little by itself. A nearer ridge (lower on the sheet) hides what it rises over, so a row narrows,
 * comes to a point and its line stops, with no rule for wedges. A row's strokes run exactly from its
 * ridge to the next one in sight, which is what leaves the lines clean and white. Here and there a
 * line is left out for a way and the strokes run through.
 *
 * The field is a pure function of its options, so any window or map tile of it holds the strokes a
 * larger one holds there. It is made at a level: each wave comes in at one level and is twice as long
 * at the next, which is what lets `growing-hatch.ts` grow it with a map's zoom. No DOM or network.
 */
import {
  formatHatchNumber,
  organicHatchStrokePath,
  type HatchWindow,
  type OrganicHatchOptions,
  type OrganicHatchStroke,
} from './organic-hatch.js'

export const RIDGE_HATCH_GENERATOR = 'ridge-hatch-v1'

/** The five settings every hatch has; the rest of the drawing's manner is `RIDGE_SHAPE`. */
export type RidgeHatchOptions = OrganicHatchOptions

/**
 * The drawing's manner, fitted to page 8 at its 1536 px width with
 * `scripts/illustrated-map/fit-ridge-hatch.py`. Lengths are in pattern units.
 */
export interface RidgeShape {
  /** How far the shared waves carry the rows, by age in levels: new first, then twice as long at each. */
  waves: readonly number[]
  /** Half a new wave's length along the rows, and how far down the sheet it stays the same. */
  across: number
  down: number
  /** Each ridge's own wavering: how far, in row heights, and over what length. */
  own: number
  ownLength: number
  /** Little hills: how far a ridge humps up here and there, in row heights, hiding what is behind it. */
  hill: number
  /** The share of the lines left out, and for about how long at a time. */
  open: number
  openLength: number
  /** How far strokes turn with their ridge: 0 upright, 1 square to it. */
  square: number
  /** The lean all strokes share, tops to the right, and how far a neighbourhood strays from it, degrees. */
  leanBias: number
  leanSpread: number
  leanLength: number
  /** How much of that straying is a row's own (1) and not its neighbourhood's (0). */
  leanOwn: number
  /** White left between a ridge and the ends of the strokes that meet it, and how unevenly. */
  gap: number
  ragged: number
  /** How unevenly strokes stand along their row, as a share of the spacing. */
  uneven: number
  /** How much a stroke bows, as a share of its length. */
  bow: number
}

export const RIDGE_SHAPE: Readonly<RidgeShape> = Object.freeze({
  waves: [16, 15, 10, 6, 3],
  across: 46,
  down: 132,
  own: 0.29,
  ownLength: 26,
  hill: 0.41,
  open: 0.21,
  openLength: 29,
  square: 0.85,
  leanBias: 7.6,
  leanSpread: 20,
  leanLength: 30,
  leanOwn: 0.71,
  gap: 1.31,
  ragged: 0.71,
  uneven: 0.08,
  bow: 0.01,
})

export const DEFAULT_RIDGE_HATCH: Readonly<RidgeHatchOptions> = Object.freeze({
  seed: 8,
  spacing: 2.95,
  bandHeight: 13,
  strokeWidth: 1.32,
  curvature: 16,
})

export const RIDGE_HATCH_LIMITS = Object.freeze({
  seed: { min: 0, max: 999_999 },
  spacing: { min: 1.5, max: 12 },
  bandHeight: { min: 5, max: 40 },
  strokeWidth: { min: 0.3, max: 2.4 },
  curvature: { min: 0, max: 24 },
})

/** Counter-based randomness, 0–1, the same for a cell wherever it is asked for. */
function random(seed: number, a: number, b: number, channel: number): number {
  let h = Math.imul(seed + 0x5bd1e995, 0x9e3779b1) ^ Math.imul(a | 0, 0x85ebca77) ^ Math.imul(b | 0, 0xc2b2ae3d)
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(channel + 1, 0x27d4eb2f), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return ((h ^ (h >>> 16)) >>> 0) / 0x1_0000_0000
}
const smooth = (t: number) => t * t * t * (t * (6 * t - 15) + 10)

/** A ridge is sampled this often along its row, pattern units, on a grid every window shares. */
const STEP = 2
/** Past about this slope strokes stop turning with their ridge: square to a steep one they would crowd. */
const STEEP = 0.75
/** Rows nearer than this many below a ridge can hide it. */
const NEARER = 4

/** A stroke as a row draws it: start, control and end of a quadratic, x then y. */
export type RidgeStroke = [number, number, number, number, number, number]

/** Settings of one level's field; `rowHeight` and `spacing` as the lattice has them. */
export interface RidgeFieldOptions {
  seed: number
  rowHeight: number
  spacing: number
  curvature: number
  /** Output units a pattern unit. */
  scale: number
  level: number
  shape?: RidgeShape
}

/**
 * One level of the field over a stretch of ground: `stroke(column, row)` is the stroke of
 * a cell, or null where its row is hidden. The stretch only bounds what is worked out ahead; a cell
 * draws the same stroke in any stretch that holds it.
 */
export function ridgeField(
  { seed, rowHeight, spacing, curvature, scale, level, shape = RIDGE_SHAPE }: RidgeFieldOptions,
  stretch: { x0: number; x1: number },
) {
  const step = STEP * scale
  const roll = Math.min(curvature, 24) / 16
  /** A row lower than this holds no stroke: it has come to its point. */
  const least = (2 * shape.gap + 1.8) * scale
  // A stroke leans away from its column by up to its own height; a little more is cheap.
  const first = Math.floor(stretch.x0 / step) - Math.ceil((40 * scale) / step)
  const count = Math.ceil(stretch.x1 / step) + Math.ceil((40 * scale) / step) - first + 2

  const noise2 = (gx: number, gy: number, channel: number) => {
    const ix = Math.floor(gx)
    const iy = Math.floor(gy)
    const u = smooth(gx - ix)
    const v = smooth(gy - iy)
    const a = random(seed, ix, iy, channel)
    const b = random(seed, ix + 1, iy, channel)
    const c = random(seed, ix, iy + 1, channel)
    const d = random(seed, ix + 1, iy + 1, channel)
    return 2 * (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) - 1
  }

  const ridges = new Map<number, Float64Array>()
  /** A ridge's height on the sheet at each sample along it. */
  const ridge = (row: number): Float64Array => {
    let line = ridges.get(row)
    if (line) return line
    line = new Float64Array(count)
    const rest = row * rowHeight
    const shift = random(seed, row, level, 40) * 64
    for (let i = 0; i < count; i++) {
      const x = (first + i) * step
      let y = rest
      for (let age = 0; age < shape.waves.length; age++) {
        const ground = 2 ** age * scale
        y +=
          roll *
          scale *
          shape.waves[age] *
          noise2(x / (shape.across * ground), rest / (shape.down * ground), 100 + level - age)
      }
      const along = x / (shape.ownLength * scale) + shift
      y +=
        rowHeight *
        shape.own *
        Math.min(1, roll * 1.5) *
        (noise2(along, row + 0.5, 300 + level) * 1.3 + 0.5 * noise2(along * 2.3, row + 0.5, 340 + level))
      const hill = noise2(along * 0.7, row + 0.5, 460 + level)
      if (hill > 0.25) y -= rowHeight * shape.hill * Math.min(1, roll * 1.5) * smooth(Math.min(1, (hill - 0.25) / 0.45))
      line[i] = y
    }
    ridges.set(row, line)
    return line
  }
  const sample = (line: Float64Array, x: number) => {
    const at = Math.max(0, Math.min(count - 1.001, x / step - first))
    const i = Math.floor(at)
    return line[i] + (line[i + 1] - line[i]) * (at - i)
  }
  /** A line's slope, over a stretch as long as the strokes are tall: any shorter and they fan into points. */
  const slopeOf = (line: Float64Array, x: number, over: number) =>
    (sample(line, x + over) - sample(line, x - over)) / (2 * over)

  const floors = new Map<number, Float64Array>()
  /**
   * The foot of a row: the highest of the ridges in front of it. Where the row in front has come to
   * its point, this one takes its ground, down to that row's own foot, so no bare patch is left.
   */
  const floor = (row: number, deep = 0): Float64Array => {
    const kept = floors.get(row * 4 + deep)
    if (kept) return kept
    const line = new Float64Array(count).fill(Infinity)
    const by = new Uint8Array(count)
    for (let k = 1; k <= NEARER; k++) {
      const front = ridge(row + k)
      for (let i = 0; i < count; i++)
        if (front[i] < line[i]) {
          line[i] = front[i]
          by[i] = k
        }
    }
    if (deep < 3)
      for (let k = 1; k <= NEARER; k++) {
        if (!by.includes(k)) continue
        const next = floor(row + k, deep + 1)
        for (let i = 0; i < count; i++)
          if (by[i] === k && next[i] - line[i] < least) line[i] = Math.max(line[i], next[i])
      }
    floors.set(row * 4 + deep, line)
    return line
  }
  /** How near a row's line is to being left out, 0 (nowhere near) to 1: slowly, along the row. */
  const openness = (row: number, x: number) => {
    if (!shape.open || (row & 1) !== (random(seed, row >> 1, level, 41) < 0.5 ? 0 : 1)) return 0
    // The choice is made a pair of rows at a time: the next pair's must not be this row's neighbour.
    if (!(row & 1) && random(seed, (row >> 1) - 1, level, 41) >= 0.5) return 0
    const along = x / (shape.openLength * scale) + random(seed, row, level, 42) * 64
    return Math.max(0, Math.min(1, 1 + (noise2(along, row + 0.5, 380 + level) - 1 + 2.4 * shape.open) / 0.35))
  }
  /** How a stroke of a row stands: the run of its foot to the left of its head, a unit of height. */
  const leanAt = (x: number, row: number, head: Float64Array, foot: Float64Array, middle: number, height: number) => {
    const over = Math.max(2 * step, 0.8 * height)
    const slope = 0.6 * slopeOf(head, x, over) + 0.4 * slopeOf(foot, x, over)
    const along = x / (shape.leanLength * scale)
    const shared = noise2(along, middle / (shape.leanLength * 0.6 * scale), 420 + level)
    const stray = shared + shape.leanOwn * (1.4 * noise2(along + 0.37 * row, row + 0.5, 430 + level) - shared)
    // Tall strokes turn less from one to the next, or they would meet at their ends.
    const turn = Math.min(1, (shape.leanLength * scale) / (1.6 * height))
    const degrees = shape.leanBias + shape.leanSpread * turn * stray * Math.abs(stray)
    // Strokes straighten towards a break in a line, so those that run through meet their neighbours.
    const upright = Math.max(openness(row, x), openness(row + 1, x))
    return (
      (1 - 0.85 * upright) * (-Math.tan((degrees * Math.PI) / 180) - shape.square * STEEP * Math.tanh(slope / STEEP))
    )
  }

  /**
   * Whether the line at the top of a row is left out at a place. Never two rows running, so a stroke
   * runs through one line at most, and only where both rows are in sight, not tall already, and stand
   * upright: beside a leaning stroke the next row would leave a bare corner.
   */
  const open = (row: number, x: number) => {
    if (openness(row, x) < 1) return false
    const line = sample(ridge(row), x)
    const above = line - sample(ridge(row - 1), x)
    const below = sample(floor(row), x) - line
    return (
      above > 1.2 * least &&
      below > 1.2 * least &&
      above + below < 2.6 * rowHeight &&
      Math.abs(sample(floor(row - 1), x) - line) < 0.5 * scale &&
      Math.abs(leanAt(x, row - 1, ridge(row - 1), floor(row), line, above + below)) < 0.13
    )
  }

  /**
   * The height at which a stroke leaning through `middle` at `x` meets a line. Each step follows the
   * line's own slope: going straight back to the line overshoots where a steep line and a stroke
   * stand square, and strokes would run into the next row.
   */
  const meet = (line: Float64Array, x: number, middle: number, lean: number, from: number) => {
    let y = from
    for (let i = 0; i < 3; i++) {
      const at = x + lean * (y - middle)
      const slope = (sample(line, at + step) - sample(line, at - step)) / (2 * step)
      y += (sample(line, at) - y) / Math.max(0.6, 1 - slope * lean)
    }
    return y
  }

  /** The stroke standing in a row at a place, from the row's ridge to `foot`. */
  const between = (
    x: number,
    row: number,
    head: Float64Array,
    foot: Float64Array,
    rand: (channel: number) => number,
  ): RidgeStroke | null => {
    const top = sample(head, x)
    const bottom = sample(foot, x)
    const height = bottom - top
    if (!(height > least)) return null
    const middle = (top + bottom) / 2
    const lean = leanAt(x, row, head, foot, middle, height)
    // Where the leaning stroke meets each line, not where the lines are straight above and below it.
    let start = meet(head, x, middle, lean, top)
    let end = meet(foot, x, middle, lean, bottom)
    // The gaps are measured along the stroke, so a row down a steep slope keeps its strokes.
    const upright = scale / Math.sqrt(1 + lean * lean)
    start += upright * (shape.gap + shape.ragged * (rand(4) - 0.3))
    end -= upright * (shape.gap + shape.ragged * (rand(5) - 0.3))
    if (end - start < 0.6 * upright) return null
    const bow = (rand(6) - 0.5) * 2 * shape.bow * (end - start)
    return [
      x + lean * (start - middle),
      start,
      x + lean * ((start + end) / 2 - middle) + 2 * bow,
      (start + end) / 2,
      x + lean * (end - middle),
      end,
    ]
  }

  /** The stroke whose head is in a cell, however many rows it runs through; `through` when it is two. */
  const whole = (column: number, row: number): { points: RidgeStroke; through: boolean } | null => {
    const place = column * spacing
    if (open(row, place)) return null
    const through = open(row + 1, place)
    const rand = (channel: number) => random(seed, Math.floor(column), row, channel + 10 * (level & 63))
    const x = place + (shape.uneven * (rand(1) - 0.5) + 0.4 * (random(seed, row, level, 2) - 0.5)) * spacing
    const points = between(x, row, ridge(row), floor(through ? row + 1 : row), rand)
    return points && { points, through }
  }
  /** The stroke of a cell: where one runs through two rows, each has its half. */
  const stroke = (column: number, row: number): RidgeStroke | null => {
    const lower = open(row, column * spacing)
    const found = whole(column, lower ? row - 1 : row)
    if (!found?.through) return lower ? null : (found?.points ?? null)
    const [ax, ay, bx, by, cx, cy] = found.points
    const mx = (ax + 2 * bx + cx) / 4
    const my = (ay + 2 * by + cy) / 4
    return lower ? [mx, my, (bx + cx) / 2, (by + cy) / 2, cx, cy] : [ax, ay, (ax + bx) / 2, (ay + by) / 2, mx, my]
  }
  /** Where a cell's row lies at its column: where it would open, if it is hidden. */
  const place = (column: number, row: number): [number, number] => {
    const x = column * spacing
    return [x, Math.max(sample(ridge(row), x), sample(floor(row), x))]
  }
  return { whole, stroke, place }
}

/** How far the waves and a ridge's own wavering can carry a row from its place, in output units. */
export const ridgeReach = (options: RidgeHatchOptions, scale = 1, shape: RidgeShape = RIDGE_SHAPE) =>
  scale *
  ((Math.min(options.curvature, 24) / 16) * shape.waves.reduce((sum, wave) => sum + wave, 0) +
    (1.8 * shape.own + shape.hill) * options.bandHeight)

const bounded = (value: number | undefined, fallback: number, { min, max }: { min: number; max: number }) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback

/** Options with every value present and inside `RIDGE_HATCH_LIMITS`. */
export function readRidgeHatchOptions(input: Partial<RidgeHatchOptions> = {}): RidgeHatchOptions {
  const out = {} as RidgeHatchOptions
  for (const key of Object.keys(RIDGE_HATCH_LIMITS) as (keyof typeof RIDGE_HATCH_LIMITS)[])
    out[key] = bounded(input[key], DEFAULT_RIDGE_HATCH[key], RIDGE_HATCH_LIMITS[key])
  out.seed = Math.trunc(out.seed)
  return out
}

/** Most strokes one `ridgeHatchStrokes` call makes before it refuses the window. */
export const DEFAULT_MAX_RIDGE_STROKES = 250_000

/** About how many strokes a window holds. */
export function estimateRidgeHatchStrokes(window: HatchWindow, input: Partial<RidgeHatchOptions> = {}): number {
  const options = readRidgeHatchOptions(input)
  if (!(window.width > 0) || !(window.height > 0)) return 0
  return Math.ceil(((window.width + 2) * (window.height + 2)) / (options.bandHeight * options.spacing))
}

/** The field's strokes that meet a window, in pattern units. */
export function ridgeHatchStrokes(
  window: HatchWindow,
  input: Partial<RidgeHatchOptions> = {},
  { maxStrokes = DEFAULT_MAX_RIDGE_STROKES, shape = RIDGE_SHAPE }: { maxStrokes?: number; shape?: RidgeShape } = {},
): { strokes: OrganicHatchStroke[] } {
  const options = readRidgeHatchOptions(input)
  const estimate = estimateRidgeHatchStrokes(window, options)
  if (!estimate) return { strokes: [] }
  if (estimate > maxStrokes)
    throw new Error(`This hatch would need about ${estimate} strokes; the limit is ${maxStrokes}.`)
  const { spacing, bandHeight, strokeWidth, seed, curvature } = options
  const reach = ridgeReach(options, 1, shape) + 4 * bandHeight
  const row0 = Math.floor((window.y - reach) / bandHeight)
  const row1 = Math.ceil((window.y + window.height + reach) / bandHeight)
  const column0 = Math.floor((window.x - 2 * bandHeight) / spacing)
  const column1 = Math.ceil((window.x + window.width + 2 * bandHeight) / spacing)
  const field = ridgeField(
    { seed, rowHeight: bandHeight, spacing, curvature, scale: 1, level: 0, shape },
    { x0: column0 * spacing, x1: column1 * spacing },
  )
  const strokes: OrganicHatchStroke[] = []
  const pad = strokeWidth
  for (let row = row0; row <= row1; row++)
    for (let column = column0; column <= column1; column++) {
      const s = field.whole(column, row)?.points
      if (!s) continue
      if (
        Math.max(s[0], s[2], s[4]) < window.x - pad ||
        Math.min(s[0], s[2], s[4]) > window.x + window.width + pad ||
        s[5] < window.y - pad ||
        s[1] > window.y + window.height + pad
      )
        continue
      strokes.push({
        start: { x: s[0], y: s[1] },
        c1: { x: s[0] + (2 / 3) * (s[2] - s[0]), y: s[1] + (2 / 3) * (s[3] - s[1]) },
        c2: { x: s[4] + (2 / 3) * (s[2] - s[4]), y: s[5] + (2 / 3) * (s[3] - s[5]) },
        end: { x: s[4], y: s[5] },
        width: Math.min(strokeWidth, spacing * 0.7) * (0.85 + 0.3 * random(seed, column, row, 9)),
      })
    }
  return { strokes }
}

/** The ridge field over a `width` × `height` artboard as a colour-inheriting SVG group of cubic strokes. */
export function ridgeHatchSvgGroup(
  width: number,
  height: number,
  input: Partial<RidgeHatchOptions> = {},
  { keep, ...limits }: { maxStrokes?: number; keep?: (stroke: OrganicHatchStroke) => boolean } = {},
): string {
  const options = readRidgeHatchOptions(input)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    return `<g data-generator="${RIDGE_HATCH_GENERATOR}" data-stroke-count="0"/>`
  const all = ridgeHatchStrokes({ x: 0, y: 0, width, height }, options, limits).strokes
  const strokes = keep ? all.filter(keep) : all
  const n = formatHatchNumber
  const paths = strokes.map(
    (stroke) => `<path d="${organicHatchStrokePath(stroke)}" stroke-width="${n(stroke.width)}"/>`,
  )
  return (
    `<g data-generator="${RIDGE_HATCH_GENERATOR}" data-seed="${options.seed}" data-stroke-count="${paths.length}" ` +
    `data-spacing="${n(options.spacing)}" fill="none" stroke="currentColor" stroke-linecap="round">\n${paths.join('\n')}\n</g>`
  )
}
