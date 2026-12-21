/**
 * Small repeating area patterns as signed distance fields, for MapLibre's `fill-pattern` with an
 * image added as `sdf: true`. The tile holds no colour: each pixel's alpha is its distance from the
 * pattern's edge, 192 on the edge and falling by 255 over `SDF_PATTERN_RADIUS_PX` device pixels
 * outward, the convention MapLibre's SDF icons use. The map draws the edge sharp at whatever size it
 * shows the tile, and colours it from the layer's `fill-color`, so a new colour needs no new image.
 *
 * Every tile repeats exactly: hatch lines are placed by a phase that wraps with the tile, and grain
 * dots are measured to their nearest copy across the tile's edges. Pure; no DOM or network access.
 */

/** How far outside a shape its distance field reaches, device pixels; past it the alpha is 0. */
export const SDF_PATTERN_RADIUS_PX = 6
/** Largest side of an SDF pattern tile, device pixels. */
export const MAX_SDF_PATTERN_PX = 1024
/** MapLibre reads the edge at alpha 192 (`(256 - 64) / 256` in its fill pattern shader). */
const EDGE = 0.75

export interface SdfPatternImage {
  /** Changes whenever the pixels do: the generator and every option are in it. */
  id: string
  width: number
  height: number
  /** RGBA with the distance in alpha; colour comes from the layer. */
  data: Uint8ClampedArray
  pixelRatio: number
  sdf: true
}

export interface SdfHatchOptions {
  /** Distance between line centres, CSS pixels. */
  spacing: number
  /** Line width, CSS pixels. */
  width: number
  /** Angle of the lines from horizontal, degrees, counter-clockwise on screen. */
  angleDeg: number
  /** Device pixels per CSS pixel the tile is drawn at (default 2). */
  pixelRatio?: number
}

export interface SdfGrainOptions {
  /** Side of the repeating tile, CSS pixels (default 128). */
  size?: number
  /** Specks per 1,000 square CSS pixels (default 6). */
  density?: number
  /** Smallest and largest speck radius, CSS pixels (default 0.35 and 0.9). */
  minRadius?: number
  maxRadius?: number
  seed?: number
  pixelRatio?: number
}

/**
 * The alpha an SDF pattern pixel stores for its signed distance from the pattern's edge, device
 * pixels (negative inside): 191 on the edge (MapLibre's 192/256), 255 from 1.5 px inside, 0 from `SDF_PATTERN_RADIUS_PX`
 * outside. For tiles drawn elsewhere that MapLibre must read the same way.
 */
export const sdfPatternAlpha = (distance: number) =>
  Math.round(255 * Math.max(0, Math.min(1, EDGE - distance / SDF_PATTERN_RADIUS_PX)))
const encode = sdfPatternAlpha

function tile(width: number, height: number, distanceAt: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data[(y * width + x) * 4 + 3] = encode(distanceAt(x + 0.5, y + 0.5))
  return data
}

const fixed = (value: number) => Number(value.toFixed(4))
const clampSide = (value: number) => Math.max(1, Math.min(MAX_SDF_PATTERN_PX, Math.round(value)))

/**
 * Parallel lines. The tile is the lines' own repeat across and down, rounded to whole device
 * pixels, so the angle is the nearest one that tiles exactly (within a fraction of a degree for
 * tiles of a few dozen pixels). Horizontal and vertical lines tile on their spacing alone.
 */
export function sdfHatchPattern({ spacing, width, angleDeg, pixelRatio = 2 }: SdfHatchOptions): SdfPatternImage {
  if (!(spacing > 0) || !(width >= 0) || !Number.isFinite(angleDeg) || !(pixelRatio > 0))
    throw new RangeError('An SDF hatch needs a positive spacing and pixel ratio, a width of 0 or more and an angle.')
  const s = spacing * pixelRatio
  const half = (width * pixelRatio) / 2
  const angle = (angleDeg * Math.PI) / 180
  // Lines n·p = k·s with n the unit normal; they repeat every s / |n.x| across and s / |n.y| down.
  const nx = Math.sin(angle)
  const ny = Math.cos(angle)
  const flat = Math.abs(nx) < 1e-3 // horizontal lines: no repeat across but the spacing
  const steep = Math.abs(ny) < 1e-3 // vertical lines
  const w = clampSide(flat ? s : s / Math.abs(nx))
  const h = clampSide(steep ? s : s / Math.abs(ny))
  // The phase x/w ± y/h wraps with the tile; its gradient sets the true spacing of the drawn lines.
  const fx = flat ? 0 : Math.sign(nx) / w
  const fy = steep ? 0 : Math.sign(ny) / h
  const across = 1 / Math.hypot(fx, fy)
  const data = tile(w, h, (x, y) => {
    const phase = x * fx + y * fy
    return Math.abs(phase - Math.round(phase)) * across - half
  })
  return {
    id: `sdf-hatch-v1-${fixed(spacing)}-${fixed(width)}-${fixed(angleDeg)}-${fixed(pixelRatio)}`,
    width: w,
    height: h,
    data,
    pixelRatio,
    sdf: true,
  }
}

function random(seed: number) {
  let state = (seed >>> 0) + 0x6d2b79f5
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Specks scattered at random over a square tile, for a paper or ground grain under other symbols.
 * A speck near an edge reaches across it into the next tile, so the grain shows no seams.
 */
export function sdfGrainPattern({
  size = 128,
  density = 6,
  minRadius = 0.35,
  maxRadius = 0.9,
  seed = 1,
  pixelRatio = 2,
}: SdfGrainOptions = {}): SdfPatternImage {
  if (!(size > 0) || !(density >= 0) || !(minRadius >= 0) || !(maxRadius >= minRadius) || !(pixelRatio > 0))
    throw new RangeError('An SDF grain needs a positive size and pixel ratio, and radii with min ≤ max.')
  const side = clampSide(size * pixelRatio)
  const next = random(seed)
  const count = Math.round((density * size * size) / 1000)
  const specks = Array.from({ length: count }, () => ({
    x: next() * side,
    y: next() * side,
    r: (minRadius + (maxRadius - minRadius) * next()) * pixelRatio,
  }))
  // Specks binned on a grid as wide as the farthest any of them reaches, so each pixel reads 3 × 3 cells.
  const reach = maxRadius * pixelRatio + SDF_PATTERN_RADIUS_PX
  const cells = Math.max(1, Math.floor(side / reach))
  const cell = side / cells
  const bins: (typeof specks)[] = Array.from({ length: cells * cells }, () => [])
  for (const speck of specks) bins[Math.floor(speck.y / cell) * cells + Math.floor(speck.x / cell)].push(speck)
  const wrap = (d: number) => {
    const a = Math.abs(d) % side
    return Math.min(a, side - a)
  }
  const data = tile(side, side, (x, y) => {
    const cx = Math.floor(x / cell)
    const cy = Math.floor(y / cell)
    let best = SDF_PATTERN_RADIUS_PX
    const seen = new Set<number>()
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const index = ((((cy + dy) % cells) + cells) % cells) * cells + ((((cx + dx) % cells) + cells) % cells)
        if (seen.has(index)) continue
        seen.add(index)
        for (const speck of bins[index])
          best = Math.min(best, Math.hypot(wrap(x - speck.x), wrap(y - speck.y)) - speck.r)
      }
    return best
  })
  return {
    id: `sdf-grain-v1-${fixed(size)}-${fixed(density)}-${fixed(minRadius)}-${fixed(maxRadius)}-${seed}-${fixed(pixelRatio)}`,
    width: side,
    height: side,
    data,
    pixelRatio,
    sdf: true,
  }
}
