/**
 * Organic hatch strokes as RGBA pixels for an interactive map, where a pattern must be an image.
 * The recipe and its curves stay the source of truth: a screen tile is a preview of them, and a
 * print or vector export draws the curves themselves. Pure arithmetic with 4 × 4 supersampling,
 * so it runs in tests and workers alike. Crossing strokes are merged per sample, so the hatch
 * darkens nowhere twice, as an SVG group with one opacity. No DOM or network access.
 */
import { organicHatchTileStrokes, type HatchWindow, type OrganicHatchStroke } from './organic-hatch.js'
import { patchHatchTileStrokes } from './patch-hatch.js'
import { recipeFieldStrokes, recipeHatchOptions, recipePatchOptions, type OrganicHatchRecipe } from './recipe.js'

export interface HatchRgbaImage {
  width: number
  height: number
  /** Straight (not premultiplied) RGBA, row-major from the top-left. */
  data: Uint8ClampedArray
}

/** Largest side of a hatch tile or chunk, device pixels. */
export const MAX_HATCH_IMAGE_PX = 2048
const SAMPLES = 4
const SEGMENTS = 8
/** How far a pixel's farthest sample lies from its centre: (1.5 / 4) × √2. */
const SAMPLE_REACH = ((SAMPLES - 1) / 2 / SAMPLES) * Math.SQRT2
/** A margin far past rounding, so only pixels plainly clear or covered are settled by the centre. */
const SETTLED = 1e-6

function rgb(color: string): [number, number, number] {
  const hex = color.replace('#', '')
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex.slice(0, 6)
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16) || 0) as [number, number, number]
}

function flatten(stroke: OrganicHatchStroke, scale: number, dx: number, dy: number): number[] {
  const points: number[] = []
  const { start: a, c1: b, c2: c, end: d } = stroke
  for (let i = 0; i <= SEGMENTS; i++) {
    const t = i / SEGMENTS
    const u = 1 - t
    const w0 = u * u * u,
      w1 = 3 * u * u * t,
      w2 = 3 * u * t * t,
      w3 = t * t * t
    points.push(
      (w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x) * scale + dx,
      (w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y) * scale + dy,
    )
  }
  return points
}

/**
 * Marks the samples each stroke covers in a per-pixel 16-bit sample mask (4 × 4 samples a pixel,
 * bit `row * 4 + column`). `scale` is pixels per
 * stroke unit and (dx, dy) the pixel position of the strokes' origin; `wrap` also draws every
 * stroke shifted by ± the image size, for a repeating tile.
 */
export function coverHatchStrokes(
  mask: Uint16Array,
  width: number,
  height: number,
  strokes: readonly OrganicHatchStroke[],
  scale: number,
  dx: number,
  dy: number,
  wrap: boolean,
) {
  const shifts = wrap
    ? [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => [i * width, j * height] as const))
    : [[0, 0] as const]
  for (const stroke of strokes) {
    const half = (stroke.width * scale) / 2
    const h2 = half * half
    for (const [sx, sy] of shifts) {
      const p = flatten(stroke, scale, dx + sx, dy + sy)
      // Each segment over its own pixels: a sample farther than `half` from a segment's box is
      // farther from the segment, so the bits are the ones testing every segment at every pixel of
      // the stroke's box sets, for far fewer tests.
      for (let i = 2; i < p.length; i += 2) {
        const ax = p[i - 2],
          ay = p[i - 1],
          vx = p[i] - ax,
          vy = p[i + 1] - ay
        const length = vx * vx + vy * vy
        const x0 = Math.max(0, Math.floor(Math.min(ax, p[i]) - half)),
          x1 = Math.min(width - 1, Math.ceil(Math.max(ax, p[i]) + half))
        const y0 = Math.max(0, Math.floor(Math.min(ay, p[i + 1]) - half)),
          y1 = Math.min(height - 1, Math.ceil(Math.max(ay, p[i + 1]) + half))
        if (x0 > x1 || y0 > y1) continue
        for (let py = y0; py <= y1; py++)
          for (let px = x0; px <= x1; px++) {
            let bits = mask[py * width + px]
            if (bits === 0xffff) continue
            // No sample lies farther than SAMPLE_REACH from the pixel's centre, so the centre
            // settles a pixel clear of the stroke, or deep inside it, for all 16 at once.
            const cx = px + 0.5 - ax,
              cy = py + 0.5 - ay
            const ct = length ? Math.max(0, Math.min(1, (cx * vx + cy * vy) / length)) : 0
            const centre = Math.hypot(cx - vx * ct, cy - vy * ct)
            if (centre > half + SAMPLE_REACH + SETTLED) continue
            if (centre < half - SAMPLE_REACH - SETTLED) {
              mask[py * width + px] = 0xffff
              continue
            }
            for (let s = 0; s < SAMPLES * SAMPLES; s++) {
              if (bits & (1 << s)) continue
              const x = px + ((s % SAMPLES) + 0.5) / SAMPLES
              const y = py + (Math.floor(s / SAMPLES) + 0.5) / SAMPLES
              const t = length ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / length)) : 0
              const ex = x - ax - vx * t,
                ey = y - ay - vy * t
              if (ex * ex + ey * ey <= h2) bits |= 1 << s
            }
            mask[py * width + px] = bits
          }
      }
    }
  }
}

function popcount16(value: number) {
  value -= (value >> 1) & 0x5555
  value = (value & 0x3333) + ((value >> 2) & 0x3333)
  value = (value + (value >> 4)) & 0x0f0f
  return (value + (value >> 8)) & 0x1f
}

/**
 * The hatch over an optional background, as straight-alpha pixels. With `clip`, a second sample
 * mask, only samples set in both are inked: an area mask drawn on the same sample grid keeps the
 * strokes' edges and the area's antialiased together.
 */
export function composeHatch(
  mask: Uint16Array,
  width: number,
  height: number,
  color: string,
  opacity: number,
  background?: { color: string; opacity?: number },
  clip?: Uint16Array,
): HatchRgbaImage {
  const data = new Uint8ClampedArray(width * height * 4)
  const ink = rgb(color)
  const paper = background ? rgb(background.color) : ([0, 0, 0] as const)
  const paperAlpha = background ? (background.opacity ?? 1) : 0
  for (let i = 0; i < width * height; i++) {
    const a = (opacity * popcount16(clip ? mask[i] & clip[i] : mask[i])) / (SAMPLES * SAMPLES)
    const out = a + paperAlpha * (1 - a)
    if (out <= 0) continue
    for (let c = 0; c < 3; c++) data[i * 4 + c] = (ink[c] * a + paper[c] * paperAlpha * (1 - a)) / out
    data[i * 4 + 3] = out * 255
  }
  return { width, height, data }
}

export interface HatchRasterOptions {
  /** Device pixels per output unit: CSS pixels per point × device pixel ratio, say. */
  pixelsPerUnit: number
  /** Painted under the hatch; transparent when absent. */
  background?: { color: string; opacity?: number }
}

export interface HatchTile extends HatchRgbaImage {
  /** The tile's repeat, in output units. */
  period: { width: number; height: number }
}

/**
 * A tile that repeats seamlessly, about `targetPx` device pixels a side, for `fill-pattern`, anchored
 * at the field's origin. A contour field is blended with itself to repeat, so its waves are somewhat
 * calmer than in an export; a patch field wraps its patch lattice instead, so it is drawn as in an
 * export, two patches across at least (and so possibly larger than asked). A ridge field has no
 * repeating tile, and asking for one is an error.
 */
export function organicHatchTile(
  recipe: OrganicHatchRecipe,
  { pixelsPerUnit, background, targetPx = 512 }: HatchRasterOptions & { targetPx?: number },
): HatchTile {
  if (recipe.style === 'ridge')
    throw new Error('The ridge hatch never repeats, so it has no tile; draw chunks or map tiles of it instead.')
  if (recipe.style === 'patch') return patchTile(recipe, { pixelsPerUnit, background, targetPx })
  const unitPx = pixelsPerUnit * recipe.scale
  const side = Math.max(8, Math.min(MAX_HATCH_IMAGE_PX, Math.round(targetPx)))
  // Whole bands down and whole pixels both ways, so the tile meets itself exactly.
  const options = recipeHatchOptions(recipe)
  const rows = Math.max(1, Math.round(side / (options.bandHeight * unitPx)))
  const height = Math.max(1, Math.round(rows * options.bandHeight * unitPx))
  const width = side
  const tile = organicHatchTileStrokes(options, { width: width / unitPx, height: height / unitPx })
  const mask = new Uint16Array(width * height)
  coverHatchStrokes(mask, width, height, tile.strokes, unitPx, 0, 0, true)
  return {
    ...composeHatch(mask, width, height, recipe.color, recipe.opacity, background),
    period: { width: width / pixelsPerUnit, height: height / pixelsPerUnit },
  }
}

function patchTile(
  recipe: OrganicHatchRecipe,
  { pixelsPerUnit, background, targetPx }: HatchRasterOptions & { targetPx: number },
): HatchTile {
  const options = recipePatchOptions(recipe)
  const cellPx = options.patchSize * pixelsPerUnit * recipe.scale
  // As many patch columns as rows, an even number: patches are half as tall as wide, so the tile
  // is twice as wide as tall, and both sides are whole pixels once the width is even.
  const cells = Math.max(2, 2 * Math.round(targetPx / cellPx / 2))
  let width = Math.round(cells * cellPx)
  width += width % 2
  width = Math.min(MAX_HATCH_IMAGE_PX, width)
  const height = width / 2
  const unitPx = width / (cells * options.patchSize)
  const tile = patchHatchTileStrokes(options, { columns: cells, rows: cells })
  const mask = new Uint16Array(width * height)
  coverHatchStrokes(mask, width, height, tile.strokes, unitPx, 0, 0, true)
  return {
    ...composeHatch(mask, width, height, recipe.color, recipe.opacity, background),
    period: { width: width / pixelsPerUnit, height: height / pixelsPerUnit },
  }
}

/**
 * One chunk of the open field, as drawn in an export: `window` in output units, at
 * `pixelsPerUnit`. Chunks from the same recipe meet without seams, so a map can cache them and
 * reveal more of the same field as it pans.
 */
export function organicHatchChunk(
  recipe: OrganicHatchRecipe,
  window: HatchWindow,
  { pixelsPerUnit, background }: HatchRasterOptions,
): HatchRgbaImage {
  const width = Math.max(1, Math.round(window.width * pixelsPerUnit))
  const height = Math.max(1, Math.round(window.height * pixelsPerUnit))
  if (width > MAX_HATCH_IMAGE_PX || height > MAX_HATCH_IMAGE_PX)
    throw new RangeError(
      `A hatch chunk is at most ${MAX_HATCH_IMAGE_PX} pixels a side; this one is ${width} × ${height}.`,
    )
  const [ox, oy] = recipe.origin
  const s = recipe.scale
  const strokes = recipeFieldStrokes(recipe, {
    x: (window.x - ox) / s,
    y: (window.y - oy) / s,
    width: window.width / s,
    height: window.height / s,
  })
  const mask = new Uint16Array(width * height)
  const unitPx = pixelsPerUnit * s
  coverHatchStrokes(
    mask,
    width,
    height,
    strokes,
    unitPx,
    (ox - window.x) * pixelsPerUnit,
    (oy - window.y) * pixelsPerUnit,
    false,
  )
  return composeHatch(mask, width, height, recipe.color, recipe.opacity, background)
}
