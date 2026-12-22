/**
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md
 *
 * The raised or sunken feature under a point of a ground window, measured: how high or deep, how
 * large, which way it lies, how steep its edges are, whether a bank or ditch runs round it and
 * whether it is really a step in the ground.
 *
 * It works on a local relief model, the elevations minus a smoothed copy of them, at several
 * widths of smoothing: a bump shows best where the smoothing is a little wider than the bump. From
 * each width it takes the feature nearest the point, fits a plane to the ground just outside it and
 * grows or shrinks the feature to the cells that stand at least a tenth of its height off that
 * plane, until its outline settles. Heights are therefore above (or below) the ground just outside,
 * and sizes are at a tenth of the height, a little inside where the last of the slope fades out.
 *
 * It measures and never says what a feature is. No DOM, MapLibre or Node APIs. Row 0 is the north
 * edge; bearings are clockwise from north.
 */
import { slopeAspectGrid } from './analysis.js'
import { groundWindowCell, groundWindowLngLat, type GroundWindow } from './dem-grid.js'

const DEG = 180 / Math.PI

/** Half the side of a window that holds features up to about 200 m across with ground round them. */
export const LANDFORM_WINDOW_RADIUS_METERS = 360

/** A place in a window: longitude and latitude, or a position in cells. */
export type LandformPoint = { lngLat: readonly [number, number] } | { cell: readonly [col: number, row: number] }

export interface LandformOptions {
  /** How far from the point a feature may be and still be the one meant (default 8 m, at least 3 cells). */
  searchMeters?: number
  /** Widths of smoothing to try, metres (the standard deviation of the blur). */
  scalesMeters?: readonly number[]
  /** Rounding of the source's heights; read from the heights themselves when left out. */
  verticalStepMeters?: number
  /** Least height or depth reported, on top of what the data allows (default 0.1 m). */
  minimumReliefMeters?: number
}

/** The ground at the point, given whether or not a feature stands on it. */
export interface LandformGround {
  /** Elevation at the point, metres. */
  elevationMeters: number
  /** Slope of the ground round about, the feature left out. */
  slopeDegrees: number
  /** The way that ground faces (downhill); null where it is all but level. */
  aspectDegrees: number | null
  cellSizeMeters: number
  /** The step the source rounds its heights to; 0 when they are not rounded. */
  verticalStepMeters: number
  /** Relief below this was not reported: the larger of the option, two rounding steps and three times the noise. */
  minimumReliefMeters: number
}

/** A square of relief for a small picture. Positions are cells of the picture, row 0 north. */
export interface LandformPicture {
  /** The picture's first cell in the window. */
  col: number
  row: number
  width: number
  height: number
  cellSizeMeters: number
  /** Metres above (positive) or below the ground the feature was measured from; NaN = missing. */
  relief: Float32Array
  /** 1 inside the feature. */
  mask: Uint8Array
  /** Relief, metres, at the ends of a colour scale centred on 0. */
  rangeMeters: number
  /** The point asked about. */
  point: readonly [col: number, row: number]
  /** The outline as a closed ring; empty without a feature. */
  outline: [col: number, row: number][]
}

export interface LandformMeasurement {
  form: 'raised' | 'sunken'
  /** Height or depth, metres, always positive, from the ground just outside. */
  heightMeters: number
  areaSquareMeters: number
  /** Diameter of a circle of the same area. */
  equivalentDiameterMeters: number
  /** Extent along the longest axis, and across it. */
  lengthMeters: number
  widthMeters: number
  /** Bearing of the longest axis, 0 to 180; null when it is too round to have one. */
  orientationDegrees: number | null
  /** Area as a share of a circle on the longest axis: 1 for a circle, ½ for an oval twice as long as wide. */
  roundness: number
  /** 90th percentile of the slope over the feature and its edge. */
  edgeSlopeDegrees: number
  /** A bank round a hollow, or a ditch round a mound, on most sides. */
  surround: { kind: 'bank' | 'ditch'; heightMeters: number; shareOfSides: number } | null
  /** Set when the ground stands higher on one side than the other: an edge or terrace, not a mound or hollow. */
  step: { heightMeters: number; higherSideDegrees: number } | null
  /** Share of the outlined area that is back at ground level inside the feature, as within a ring bank. */
  openShare: number
  /** Why the feature could not be followed to its end; its sizes are then the least they can be. Null when whole. */
  cutBy: 'window' | 'missing-ground' | null
  center: [lng: number, lat: number]
  /** Elevation of its highest (raised) or lowest (sunken) cell. */
  extremeElevationMeters: number
  /** Closed ring of longitude and latitude round the feature, for drawing. */
  outline: [lng: number, lat: number][]
}

export type LandformResult =
  | { status: 'feature'; feature: LandformMeasurement; ground: LandformGround; picture: LandformPicture }
  /** Nothing near the point stands clear of what the data can show. */
  | { status: 'none'; ground: LandformGround; picture: LandformPicture }
  /** The point has no ground: outside the window or in a gap. */
  | { status: 'no-data' }

/** A feature is outlined where it is this share of its height off the ground round it. */
const FOOT_SHARE = 0.1
/** A larger feature is taken over the smaller one at the point only when it stands out this much more. */
const LARGER_MUST_STAND_OUT = 2.5
/** Across fewer cells than this a bump counts for less: it may be one tree stump or a bad return. */
const TRUSTED_CELLS_ACROSS = 6
/** Ground outside that goes on falling at this share of the feature's own steepness means it is only part of one. */
const PARTIAL_FALL = 0.3
/** Relief clear of the noise, over width and nearness to the point, below which nothing is reported. */
const LEAST_SCORE = 0.003
/** Wider than this and flatter than 1 in 30, or filling this much of the window, is the lie of the land. */
const BROAD_METERS = 60
const BROAD_LEAST_MARKED = 1 / 30
const MOST_OF_WINDOW = 0.4
const SWEEP_CELLS = 15_000
const DEFAULT_SCALES = [5, 10, 20, 40, 80]
const SECTORS = 16

/**
 * The step a source rounds its heights to, from the heights: the largest power of two (or tenth, for
 * Mapbox-encoded tiles) they are all whole multiples of. 0 when there is none down to 1/256 m, or
 * when too few different heights are there to tell.
 */
export function elevationStepMeters(elevations: ArrayLike<number>): number {
  let first = NaN,
    varied = false
  const stride = Math.max(1, Math.floor(elevations.length / 20000))
  const seen: number[] = []
  for (let i = 0; i < elevations.length; i += stride) {
    const z = elevations[i]
    if (!Number.isFinite(z)) continue
    if (Number.isNaN(first)) first = z
    else if (z !== first) varied = true
    seen.push(z)
  }
  if (!varied) return 0
  // Heights in Float32 are only good to about 0.0005 m at 4,000 m.
  const whole = (step: number) =>
    seen.every((z) => Math.abs(z / step - Math.round(z / step)) * step <= Math.min(0.0006, step / 8))
  for (const step of [1, 0.5, 0.25, 0.125, 0.1, 0.0625, 0.03125, 0.015625, 0.0078125, 0.00390625])
    if (whole(step)) return step
  return 0
}

/**
 * Find and measure the raised or sunken feature at a point of a window (its centre by default). A
 * window about three times as wide as the feature gives it ground to be measured from; one that
 * runs out of the window comes back with `cutBy` set.
 */
export function measureLandform(
  window: GroundWindow,
  at: LandformPoint = { cell: window.centerCell },
  options: LandformOptions = {},
): LandformResult {
  const { width: w, height: h, cellSizeMeters: cell } = window
  if (!(cell > 0) || window.elevations.length < w * h)
    throw new Error('A landform needs a window with cells and a size')
  const [pc, pr] = 'cell' in at ? at.cell : groundWindowCell(window, ...at.lngLat)
  const col = Math.round(pc),
    row = Math.round(pr)
  if (!(col >= 0 && row >= 0 && col < w && row < h)) return { status: 'no-data' }
  const elevationMeters = window.elevations[row * w + col]
  if (!Number.isFinite(elevationMeters)) return { status: 'no-data' }

  // The whole window's tilt comes off first, or the smoothing, which has no ground past the
  // window's edge, would read a plain slope as relief there.
  const tilt = fitPlane(
    window.elevations,
    w,
    sampled(w, h, () => true),
  ) ?? { a: elevationMeters, bx: 0, by: 0 }
  const raw = new Float32Array(w * h)
  for (let r = 0, k = 0; r < h; r++)
    for (let c = 0; c < w; c++, k++) raw[k] = window.elevations[k] - planeAt(tilt, c, r)
  const z = lightlySmoothed(raw, w, h)
  const noise = noiseOf(raw, z, w, h)
  const step = options.verticalStepMeters ?? elevationStepMeters(window.elevations)
  const floor = Math.max(options.minimumReliefMeters ?? 0.1, 2 * step, 3 * noise)
  const search = Math.max((options.searchMeters ?? 8) / cell, 3)

  const site: Site = { w, h, cell, raw, z, noise, floor, step, col, row, search, visited: [] }
  const smooths = (options.scalesMeters ?? DEFAULT_SCALES)
    .map((scale) => scale / cell)
    // Smoothing needs ground on both sides: past this it averages mostly the window's own edge.
    .filter((sigma) => sigma >= 2 && sigma <= 0.22 * Math.min(w, h))
    .map((sigma) => ({ sigma, smooth: smoothedAt(z, w, h, sigma) }))
  let best: Candidate | null = null
  // At the foot of a mound the relief just by the point is the hollow of its foot, and the mound a
  // few steps off is what was meant: with nothing found, look again for the opposite relief.
  for (const opposite of [false, true]) {
    if (best) break
    const candidates: Candidate[] = []
    for (const { sigma, smooth } of smooths) {
      const core = coreAt(site, smooth, sigma, opposite)
      if (!core || candidates.some((found) => isWithin(core, found))) continue
      const candidate = settle(site, core)
      if (candidate) candidates.push(candidate)
    }
    best = pick(candidates)
  }

  const near = 75 / cell
  const inside = best?.member
  const centre: [number, number] = best ? best.shape.centre : [col, row]
  const reach = best ? Math.max(near, 0.75 * best.shape.length + near / 2) : near
  const round =
    fitPlane(
      window.elevations,
      w,
      sampled(w, h, (c, r) => !inside?.[r * w + c] && Math.hypot(c - centre[0], r - centre[1]) <= reach),
    ) ?? tilt
  const slopeDegrees = Math.atan(Math.hypot(round.bx, round.by) / cell) * DEG
  const ground: LandformGround = {
    elevationMeters,
    slopeDegrees,
    // Rows run south, so downhill is (east, north) = (-bx, by).
    aspectDegrees: slopeDegrees < 0.5 ? null : bearing(-round.bx, round.by),
    cellSizeMeters: cell,
    verticalStepMeters: step,
    minimumReliefMeters: floor,
  }
  if (!best) return { status: 'none', ground, picture: plainPicture(site) }

  const { shape } = best
  const lngLat = (c: number, r: number) => groundWindowLngLat(window, c, r)
  const outlineCells = outlineOf(best.member, w, h, best.cells)
  const areaSquareMeters = best.cells.length * cell * cell
  const lengthMeters = shape.length * cell
  const feature: LandformMeasurement = {
    form: best.sign > 0 ? 'raised' : 'sunken',
    heightMeters: best.height,
    areaSquareMeters,
    equivalentDiameterMeters: 2 * Math.sqrt(areaSquareMeters / Math.PI),
    lengthMeters,
    widthMeters: shape.width * cell,
    orientationDegrees: shape.length / shape.width < 1.2 ? null : bearing(shape.ux, -shape.uy) % 180,
    roundness: Math.min(1, (4 * areaSquareMeters) / (Math.PI * lengthMeters * lengthMeters)),
    edgeSlopeDegrees: edgeSlope(site, best, tilt),
    surround: best.surround,
    step: best.step,
    openShare: best.openShare,
    cutBy: best.cutBy,
    center: lngLat(...shape.centre),
    extremeElevationMeters: window.elevations[best.peak],
    outline: outlineCells.map(([c, r]) => lngLat(c, r)),
  }
  return { status: 'feature', feature, ground, picture: featurePicture(site, best, outlineCells) }
}

// ---------------------------------------------------------------------------------------------
// Working parts. Lengths below are in cells unless they say metres.

interface Site {
  w: number
  h: number
  /** Metres a cell. */
  cell: number
  /** Elevations with the window's tilt taken off, and the same lightly smoothed. */
  raw: Float32Array
  z: Float32Array
  noise: number
  floor: number
  step: number
  col: number
  row: number
  search: number
  /** Outlines passed through on the way to the features found so far. */
  visited: { sign: 1 | -1; peak: number; size: number }[]
}

/**
 * The candidate that was meant. Small features sit on larger ones, and the small one is usually what
 * caught the eye: the larger is taken when the small one is hardly there by comparison, or is only a
 * piece of it.
 */
function pick(candidates: Candidate[]): Candidate | null {
  let best: Candidate | null = null
  for (const candidate of candidates.sort((a, b) => a.cells.length - b.cells.length)) {
    if (candidate.score < LEAST_SCORE) continue
    if (!best || candidate.score > (pieceOf(best, candidate) ? 0.25 : LARGER_MUST_STAND_OUT) * best.score)
      best = candidate
  }
  return best
}

/** z = a + bx·col + by·row. */
interface Plane {
  a: number
  bx: number
  by: number
}

interface Shape {
  centre: [number, number]
  /** Unit vector along the longest axis (columns east, rows south). */
  ux: number
  uy: number
  length: number
  width: number
}

interface Candidate {
  sign: 1 | -1
  /** Indices of the feature's cells, gaps inside it filled. */
  cells: Int32Array
  member: Uint8Array
  /** The cell of greatest height or depth. */
  peak: number
  base: Plane
  height: number
  /** Radius of the largest circle that fits inside. */
  inner: number
  shape: Shape
  openShare: number
  cutBy: 'window' | 'missing-ground' | null
  surround: LandformMeasurement['surround']
  step: LandformMeasurement['step']
  partial: boolean
  score: number
}

const planeAt = (p: Plane, col: number, row: number) => p.a + p.bx * col + p.by * row

/** Bearing of a direction given as east and north parts, 0 to 360. */
function bearing(east: number, north: number): number {
  const b = Math.atan2(east, north) * DEG
  return (b + 360) % 360
}

/** Up to about 10,000 of the window's cells that pass a test, evenly spread. */
function sampled(w: number, h: number, keep: (col: number, row: number) => boolean): number[] {
  const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / 10000)))
  const out: number[] = []
  for (let r = 0; r < h; r += stride) for (let c = 0; c < w; c += stride) if (keep(c, r)) out.push(r * w + c)
  return out
}

/** Least-squares plane through some cells, fitted again without the ones far off it. */
function fitPlane(z: ArrayLike<number>, w: number, cells: ArrayLike<number>, rounds = 3): Plane | null {
  let plane: Plane | null = null,
    limit = Infinity
  for (let round = 0; round < rounds; round++) {
    let n = 0,
      sc = 0,
      sr = 0,
      sz = 0,
      scc = 0,
      scr = 0,
      srr = 0,
      scz = 0,
      srz = 0
    const oc = cells.length ? cells[0] % w : 0,
      or = cells.length ? Math.floor(cells[0] / w) : 0
    for (let i = 0; i < cells.length; i++) {
      const k = cells[i],
        v = z[k]
      if (!Number.isFinite(v)) continue
      const row = Math.floor(k / w),
        col = k - row * w
      if (plane && Math.abs(v - planeAt(plane, col, row)) > limit) continue
      const c = col - oc,
        r = row - or
      n++
      sc += c
      sr += r
      sz += v
      scc += c * c
      scr += c * r
      srr += r * r
      scz += c * v
      srz += r * v
    }
    if (n < 10) return plane
    const mc = sc / n,
      mr = sr / n,
      mz = sz / n
    const cc = scc - n * mc * mc,
      cr = scr - n * mc * mr,
      rr = srr - n * mr * mr
    const cz = scz - n * mc * mz,
      rz = srz - n * mr * mz
    const det = cc * rr - cr * cr
    // Cells all in one line hold no slope across it.
    if (!(det > 1e-6 * cc * rr)) return plane
    const bx: number = (cz * rr - rz * cr) / det,
      by: number = (rz * cc - cz * cr) / det
    plane = { a: mz - bx * (mc + oc) - by * (mr + or), bx, by }
    let squares = 0,
      count = 0
    for (let i = 0; i < cells.length; i++) {
      const k = cells[i],
        v = z[k]
      if (!Number.isFinite(v)) continue
      const row = Math.floor(k / w)
      const off = v - planeAt(plane, k - row * w, row)
      if (Math.abs(off) > limit) continue
      squares += off * off
      count++
    }
    limit = Math.max(0.03, 2 * Math.sqrt(squares / count))
  }
  return plane
}

/** Each cell blended with the eight round it (4, 2 and 1 parts). A pinhole is filled; a gap stays one. */
function lightlySmoothed(level: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h)
  for (let r = 0, k = 0; r < h; r++)
    for (let c = 0; c < w; c++, k++) {
      const v = level[k]
      if (r > 0 && c > 0 && r < h - 1 && c < w - 1) {
        const n = k - w,
          s = k + w
        const all =
          (4 * v +
            2 * (level[n] + level[s] + level[k - 1] + level[k + 1]) +
            level[n - 1] +
            level[n + 1] +
            level[s - 1] +
            level[s + 1]) /
          16
        if (all === all) {
          out[k] = all
          continue
        }
      }
      let sum = 0,
        weight = 0,
        present = 0
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr,
            cc = c + dc
          if (rr < 0 || cc < 0 || rr >= h || cc >= w) continue
          const near = level[rr * w + cc]
          if (near !== near) continue
          const part = (dr ? 1 : 2) * (dc ? 1 : 2)
          sum += near * part
          weight += part
          present++
        }
      out[k] = v === v || present >= 5 ? sum / weight : NaN
    }
  return out
}

/** Typical cell-to-cell noise, metres: how far heights stand off their own light smoothing. */
function noiseOf(raw: Float32Array, z: Float32Array, w: number, h: number): number {
  const off = sampled(w, h, () => true)
    .map((k) => Math.abs(raw[k] - z[k]))
    .filter((d) => d === d)
  if (!off.length) return 0
  off.sort((a, b) => a - b)
  // The median of |x| is 0.674 of a normal spread.
  return off[off.length >> 1] / 0.674
}

/**
 * A blur close to a Gaussian of `sigma`: three running means along rows and columns, whose cost does
 * not grow with `sigma`. Cells past the edge or in a gap are left out of each mean.
 */
function blurred(z: Float32Array, w: number, h: number, sigma: number): Float32Array {
  const half = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2))
  let from = new Float32Array(z),
    to = new Float32Array(z.length)
  const sums = new Float64Array(w),
    counts = new Int32Array(w)
  for (let pass = 0; pass < 3; pass++) {
    for (let r = 0; r < h; r++) {
      const o = r * w
      let sum = 0,
        n = 0
      for (let c = 0; c < Math.min(half, w); c++) {
        const v = from[o + c]
        if (v === v) {
          sum += v
          n++
        }
      }
      for (let c = 0; c < w; c++) {
        if (c + half < w) {
          const v = from[o + c + half]
          if (v === v) {
            sum += v
            n++
          }
        }
        if (c - half - 1 >= 0) {
          const v = from[o + c - half - 1]
          if (v === v) {
            sum -= v
            n--
          }
        }
        to[o + c] = n ? sum / n : NaN
      }
    }
    ;[from, to] = [to, from]
    sums.fill(0)
    counts.fill(0)
    const slide = (r: number, by: 1 | -1) => {
      const o = r * w
      for (let c = 0; c < w; c++) {
        const v = from[o + c]
        if (v === v) {
          sums[c] += by * v
          counts[c] += by
        }
      }
    }
    for (let r = 0; r < Math.min(half, h); r++) slide(r, 1)
    for (let r = 0; r < h; r++) {
      if (r + half < h) slide(r + half, 1)
      if (r - half - 1 >= 0) slide(r - half - 1, -1)
      const o = r * w
      for (let c = 0; c < w; c++) to[o + c] = counts[c] ? sums[c] / counts[c] : NaN
    }
    ;[from, to] = [to, from]
  }
  return from
}

/**
 * `blurred`, read cell by cell. A blur wider than a few cells is worked out on blocks of them and
 * read between the blocks' centres. It is near enough for finding a feature, which is all it is for,
 * and many times sooner.
 */
function smoothedAt(z: Float32Array, w: number, h: number, sigma: number): (index: number) => number {
  const f = Math.floor(sigma / 1.75)
  if (f < 2) {
    const smooth = blurred(z, w, h, sigma)
    return (index) => smooth[index]
  }
  const bw = Math.ceil(w / f),
    bh = Math.ceil(h / f)
  const sums = new Float32Array(bw * bh),
    counts = new Uint16Array(bw * bh)
  for (let r = 0, k = 0; r < h; r++) {
    const o = Math.floor(r / f) * bw
    for (let c = 0; c < w; c++, k++) {
      const v = z[k]
      if (v !== v) continue
      const b = o + ((c / f) | 0)
      sums[b] += v
      counts[b]++
    }
  }
  for (let b = 0; b < sums.length; b++) sums[b] = counts[b] ? sums[b] / counts[b] : NaN
  const coarse = blurred(sums, bw, bh, sigma / f)
  return (index) => {
    const row = Math.floor(index / w)
    const x = (index - row * w + 0.5) / f - 0.5,
      y = (row + 0.5) / f - 0.5
    const c = Math.max(0, Math.min(bw - 2, Math.floor(x))),
      r = Math.max(0, Math.min(bh - 2, Math.floor(y)))
    const u = Math.max(0, Math.min(1, x - c)),
      v = Math.max(0, Math.min(1, y - r))
    const k = r * bw + c
    return (coarse[k] * (1 - u) + coarse[k + 1] * u) * (1 - v) + (coarse[k + bw] * (1 - u) + coarse[k + bw + 1] * u) * v
  }
}

/** Whether a candidate is only a piece of a larger one: most of it lies on it and it does not stand by itself. */
function pieceOf(small: Candidate, large: Candidate): boolean {
  if (!(small.partial || small.step) || small.sign !== large.sign) return false
  let shared = 0
  for (const k of small.cells) shared += large.member[k]
  return shared > 0.8 * small.cells.length
}

/** Whether a core is the heart of a feature already measured, rather than something small on it. */
function isWithin(core: Core, found: Candidate): boolean {
  // A piece may be all that a narrow smoothing sees of something larger: look again.
  if (found.partial || found.step || core.sign !== found.sign || core.cells.length < 0.25 * found.cells.length)
    return false
  let shared = 0
  for (const k of core.cells) shared += found.member[k]
  return shared > 0.9 * core.cells.length
}

interface Core {
  sign: 1 | -1
  cells: Int32Array
}

/**
 * The heart of the feature nearest the point at one width of smoothing: the cells joined to its
 * strongest relief that keep at least half of it. `opposite` takes the strongest of the other sign.
 */
function coreAt(site: Site, smooth: (index: number) => number, sigma: number, opposite: boolean): Core | null {
  const { w, h, z, col, row, search } = site
  const relief = (k: number) => z[k] - smooth(k)
  const seeds = [-1, -1],
    strongest = [0, 0]
  const reach = Math.ceil(search)
  for (let r = Math.max(0, row - reach); r <= Math.min(h - 1, row + reach); r++)
    for (let c = Math.max(0, col - reach); c <= Math.min(w - 1, col + reach); c++) {
      const d = Math.hypot(c - col, r - row)
      if (d > search) continue
      const v = smooth(r * w + c)
      const pull = Math.abs(z[r * w + c] - v) * Math.exp(-((d / (search / 2)) ** 2))
      const side = z[r * w + c] >= v ? 1 : 0
      if (pull > strongest[side]) {
        strongest[side] = pull
        seeds[side] = r * w + c
      }
    }
  const side = strongest[1] >= strongest[0] !== opposite ? 1 : 0
  let seed = seeds[side]
  if (seed < 0) return null
  const sign = side ? 1 : -1
  // Climb to the top of the relief the point is on, no further than the smoothing can relate to it.
  const leash = Math.max(search, 2 * sigma)
  for (;;) {
    const r = Math.floor(seed / w),
      c = seed - r * w
    let next = seed
    for (let rr = Math.max(0, r - 1); rr <= Math.min(h - 1, r + 1); rr++)
      for (let cc = Math.max(0, c - 1); cc <= Math.min(w - 1, c + 1); cc++) {
        const k = rr * w + cc
        if (sign * relief(k) > sign * relief(next) && Math.hypot(cc - col, rr - row) <= leash) next = k
      }
    if (next === seed) break
    seed = next
  }
  const half = 0.5 * Math.abs(relief(seed))
  if (!(half > 0)) return null
  return { sign, cells: flood(w, h, seed, (k) => sign * relief(k) > half) }
}

/** The cells joined edge to edge with a cell that pass a test. */
function flood(w: number, h: number, from: number, pass: (index: number) => boolean): Int32Array {
  const seen = new Uint8Array(w * h)
  const queue = new Int32Array(w * h)
  let head = 0,
    tail = 0
  const add = (k: number) => {
    if (seen[k] || !pass(k)) return
    seen[k] = 1
    queue[tail++] = k
  }
  seen[from] = 1
  queue[tail++] = from
  while (head < tail) {
    const k = queue[head++],
      c = k % w
    if (c > 0) add(k - 1)
    if (c < w - 1) add(k + 1)
    if (k >= w) add(k - w)
    if (k < w * (h - 1)) add(k + w)
  }
  return queue.slice(0, tail)
}

/** Part of the window round a feature, with the distance of each cell to it. */
interface Patch {
  col: number
  row: number
  w: number
  h: number
  /** Cells from the feature's edge to each cell outside it (0 inside). */
  out: Float32Array
}

function boxOf(cells: Int32Array, w: number): [number, number, number, number] {
  let c0 = Infinity,
    r0 = Infinity,
    c1 = -1,
    r1 = -1
  for (const k of cells) {
    const r = Math.floor(k / w),
      c = k - r * w
    if (c < c0) c0 = c
    if (c > c1) c1 = c
    if (r < r0) r0 = r
    if (r > r1) r1 = r
  }
  return [c0, r0, c1, r1]
}

/** Distance of every cell to the nearest zero, in place: two sweeps with knight's moves, within 3% of exact. */
function sweepDistance(d: Float32Array, w: number, h: number) {
  if (w * h > SWEEP_CELLS) {
    // Round something this large a cell either way is nothing: sweep blocks of four and read them back.
    const bw = Math.ceil(w / 2),
      bh = Math.ceil(h / 2)
    const blocks = new Float32Array(bw * bh).fill(1e9)
    for (let r = 0, k = 0; r < h; r++)
      for (let c = 0, o = (r >> 1) * bw; c < w; c++, k++) if (d[k] === 0) blocks[o + (c >> 1)] = 0
    sweepDistance(blocks, bw, bh)
    for (let r = 0, k = 0; r < h; r++)
      for (let c = 0, o = (r >> 1) * bw; c < w; c++, k++) if (d[k] !== 0) d[k] = Math.max(1, 2 * blocks[o + (c >> 1)])
    return
  }
  // Two cells of padding all round, so the sweeps never ask whether a neighbour exists.
  const p = w + 4
  const g = new Float32Array(p * (h + 4)).fill(1e9)
  for (let r = 0; r < h; r++) g.set(d.subarray(r * w, (r + 1) * w), (r + 2) * p + 2)
  const D = Math.SQRT2,
    K = Math.sqrt(5)
  for (const way of [1, -1]) {
    const west = -way,
      north = -way * p
    for (let i = 0; i < h; i++) {
      const row = (way > 0 ? i : h - 1 - i) + 2
      let k = row * p + (way > 0 ? 2 : w + 1)
      for (let n = 0; n < w; n++, k += way) {
        let best = g[k]
        // Nothing beside a zero or a unit distance can shorten it.
        if (best <= 1) continue
        let v = g[k + west] + 1
        if (v < best) best = v
        v = g[k + north] + 1
        if (v < best) best = v
        v = g[k + north + west] + D
        if (v < best) best = v
        v = g[k + north - west] + D
        if (v < best) best = v
        v = g[k + north + 2 * west] + K
        if (v < best) best = v
        v = g[k + north - 2 * west] + K
        if (v < best) best = v
        v = g[k + 2 * north + west] + K
        if (v < best) best = v
        v = g[k + 2 * north - west] + K
        if (v < best) best = v
        g[k] = best
      }
    }
  }
  for (let r = 0; r < h; r++) d.set(g.subarray((r + 2) * p + 2, (r + 2) * p + 2 + w), r * w)
}

/** Radius of the largest circle inside a feature. The window's own edge does not close it. */
function innerRadius(cells: Int32Array, w: number): number {
  const [c0, r0, c1, r1] = boxOf(cells, w)
  const pw = c1 - c0 + 3,
    ph = r1 - r0 + 3
  const d = new Float32Array(pw * ph)
  for (const k of cells) {
    const r = Math.floor(k / w)
    d[(r - r0 + 1) * pw + (k - r * w) - c0 + 1] = 1e9
  }
  sweepDistance(d, pw, ph)
  let most = 0
  for (let i = 0; i < d.length; i++) if (d[i] > most) most = d[i]
  // The distance is to the next cell's centre; the edge is half a cell nearer.
  return Math.max(0.5, most - 0.5)
}

function patchRound(cells: Int32Array, w: number, h: number, margin: number): Patch {
  const [c0, r0, c1, r1] = boxOf(cells, w)
  const m = Math.ceil(margin) + 1
  const col = Math.max(0, c0 - m),
    row = Math.max(0, r0 - m)
  const pw = Math.min(w - 1, c1 + m) - col + 1,
    ph = Math.min(h - 1, r1 + m) - row + 1
  const out = new Float32Array(pw * ph).fill(1e9)
  for (const k of cells) {
    const r = Math.floor(k / w)
    out[(r - row) * pw + (k - r * w) - col] = 0
  }
  sweepDistance(out, pw, ph)
  return { col, row, w: pw, h: ph, out }
}

/**
 * Cells of a patch whose distance to the feature is over `from` and up to `to`; of a large patch,
 * an even sample, since a plane through some thousands of cells is no better for more.
 */
function ring(patch: Patch, w: number, from: number, to: number): number[] {
  const cells: number[] = []
  // A stride that divides the width would read whole columns and miss others.
  let stride = 1
  for (const prime of [2, 3, 5, 7, 11, 13, 17, 19, 23, 29])
    if (prime * 12000 <= patch.out.length && patch.w % prime) stride = prime
  for (let i = 0; i < patch.out.length; i += stride)
    if (patch.out[i] > from && patch.out[i] <= to) {
      const r = Math.floor(i / patch.w)
      cells.push((r + patch.row) * w + (i - r * patch.w) + patch.col)
    }
  return cells
}

/** How far out from a feature the ground it is measured against starts and ends. */
function groundBand(inner: number, cell: number): [number, number] {
  const gap = Math.max(1.5, 2 / cell, 0.15 * inner)
  return [gap, gap + Math.max(4, 8 / cell, 0.8 * inner)]
}

/** The cell where a feature stands furthest off a plane, and by how much. */
function extreme(site: Site, cells: Int32Array, sign: number, base: Plane): [index: number, height: number] {
  let peak = -1,
    height = -Infinity
  for (const k of cells) {
    const r = Math.floor(k / site.w)
    const v = sign * (site.z[k] - planeAt(base, k - r * site.w, r))
    if (v > height) {
      height = v
      peak = k
    }
  }
  return [peak, height]
}

/** The cells joined to the extreme that stand a tenth of its height off the plane, within `reach` of `patch`'s feature. */
function footprint(site: Site, patch: Patch, sign: number, base: Plane, peak: number, height: number, reach: number) {
  const { w, h, z } = site
  const cut = Math.max(FOOT_SHARE * height, Math.min(0.5 * height, Math.max(site.step, site.floor / 3)))
  return flood(w, h, peak, (k) => {
    const r = Math.floor(k / w),
      c = k - r * w
    const pc = c - patch.col,
      pr = r - patch.row
    if (pc < 0 || pr < 0 || pc >= patch.w || pr >= patch.h || patch.out[pr * patch.w + pc] > reach) return false
    return sign * (z[k] - planeAt(base, c, r)) > cut
  })
}

interface Outline {
  cells: Int32Array
  base: Plane
  height: number
  peak: number
  inner: number
  /** Height for its width. */
  marked: number
  /** Still growing, or the ground outside goes on falling (rising) away from it: a piece of something larger. */
  partial: boolean
}

/** How fast the ground outside a feature goes on falling away from it (rising, from a hollow), metres a cell. */
function onwardFall(site: Site, patch: Patch, sign: number, from: number, to: number): number {
  const middle = (from + to) / 2
  let nearSum = 0,
    nearCount = 0,
    farSum = 0,
    farCount = 0
  for (let i = 0; i < patch.out.length; i++) {
    const d = patch.out[i]
    if (d <= from || d > to) continue
    const r = Math.floor(i / patch.w)
    const v = site.z[(r + patch.row) * site.w + (i - r * patch.w) + patch.col]
    if (v !== v) continue
    if (d <= middle) {
      nearSum += v
      nearCount++
    } else {
      farSum += v
      farCount++
    }
  }
  if (!nearCount || !farCount) return 0
  return (sign * (nearSum / nearCount - farSum / farCount)) / ((to - from) / 2)
}

const alike = (a: number, b: number, share = 0.02) => Math.abs(a - b) <= share * b

/** From a core, the whole feature: base plane and outline refitted in turn until they agree. */
function settle(site: Site, core: Core): Candidate | null {
  const { w, h, cell } = site
  const { sign } = core
  let cells = core.cells
  const tried: Outline[] = []
  const before = site.visited.slice()
  const close = (a: number, b: number) =>
    Math.abs((a % w) - (b % w)) <= 2 && Math.abs(Math.floor(a / w) - Math.floor(b / w)) <= 2
  let kept: Outline | null = null
  /** Of the outlines with level ground round them, the one that stands out most for its width. */
  let stood: Outline | null = null
  let inner = innerRadius(cells, w)
  for (let round = 0; round < 16; round++) {
    const [from, to] = groundBand(inner, cell)
    const reach = Math.max(2, 3 / cell, 1.2 * inner)
    const patch = patchRound(cells, w, h, Math.max(reach, to))
    const base = fitPlane(site.z, w, ring(patch, w, from, to))
    if (!base) break
    const [peak, height] = extreme(site, cells, sign, base)
    if (!(height > 0)) break
    const grown = footprint(site, patch, sign, base, peak, height, reach)
    if (grown.length > MOST_OF_WINDOW * w * h) return null
    const radius = innerRadius(grown, w)
    const marked = height / (2 * radius)
    // A mound on a rounded hill, or the brow of a terrace, can grow on into the ground beyond it.
    // Its height for its width then falls away, and the outline from before that is the one to keep.
    if (stood && marked < 0.6 * stood.marked && grown.length > 1.5 * stood.cells.length) {
      kept = stood
      break
    }
    const partial =
      grown.length > 1.5 * cells.length || onwardFall(site, patch, sign, from, to) > PARTIAL_FALL * (height / inner)
    kept = { cells: grown, base, height, peak, inner: radius, marked, partial }
    if (!partial && (!stood || marked > stood.marked)) stood = kept
    if (alike(grown.length, cells.length)) break
    // The way on from an outline is always the same, so one an earlier smoothing already passed
    // through leads to the feature it found.
    if (before.some((past) => past.sign === sign && close(past.peak, peak) && alike(grown.length, past.size, 0.15)))
      return null
    site.visited.push({ sign, peak, size: grown.length })
    // Spreading with no gain in height is running out over flat ground: keep to where that began.
    const back = tried[round - 4]
    if (back && height < 1.03 * back.height && grown.length > 1.3 * back.cells.length) {
      kept = back
      break
    }
    // Two outlines can each lead to the other: a base with a corner on rising ground lets the
    // feature spread up it, which moves the base off again. The smaller keeps to the feature.
    const again = tried.findIndex((earlier) => alike(grown.length, earlier.cells.length))
    tried.push(kept)
    if (again >= 0) {
      kept = tried.slice(again).reduce((a, b) => (b.cells.length < a.cells.length ? b : a))
      break
    }
    cells = grown
    inner = radius
  }
  if (!kept || kept.cells.length < 6) return null
  return finish(site, sign, kept)
}

/** Shape, surround, completeness and score of a settled outline. */
function finish(site: Site, sign: 1 | -1, found: Outline): Candidate {
  const { w, h, cell, col, row, floor } = site
  let { base, height, peak, inner } = found
  let cells = tidied(found.cells, w, h, peak, inner)
  let shape = shapeOf(cells, w)

  // A bank round a hollow (or a ditch round a mound) sits in the ring the base was fitted to, so
  // look for one against the ground beyond it, and if it is there measure from that ground.
  const band = Math.max(3, 4 / cell, 0.9 * inner)
  const beyond = band + Math.max(4, 8 / cell, 0.8 * inner)
  const patch = patchRound(cells, w, h, beyond)
  const outer = fitPlane(site.z, w, ring(patch, w, band, beyond))
  let surround = outer && surroundOf(site, patch, shape, sign, outer, band)
  if (outer && surround) {
    const [k, tall] = extreme(site, cells, sign, outer)
    if (surround.heightMeters >= Math.max(floor, 0.1 * tall) && tall > 0) {
      base = outer
      height = tall
      peak = k
      cells = tidied(footprint(site, patch, sign, outer, k, tall, Math.max(2, 0.3 * inner)), w, h, k, inner)
      shape = shapeOf(cells, w)
      inner = innerRadius(cells, w)
    } else surround = null
  }

  const own = cells.length
  const { filled, member } = withoutHoles(cells, w, h)
  const cutBy = cutOf(site, filled, member)
  // The point should be on the feature. One it only came near counts for less the further off it is.
  let off = Infinity
  for (const k of cells) {
    const r = Math.floor(k / w)
    off = Math.min(off, Math.hypot(k - r * w - col, r - row))
  }
  const nearness = off < 1 ? 1 : Math.exp(-((off / site.search) ** 2) * 3)
  const across = 2 * inner
  const broad = across * cell > BROAD_METERS && height / (across * cell) < BROAD_LEAST_MARKED
  const score = broad
    ? 0
    : ((height - floor) / (across * cell)) * nearness * Math.min(1, across / TRUSTED_CELLS_ACROSS) * (cutBy ? 0.5 : 1)
  return {
    sign,
    cells: filled,
    member,
    peak,
    base,
    // The light smoothing that keeps noise out of the outline also shaves a sharp top. What it took
    // is put back, less what noise could have added.
    height: Math.max(height, sign * (site.raw[peak] - planeAt(base, peak % w, Math.floor(peak / w))) - site.noise),
    inner,
    shape,
    openShare: 1 - own / filled.length,
    cutBy,
    surround,
    step: stepAcross(site, shape, height),
    partial: found.partial,
    score,
  }
}

/** Without the threads one or two cells wide that run off a feature along a ditch or furrow. */
function tidied(cells: Int32Array, w: number, h: number, peak: number, inner: number): Int32Array {
  if (inner < 3) return cells
  const [c0, r0, c1, r1] = boxOf(cells, w)
  const pw = c1 - c0 + 3,
    ph = r1 - r0 + 3
  const at = (k: number) => {
    const r = Math.floor(k / w)
    return (r - r0 + 1) * pw + (k - r * w) - c0 + 1
  }
  const inward = new Float32Array(pw * ph)
  for (const k of cells) {
    const r = Math.floor(k / w),
      c = k - r * w
    inward[at(k)] = 1e9
    // The window's edge is not the feature's edge.
    if (r === 0) inward[at(k) - pw] = 1e9
    if (r === h - 1) inward[at(k) + pw] = 1e9
    if (c === 0) inward[at(k) - 1] = 1e9
    if (c === w - 1) inward[at(k) + 1] = 1e9
  }
  sweepDistance(inward, pw, ph)
  const thick = 2
  const spread = new Float32Array(pw * ph).fill(1e9)
  for (let i = 0; i < inward.length; i++) if (inward[i] >= thick) spread[i] = 0
  sweepDistance(spread, pw, ph)
  const keep = new Uint8Array(w * h)
  let start = -1
  for (const k of cells)
    if (spread[at(k)] < thick) {
      keep[k] = 1
      if (start < 0 || k === peak) start = k
    }
  return start < 0 ? cells : flood(w, h, start, (k) => keep[k] === 1)
}

/** Centre, longest axis (from the spread of the cells) and extent along and across it. */
function shapeOf(cells: Int32Array, w: number): Shape {
  let sc = 0,
    sr = 0
  for (const k of cells) {
    const r = Math.floor(k / w)
    sc += k - r * w
    sr += r
  }
  const mc = sc / cells.length,
    mr = sr / cells.length
  let cc = 0,
    rr = 0,
    cr = 0
  for (const k of cells) {
    const r = Math.floor(k / w),
      dc = k - r * w - mc,
      dr = r - mr
    cc += dc * dc
    rr += dr * dr
    cr += dc * dr
  }
  const angle = 0.5 * Math.atan2(2 * cr, cc - rr)
  const ux = Math.cos(angle),
    uy = Math.sin(angle)
  let a0 = Infinity,
    a1 = -Infinity,
    b0 = Infinity,
    b1 = -Infinity
  for (const k of cells) {
    const r = Math.floor(k / w),
      dc = k - r * w - mc,
      dr = r - mr
    const a = dc * ux + dr * uy,
      b = dr * ux - dc * uy
    if (a < a0) a0 = a
    if (a > a1) a1 = a
    if (b < b0) b0 = b
    if (b > b1) b1 = b
  }
  const along = a1 - a0 + 1,
    across = b1 - b0 + 1
  // Nearly round shapes can come out longer across the axis their spread picks.
  return along >= across
    ? { centre: [mc, mr], ux, uy, length: along, width: across }
    : { centre: [mc, mr], ux: -uy, uy: ux, length: across, width: along }
}

/** A bank or ditch round the feature, by looking out in sixteen directions. */
function surroundOf(site: Site, patch: Patch, shape: Shape, sign: 1 | -1, outer: Plane, band: number) {
  const { w, z, floor } = site
  // The three greatest in each direction, averaged: one odd cell is not a bank.
  const top = new Float64Array(SECTORS * 3).fill(-Infinity)
  for (let i = 0; i < patch.out.length; i++) {
    const d = patch.out[i]
    if (d === 0 || d > band) continue
    const pr = Math.floor(i / patch.w)
    const c = i - pr * patch.w + patch.col,
      r = pr + patch.row
    const v = -sign * (z[r * w + c] - planeAt(outer, c, r))
    if (v !== v) continue
    const dc = c - shape.centre[0],
      dr = r - shape.centre[1]
    // Directions are taken on the feature squeezed to a circle, so a long one has as many sides as a round one.
    const angle = Math.atan2(
      (dr * shape.ux - dc * shape.uy) / shape.width,
      (dc * shape.ux + dr * shape.uy) / shape.length,
    )
    const s = 3 * (Math.floor(((angle + Math.PI) / (2 * Math.PI)) * SECTORS) % SECTORS)
    if (v > top[s]) {
      top[s + 2] = top[s + 1]
      top[s + 1] = top[s]
      top[s] = v
    } else if (v > top[s + 1]) {
      top[s + 2] = top[s + 1]
      top[s + 1] = v
    } else if (v > top[s + 2]) top[s + 2] = v
  }
  const sides: number[] = []
  for (let s = 0; s < SECTORS; s++) {
    const mean = (top[3 * s] + top[3 * s + 1] + top[3 * s + 2]) / 3
    if (Number.isFinite(mean)) sides.push(mean)
  }
  if (sides.length < 0.75 * SECTORS) return null
  const present = sides.filter((v) => v >= floor)
  const shareOfSides = present.length / sides.length
  if (shareOfSides < 0.55) return null
  present.sort((a, b) => a - b)
  return {
    kind: sign < 0 ? ('bank' as const) : ('ditch' as const),
    heightMeters: present[present.length >> 1],
    shareOfSides,
  }
}

/** The feature with the gaps inside it filled. */
function withoutHoles(cells: Int32Array, w: number, h: number): { filled: Int32Array; member: Uint8Array } {
  const member = new Uint8Array(w * h)
  for (const k of cells) member[k] = 1
  const [c0, r0, c1, r1] = boxOf(cells, w)
  const pw = c1 - c0 + 3,
    ph = r1 - r0 + 3
  // Everything in the box that the outside cannot reach belongs to the feature.
  const outside = flood(pw, ph, 0, (i) => {
    const r = Math.floor(i / pw) + r0 - 1,
      c = (i % pw) + c0 - 1
    return r < 0 || c < 0 || r >= h || c >= w || !member[r * w + c]
  })
  const reached = new Uint8Array(pw * ph)
  for (const i of outside) reached[i] = 1
  const filled: number[] = []
  for (let r = r0; r <= r1; r++)
    for (let c = c0; c <= c1; c++)
      if (!reached[(r - r0 + 1) * pw + c - c0 + 1]) {
        filled.push(r * w + c)
        member[r * w + c] = 1
      }
  return { filled: Int32Array.from(filled), member }
}

/** Whether a feature runs into the window's edge or into missing ground. */
function cutOf({ w, h, z }: Site, cells: Int32Array, member: Uint8Array): Candidate['cutBy'] {
  let edge = 0,
    gap = 0,
    border = 0
  for (const k of cells) {
    const r = Math.floor(k / w),
      c = k - r * w
    if (r === 0 || c === 0 || r === h - 1 || c === w - 1) {
      edge++
      border++
      continue
    }
    let missing = false,
      open = false
    for (const n of [k - 1, k + 1, k - w, k + w])
      if (!member[n]) {
        open = true
        if (z[n] !== z[n]) missing = true
      }
    if (open) border++
    if (missing) gap++
  }
  if (edge > 0) return 'window'
  // A stray missing cell or two at the edge changes nothing.
  return gap > Math.max(3, 0.05 * border) ? 'missing-ground' : null
}

/** 90th percentile of the slope over the feature and the cell and a half round it, degrees. */
function edgeSlope(site: Site, found: Candidate, tilt: Plane): number {
  const patch = patchRound(found.cells, site.w, site.h, 3)
  const elevations = new Float32Array(patch.w * patch.h)
  for (let r = 0; r < patch.h; r++)
    for (let c = 0; c < patch.w; c++) {
      const col = c + patch.col,
        row = r + patch.row
      elevations[r * patch.w + c] = site.z[row * site.w + col] + planeAt(tilt, col, row)
    }
  const { slopeDegrees } = slopeAspectGrid({
    width: patch.w,
    height: patch.h,
    elevations,
    cellSizeMeters: site.cell,
  })
  const slopes = slopeDegrees.filter((s, i) => patch.out[i] <= 1.5 && s === s).sort()
  return slopes.length ? slopes[Math.floor(0.9 * (slopes.length - 1))] : 0
}

/**
 * The height the ground gains from one side of the feature to the other, beyond what the ground's
 * own slope accounts for: near zero for a mound or hollow on level or sloping ground, most of the
 * relief for a terrace edge or bank. Null unless it is most of the feature.
 */
function stepAcross(site: Site, shape: Shape, height: number): LandformMeasurement['step'] {
  const { w, h, z, cell, floor } = site
  const { ux, uy, length, width, centre } = shape
  let best: LandformMeasurement['step'] = null
  for (const [dx, dy, across, along] of [
    [-uy, ux, width, length],
    [ux, uy, length, width],
  ]) {
    const from = across / 2 + Math.max(1.5, 0.1 * across),
      to = from + Math.max(4, 8 / cell, across / 2)
    const lanes = Math.max(1, Math.floor(0.35 * along))
    const sideOf = (side: 1 | -1) => {
      let n = 0,
        ss = 0,
        sz = 0,
        sss = 0,
        ssz = 0
      for (let lane = -lanes; lane <= lanes; lane++)
        for (let s = from; s <= to; s++) {
          const c = Math.round(centre[0] + side * s * dx - lane * dy),
            r = Math.round(centre[1] + side * s * dy + lane * dx)
          if (c < 0 || r < 0 || c >= w || r >= h) continue
          const v = z[r * w + c]
          if (v !== v) continue
          n++
          ss += side * s
          sz += v
          sss += s * s
          ssz += side * s * v
        }
      if (n < 6) return null
      const mean = ss / n
      const spread = sss / n - mean * mean
      return { at: mean, z: sz / n, slope: spread > 0 ? (ssz / n - (mean * sz) / n) / spread : 0 }
    }
    const a = sideOf(1),
      b = sideOf(-1)
    if (!a || !b) continue
    const gain = a.z - b.z - ((a.slope + b.slope) / 2) * (a.at - b.at)
    const heightMeters = Math.abs(gain)
    if (heightMeters > Math.max(1.5 * floor, 0.8 * height) && heightMeters > (best?.heightMeters ?? 0))
      best = { heightMeters, higherSideDegrees: bearing(Math.sign(gain) * dx, -Math.sign(gain) * dy) }
  }
  return best
}

/**
 * The outer outline of a filled feature as a closed ring of positions in cells: the middles of the
 * cell edges along its boundary, evened out once so it does not read as a staircase.
 */
function outlineOf(member: Uint8Array, w: number, h: number, cells: Int32Array): [number, number][] {
  const inside = (c: number, r: number) => c >= 0 && r >= 0 && c < w && r < h && member[r * w + c] === 1
  // The first cell of the topmost row has open ground to its north.
  const start = cells.reduce((a, b) => Math.min(a, b))
  // Directions: east, south, west, north; the feature is kept on the right.
  const DC = [1, 0, -1, 0],
    DR = [0, 1, 0, -1]
  // Corners are numbered from the cell's own north-west one.
  const c0 = start % w,
    r0 = Math.floor(start / w)
  let c = c0,
    r = r0,
    way = 0
  const raw: [number, number][] = []
  do {
    raw.push([c - 0.5 + DC[way] / 2, r - 0.5 + DR[way] / 2])
    c += DC[way]
    r += DR[way]
    // The two cells ahead of this corner, left and right of the way on.
    const ahead = [
      [0, -1, 0, 0],
      [0, 0, -1, 0],
      [-1, 0, -1, -1],
      [-1, -1, 0, -1],
    ][way]
    const left = inside(c + ahead[0], r + ahead[1]),
      right = inside(c + ahead[2], r + ahead[3])
    if (!right) way = (way + 1) % 4
    else if (left) way = (way + 3) % 4
  } while ((c !== c0 || r !== r0 || way !== 0) && raw.length < 4 * w * h)
  const n = raw.length
  const ringOut = raw.map(([x, y], i): [number, number] => {
    const [px, py] = raw[(i + n - 1) % n],
      [nx, ny] = raw[(i + 1) % n]
    return [(px + 2 * x + nx) / 4, (py + 2 * y + ny) / 4]
  })
  ringOut.push([...ringOut[0]])
  return ringOut
}

/** A square of the window round a position, clipped to it. */
function frame({ w, h }: Site, centre: readonly [number, number], half: number) {
  const size = Math.min(w, h, 2 * Math.ceil(half) + 1)
  const col = Math.max(0, Math.min(w - size, Math.round(centre[0] - (size - 1) / 2))),
    row = Math.max(0, Math.min(h - size, Math.round(centre[1] - (size - 1) / 2)))
  return { col, row, size }
}

function pictureOf(
  site: Site,
  at: { col: number; row: number; size: number },
  relief: (index: number, col: number, row: number) => number,
  member: Uint8Array | null,
  rangeMeters: number,
  outline: [number, number][],
): LandformPicture {
  const { w } = site
  const { col, row, size } = at
  const values = new Float32Array(size * size),
    mask = new Uint8Array(size * size)
  for (let r = 0, i = 0; r < size; r++)
    for (let c = 0; c < size; c++, i++) {
      const k = (r + row) * w + c + col
      values[i] = relief(k, c + col, r + row)
      if (member) mask[i] = member[k]
    }
  return {
    col,
    row,
    width: size,
    height: size,
    cellSizeMeters: site.cell,
    relief: values,
    mask,
    rangeMeters,
    point: [site.col - col, site.row - row],
    outline: outline.map(([c, r]) => [c - col, r - row]),
  }
}

function featurePicture(site: Site, found: Candidate, outline: [number, number][]): LandformPicture {
  const at = frame(site, found.shape.centre, Math.max(40 / site.cell, 0.85 * found.shape.length))
  return pictureOf(
    site,
    at,
    (k, c, r) => site.z[k] - planeAt(found.base, c, r),
    found.member,
    Math.max(site.floor, found.height),
    outline,
  )
}

/** With no feature: the relief round the point against a 10 m smoothing. */
function plainPicture(site: Site): LandformPicture {
  const { w, h, z, cell } = site
  const at = frame(site, [site.col, site.row], 60 / cell)
  const smooth = smoothedAt(z, w, h, Math.max(2, Math.min(10 / cell, Math.min(w, h) / 6)))
  return pictureOf(site, at, (k) => z[k] - smooth(k), null, Math.max(1, 4 * site.floor), [])
}
