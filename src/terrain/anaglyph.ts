/**
 * A red-cyan picture (an anaglyph) from one shaded image and the ground heights under it: seen
 * through red-cyan glasses, red over the left eye, high ground stands out of the screen.
 *
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md: the parallax from true
 * height, its tanh cap and slope limit, and the sign of the shift. The colours are mixed by the least
 * squares matrices of Dubois (2001), "A projection method to generate anaglyph stereo images", as
 * three.js prints them, applied to the display values.
 *
 * Every pixel depends only on the picture and the heights within `anaglyphReach()` pixels either side
 * of it (and one above and below), and on the reference height, which the caller passes in. So map
 * tiles that share a reference and are padded by the reach meet without a seam.
 *
 * No DOM or Node APIs.
 */

/** Red lens, left eye: columns are what the picture's red, green and blue add to the result's r, g, b. */
export const DUBOIS_LEFT = [
  0.4561, -0.0400822, -0.0152161, 0.500484, -0.0378246, -0.0205971, 0.176381, -0.0157589, -0.00546856,
] as const
/** Cyan lens, right eye. */
export const DUBOIS_RIGHT = [
  -0.0434706, 0.378476, -0.0721527, -0.0879388, 0.73364, -0.112961, -0.00155529, -0.0184503, 1.2264,
] as const

/** Eyes 63 mm apart, 600 mm from the screen: how much closer a thing looks for each pixel the two pictures part. */
const EYE_GAP_OVER_DISTANCE = 0.105
/** Strength 1 is heights drawn 15 times their own. */
const EXAGGERATION_PER_STRENGTH = 15
/** The most the two eyes' pictures part, in pixels: past it they stop fusing into one. */
export const ANAGLYPH_MAX_PARALLAX = 28
/** The most the parallax may change from one pixel to the next: past it a cliff folds the picture over itself. */
const MAX_PARALLAX_SLOPE = 1.5

export interface AnaglyphShiftOptions {
  /** Metres one pixel of the picture covers. */
  cellSizeMeters: number
  /**
   * Depth: 1 draws heights 15 times their own. LiDAR Lens offers 0.25 to 4 and calls 2 (the default
   * here) medium.
   */
  strength?: number
  /** Swap the eyes' shifts, so high ground sinks: for a reader who sees banks as ditches. */
  invert?: boolean
  /** Default `ANAGLYPH_MAX_PARALLAX`, for pixels the size of a CSS pixel; twice it for a picture drawn at 2×. */
  maxParallax?: number
}

export interface AnaglyphOptions extends AnaglyphShiftOptions {
  /** The shaded picture, north up, four bytes a pixel. Transparent pixels stay transparent. */
  rgba: ArrayLike<number>
  /** Metres, one per pixel; NaN where there is none (drawn at the screen's depth). */
  elevations: ArrayLike<number>
  width: number
  height: number
  /**
   * The elevation that sits at the screen's own depth, the same for every tile of a map. The middle
   * elevation of the view reads best (`anaglyphReferenceElevation`).
   */
  referenceElevation: number
}

/**
 * Pixels each eye's picture is moved for ground `rise` metres above the reference: the left eye's to
 * the right by this much, the right eye's to the left. `slope` is the rise per pixel there, metres.
 */
export function anaglyphShift(rise: number, slope: number, options: AnaglyphShiftOptions): number {
  const { cellSizeMeters, strength = 2, invert = false, maxParallax = ANAGLYPH_MAX_PARALLAX } = options
  const gain = (EYE_GAP_OVER_DISTANCE * EXAGGERATION_PER_STRENGTH * strength) / Math.max(cellSizeMeters, 1e-3)
  let parallax = gain * rise
  const change = Math.abs(gain * slope)
  if (change > MAX_PARALLAX_SLOPE) parallax *= MAX_PARALLAX_SLOPE / change
  if (!(maxParallax > 0)) return 0
  const half = (maxParallax * Math.tanh(parallax / maxParallax)) / 2
  return invert ? -half : half
}

/**
 * Pixels of picture and heights a pixel may read to its left and right: pad a tile by this much on
 * those sides (one row above and below is enough) and crop it after.
 */
export function anaglyphReach(maxParallax = ANAGLYPH_MAX_PARALLAX): number {
  return Math.ceil(Math.max(0, maxParallax) / 2) + 1
}

/** The middle elevation of a view, from about 2,400 of its cells; NaN with too few to say. */
export function anaglyphReferenceElevation(elevations: ArrayLike<number>, width: number): number {
  const height = Math.floor(elevations.length / width)
  const step = Math.max(1, Math.round(Math.sqrt((width * height) / 2400)))
  const values: number[] = []
  for (let row = 0; row < height; row += step)
    for (let col = 0; col < width; col += step) {
      const value = elevations[row * width + col]
      if (Number.isFinite(value)) values.push(value)
    }
  if (values.length < 16) return NaN
  values.sort((a, b) => a - b)
  return values[(values.length - 1) >> 1]
}

/** The red-cyan picture, the same size as the one given. */
export function anaglyphRgba(options: AnaglyphOptions): Uint8ClampedArray<ArrayBuffer> {
  const { rgba, elevations, width, height, referenceElevation } = options
  if (rgba.length !== width * height * 4 || elevations.length !== width * height)
    throw new RangeError('The picture and the elevations must both be width × height')
  const out = new Uint8ClampedArray(width * height * 4)
  const L = DUBOIS_LEFT,
    R = DUBOIS_RIGHT
  const left = [0, 0, 0],
    right = [0, 0, 0]
  /** The picture's colour between two pixels of a row; the pixel's own where neither is drawn. */
  const read = (into: number[], row: number, x: number, own: number) => {
    const x0 = Math.floor(x),
      f = x - x0
    const a = (row * width + x0) * 4
    const wa = x0 >= 0 && x0 < width && rgba[a + 3] > 0 ? 1 - f : 0
    const wb = x0 + 1 >= 0 && x0 + 1 < width && f > 0 && rgba[a + 7] > 0 ? f : 0
    const w = wa + wb
    for (let k = 0; k < 3; k++)
      into[k] = w > 0.001 ? ((wa ? rgba[a + k] * wa : 0) + (wb ? rgba[a + 4 + k] * wb : 0)) / w : rgba[own + k]
  }
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const i = row * width + col,
        o = i * 4
      const alpha = rgba[o + 3]
      if (!alpha) continue
      let shift = 0
      const rise = elevations[i] - referenceElevation
      if (Number.isFinite(rise)) {
        const inside = col > 0 && col < width - 1 && row > 0 && row < height - 1
        const dx = inside ? (elevations[i + 1] - elevations[i - 1]) / 2 : 0,
          dy = inside ? (elevations[i + width] - elevations[i - width]) / 2 : 0
        const slope = Math.hypot(dx, dy)
        shift = anaglyphShift(rise, Number.isFinite(slope) ? slope : 0, options)
      }
      // Drawn further right, a point comes from further left in the picture.
      read(left, row, col - shift, o)
      read(right, row, col + shift, o)
      for (let k = 0; k < 3; k++)
        out[o + k] =
          L[k] * left[0] +
          L[k + 3] * left[1] +
          L[k + 6] * left[2] +
          R[k] * right[0] +
          R[k + 3] * right[1] +
          R[k + 6] * right[2]
      out[o + 3] = alpha
    }
  return out
}
