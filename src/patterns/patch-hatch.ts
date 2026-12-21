/**
 * Patch hatching: the texture of a hand-hatched map drawn patch by patch. The plane is tiled with
 * irregular patches whose seams bend; inside each patch, short strokes stand on rows that arc like
 * stacked hillsides, each stroke square to its row, and the whole patch leans its own way. Where
 * two patches meet, their rows do not line up and a thin white seam is left between them. This is
 * how the northern hatch of the Rainforest to Rockies map (brand guidelines, page 8) reads: strokes
 * about 3 px apart and 8–9 px long, 1.2 px wide, bands about 10 px, a third of the area inked,
 * leaning a median 6° and up to about 27° from vertical, more often to the right.
 *
 * Every patch is generated on its own from the seed and its lattice position, and a stroke is kept
 * only by the patch that owns all of it, so any window of the field, anywhere, draws exactly the
 * strokes a larger window draws there. No DOM or network access.
 */
import {
  formatHatchNumber,
  organicHatchStrokePath,
  type HatchWindow,
  type OrganicHatchStroke,
} from './organic-hatch.js'

export type PatchHatchOptions = {
  seed: number
  /** Distance between neighbouring strokes along a row. */
  spacing: number
  /** Height of one row of strokes; a stroke fills about 85% of it. */
  bandHeight: number
  strokeWidth: number
  /** How far a patch's rows sag at its sides, as a share of the band height × 4; 0 is flat. */
  curvature: number
  /** The average width of a patch; patches are about half as tall. */
  patchSize: number
  /** The largest lean of a patch from vertical, degrees; most patches lean far less. */
  lean: number
  /** A lean every patch shares, degrees; positive leans the strokes' tops to the right. */
  leanBias: number
  /** The white gap left between patches. */
  seam: number
  /**
   * Where a seam cuts strokes, join each piece cut at its foot to the nearest piece cut at its head
   * on the other side, into one longer line: how far apart the two cut ends may be, in stroke
   * spacings. Absent, `PATCH_HATCH_DEFAULT_JOIN`; 0 leaves the pieces as they are cut. Strokes
   * whose ends touch are drawn as one whatever this says.
   */
  join?: number
}

export const PATCH_HATCH_GENERATOR = 'patch-hatch-v2'

/** Fitted to the page 8 reference at its 1536 px width. */
export const DEFAULT_PATCH_HATCH: Readonly<PatchHatchOptions> = Object.freeze({
  seed: 8,
  spacing: 3,
  bandHeight: 11,
  strokeWidth: 1.45,
  curvature: 16,
  patchSize: 300,
  lean: 30,
  leanBias: 5,
  seam: 0,
})

export const PATCH_HATCH_LIMITS = Object.freeze({
  seed: { min: 0, max: 999_999 },
  spacing: { min: 1.5, max: 12 },
  bandHeight: { min: 5, max: 40 },
  strokeWidth: { min: 0.3, max: 2.4 },
  curvature: { min: 0, max: 24 },
  patchSize: { min: 20, max: 400 },
  lean: { min: 0, max: 60 },
  leanBias: { min: -30, max: 30 },
  seam: { min: 0, max: 6 },
})

/** How far apart, in stroke spacings, two cut ends may be joined (`PatchHatchOptions.join`). */
/** The join reach when none is named (`PatchHatchOptions.join`), in stroke spacings. */
export const PATCH_HATCH_DEFAULT_JOIN = 1.5

export const PATCH_HATCH_JOIN_LIMITS = Object.freeze({ min: 0, max: 4 })

/** Most strokes one `patchHatchStrokes` call makes before it refuses the window. */
export const DEFAULT_MAX_PATCH_STROKES = 250_000

const bounded = (value: number | undefined, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback

/** Options with every value present and clamped into `PATCH_HATCH_LIMITS`. */
export function readPatchHatchOptions(input: Partial<PatchHatchOptions> = {}): PatchHatchOptions {
  const out = {} as PatchHatchOptions
  for (const key of Object.keys(PATCH_HATCH_LIMITS) as (keyof typeof PATCH_HATCH_LIMITS)[]) {
    const { min, max } = PATCH_HATCH_LIMITS[key]
    out[key] = bounded(input[key], DEFAULT_PATCH_HATCH[key], min, max)
  }
  out.seed = Math.trunc(out.seed)
  out.join = bounded(input.join, PATCH_HATCH_DEFAULT_JOIN, PATCH_HATCH_JOIN_LIMITS.min, PATCH_HATCH_JOIN_LIMITS.max)
  return out
}

function randomAt(seed: number, a: number, b: number, channel: number): number {
  let h = (seed + 0x632be5ab) ^ Math.imul(a, 0x9e3779b1) ^ Math.imul(b, 0x85ebca77)
  h ^= Math.imul(channel + 1, 0xc2b2ae3d)
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b)
  return ((h ^ (h >>> 16)) >>> 0) / 0x1_0000_0000
}

const mod = (value: number, period: number) => ((value % period) + period) % period
const smooth = (t: number) => t * t * (3 - 2 * t)

type Patch = { i: number; j: number; x: number; y: number }
type Bounds = { x0: number; y0: number; x1: number; y1: number }

/** A repeat, in whole lattice cells, for a seamless tile. */
type Period = { columns: number; rows: number }

function makeField(options: PatchHatchOptions, period?: Period) {
  const { seed, patchSize } = options
  const cellW = patchSize
  const cellH = patchSize * 0.5
  const rand = (a: number, b: number, channel: number) => randomAt(seed, a, b, channel)
  const wrapI = (i: number) => (period ? mod(i, period.columns) : i)
  const wrapJ = (j: number) => (period ? mod(j, period.rows) : j)

  // The last lattice cell each noise channel read, with its four corners: neighbouring lookups
  // mostly fall in the same cell, so its corners are hashed once (the values are the same).
  const corners = new Map<number, { ix: number; iy: number; a: number; b: number; c: number; d: number }>()
  /** Smooth value noise on a lattice `size` across, wrapping with the period when there is one. */
  function noise(x: number, y: number, size: number, channel: number) {
    const gx = x / size
    const gy = y / size
    const ix = Math.floor(gx)
    const iy = Math.floor(gy)
    const tx = smooth(gx - ix)
    const ty = smooth(gy - iy)
    let cell = corners.get(channel)
    if (!cell || cell.ix !== ix || cell.iy !== iy) {
      // With a period the lattice must divide it: the warp lattice is one patch cell.
      const wx = (i: number) => (period ? mod(i, period.columns) : i)
      const wy = (j: number) => (period ? mod(j, period.rows) : j)
      cell = {
        ix,
        iy,
        a: rand(wx(ix), wy(iy), channel),
        b: rand(wx(ix + 1), wy(iy), channel),
        c: rand(wx(ix), wy(iy + 1), channel),
        d: rand(wx(ix + 1), wy(iy + 1), channel),
      }
      corners.set(channel, cell)
    }
    const { a, b, c, d } = cell
    return 2 * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty) - 1
  }

  /** Where a point is looked up: shifted by a slow warp, so the seams between patches bend. */
  function warped(x: number, y: number): [number, number] {
    // One warp cell per patch cell, so a repeating tile wraps it exactly.
    const n1 = noise(x / cellW, y / cellH, 1, 11)
    const n2 = noise(x / cellW, y / cellH, 1, 12)
    return [x + 0.32 * cellW * n1, y + 0.32 * cellH * n2]
  }

  const sites = new Map<number, Patch>()
  function site(i: number, j: number): Patch {
    const key = i * 1_048_576 + j
    const cached = sites.get(key)
    if (cached) return cached
    if (sites.size > 50_000) sites.clear()
    const made = makeSite(i, j)
    sites.set(key, made)
    return made
  }
  function makeSite(i: number, j: number): Patch {
    const si = wrapI(i)
    const sj = wrapJ(j)
    return {
      i,
      j,
      x: (i + 0.5 + 0.7 * (rand(si, sj, 1) - 0.5) + (mod(sj, 2) ? 0.5 : 0)) * cellW,
      y: (j + 0.5 + 0.6 * (rand(si, sj, 2) - 0.5)) * cellH,
    }
  }

  /**
   * The patch owning a point and how far the point is from that patch's seam, both measured in a
   * space squeezed so patches are as wide as tall.
   */
  /**
   * The sites of the 5 × 5 round a cell that can be the nearest or second nearest to some point in
   * it, in the order they are searched. A site whose nearest approach to the cell is farther than
   * two other sites ever are cannot be either, so leaving it out changes no answer (ties included:
   * it is strictly farther).
   */
  function nearSites(ci: number, cj: number): Patch[] {
    const all: Patch[] = []
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) all.push(site(ci + di, cj + dj))
    const closest: number[] = []
    const farthest: number[] = []
    for (const p of all) {
      const x = p.x / cellW
      const y = p.y / cellH
      const nx = Math.max(ci - x, 0, x - ci - 1)
      const ny = Math.max(cj - y, 0, y - cj - 1)
      const fx = Math.max(Math.abs(x - ci), Math.abs(x - ci - 1))
      const fy = Math.max(Math.abs(y - cj), Math.abs(y - cj - 1))
      closest.push(nx * nx + ny * ny)
      farthest.push(fx * fx + fy * fy)
    }
    const sorted = [...farthest].sort((a, b) => a - b)
    // A margin far above rounding keeps a site whose distances differ only in the last bits.
    const limit = sorted[1] + 1e-6
    return all.filter((_, k) => closest[k] <= limit)
  }
  // The sites round the last cell asked about: most lookups fall in the same cell as the one before.
  let near: Patch[] = []
  let nearI = NaN
  let nearJ = NaN
  function owner(x: number, y: number): { patch: Patch; seam: number } {
    const [wx, wy] = warped(x, y)
    const ci = Math.floor(wx / cellW)
    const cj = Math.floor(wy / cellH)
    if (ci !== nearI || cj !== nearJ) {
      near = nearSites(ci, cj)
      nearI = ci
      nearJ = cj
    }
    let best: Patch | null = null
    let second: Patch | null = null
    let d1 = Infinity
    let d2 = Infinity
    for (let k = 0; k < near.length; k++) {
      const s = near[k]
      const dx = (wx - s.x) / cellW
      const dy = (wy - s.y) / cellH
      const d = dx * dx + dy * dy
      if (d < d1) {
        d2 = d1
        second = best
        d1 = d
        best = s
      } else if (d < d2) {
        d2 = d
        second = s
      }
    }
    // Distance to the bisector between the two nearest sites, back in point units.
    const sx = (second!.x - best!.x) / cellW
    const sy = (second!.y - best!.y) / cellH
    const gap = (d2 - d1) / (2 * Math.hypot(sx, sy))
    return { patch: best!, seam: gap * Math.min(cellW, cellH) }
  }

  /**
   * Every stroke a patch owns, in field coordinates. Its rows are stacked ribbons: one smooth
   * displacement shared by all of them, so neighbouring rows wave together and never cross. Each
   * stroke spans its band from one ribbon edge to the next, square to the ribbon, so it leans
   * where the ribbon slopes.
   */
  function patchStrokes(patch: Patch, emit: (stroke: OrganicHatchStroke) => void, bounds?: Bounds) {
    const si = wrapI(patch.i)
    const sj = wrapJ(patch.j)
    const r = (channel: number) => rand(si, sj, channel)
    // Neighbouring patches lean alike (a slow field) with their own variation: mostly small
    // leans, a few strong ones, biased one way, the reference's spread.
    let drift = 0
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++)
        drift += (di || dj ? 1 : 2) * (2 * rand(wrapI(patch.i + di), wrapJ(patch.j + dj), 13) - 1)
    drift = Math.max(-1, Math.min(1, (drift / 10) * 2.4))
    const u = 2 * r(3) - 1
    const lean =
      ((options.leanBias + options.lean * (0.55 * drift * Math.abs(drift) + 0.45 * u * u * u)) * Math.PI) / 180
    const cos = Math.cos(lean)
    const sin = Math.sin(lean)
    const band = options.bandHeight * (0.88 + 0.24 * r(4))
    const scale = band / 10
    const half = cellW * 0.9
    const sag = (r(5) < 0.75 ? 1 : -1) * options.curvature * 0.6 * (0.3 + 0.7 * r(6)) * scale
    const centre = (r(7) - 0.5) * cellW * 0.6
    const phase = r(8) * band
    // The ribbons' wave: every 45–75 units across, by about the curvature, changing slowly
    // down the patch so the rows stay roughly parallel.
    const amplitude = options.curvature * (0.5 + r(9)) * scale
    const across = 34 * (0.8 + 0.5 * r(10)) * scale
    // Slow down the stack, so a band never stretches or squeezes by more than about a fifth.
    const down = 120 * (0.8 + 0.5 * r(11)) * scale
    const lattice = (a: number, b: number) => rand(si * 977 + a, sj * 983 + b, 300)
    let cellI = NaN,
      cellJ = NaN,
      ca = 0,
      cb = 0,
      cc = 0,
      cd = 0
    const displacement = (pu: number, pv: number) => {
      const gx = pu / across + 64
      const gy = pv / down + 64
      const ix = Math.floor(gx)
      const iy = Math.floor(gy)
      const tx = smooth(gx - ix)
      const ty = smooth(gy - iy)
      // Neighbouring points mostly share the lattice cell before: hash its corners once.
      if (ix !== cellI || iy !== cellJ) {
        cellI = ix
        cellJ = iy
        ca = lattice(ix, iy)
        cb = lattice(ix + 1, iy)
        cc = lattice(ix, iy + 1)
        cd = lattice(ix + 1, iy + 1)
      }
      const a = ca,
        b = cb,
        c = cc,
        d = cd
      const wave = 2 * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty) - 1
      return amplitude * wave + sag * ((pu - centre) / half) ** 2
    }
    /** A point of the ribbons: across `pu`, `pv` down the undisplaced stack. */
    const ribbon = (pu: number, pv: number) => pv + displacement(pu, pv)
    const safeWidth = Math.min(options.strokeWidth, options.spacing * 0.6)
    // A patch can stretch 1.5 cells from its site once warped; rotated, either extent can lie
    // across the rows, so both reaches cover the larger.
    const reachU = cellW * 1.6 + cellH * Math.abs(sin)
    const reachV = cellH * 1.6 + cellW * Math.abs(sin) + Math.abs(sag) + amplitude
    const firstRow = Math.floor((-reachV - phase) / band)
    const lastRow = Math.ceil((reachV - phase) / band)
    const toWorld = (pu: number, py: number) => ({
      x: patch.x + pu * cos - py * sin,
      y: patch.y + pu * sin + py * cos,
    })
    // Rows are independent, so those that cannot reach the window are not walked. A row's strokes
    // lie within the wave, the sag and a band of its level, across the rotated window.
    let vMin = -Infinity
    let vMax = Infinity
    if (bounds) {
      const corners = [
        [bounds.x0, bounds.y0],
        [bounds.x1, bounds.y0],
        [bounds.x0, bounds.y1],
        [bounds.x1, bounds.y1],
      ].map(([x, y]) => -(x - patch.x) * sin + (y - patch.y) * cos)
      const slack = amplitude + Math.abs(sag) * 4 + band * 2
      vMin = Math.min(...corners) - slack
      vMax = Math.max(...corners) + slack
    }
    const pad = band * 2
    for (let row = firstRow; row <= lastRow; row++) {
      const level = phase + row * band
      if (level < vMin || level > vMax) continue
      let column = 0
      let pu = -reachU + rand(si * 31 + 7, sj * 37 + mod(row, 997), 40) * options.spacing
      while (pu < reachU) {
        const rc = (channel: number) => rand(si * 4099 + column, sj * 4111 + row, channel)
        const middle = level + band / 2
        // Most of the rows a patch walks lie in its neighbours: a stroke whose anchor sits deep
        // inside another patch cannot reach this one, so skip it before drawing it.
        const anchor = toWorld(pu, ribbon(pu, middle))
        const outside =
          bounds &&
          (anchor.x < bounds.x0 - pad ||
            anchor.x > bounds.x1 + pad ||
            anchor.y < bounds.y0 - pad ||
            anchor.y > bounds.y1 + pad)
        const found = outside ? null : owner(anchor.x, anchor.y)
        if (!found) {
          pu +=
            (options.spacing * (0.82 + 0.36 * rc(5))) /
            Math.hypot(ribbon(pu + 0.5, middle) - ribbon(pu - 0.5, middle), 1)
          column++
          continue
        }
        if ((found.patch.i !== patch.i || found.patch.j !== patch.j) && found.seam > band) {
          pu +=
            (options.spacing * (0.82 + 0.36 * rc(5))) /
            Math.hypot(ribbon(pu + 0.5, middle) - ribbon(pu - 0.5, middle), 1)
          column++
          continue
        }
        const slope = (ribbon(pu + 0.5, middle) - ribbon(pu - 0.5, middle)) / 1
        const norm = Math.hypot(slope, 1)
        const top = band * (0.09 + 0.08 * rc(1))
        const bottom = band * (0.78 + 0.09 * rc(2))
        const bend = (rc(3) - 0.5) * band * BEND
        // Down the band from one ribbon edge towards the next, stepping across against the
        // slope so the stroke stands square to the ribbon.
        const at = (t: number) => {
          const pv = level + top + (bottom - top) * t
          const shift = (-slope * (pv - middle)) / (norm * norm) + bend * 4 * t * (1 - t)
          const x = pu + shift
          return toWorld(x, ribbon(x, pv))
        }
        const start = at(0)
        const p1 = at(1 / 3)
        const p2 = at(2 / 3)
        const end = at(1)
        const c1 = {
          x: (54 * p1.x - 27 * p2.x - 15 * start.x + 6 * end.x) / 18,
          y: (54 * p1.y - 27 * p2.y - 15 * start.y + 6 * end.y) / 18,
        }
        const c2 = {
          x: (54 * p2.x - 27 * p1.x + 6 * start.x - 15 * end.x) / 18,
          y: (54 * p2.y - 27 * p1.y + 6 * start.y - 15 * end.y) / 18,
        }
        emit({ start, c1, c2, end, width: safeWidth * (0.8 + 0.4 * rc(4)) })
        pu += (options.spacing * (0.82 + 0.36 * rc(5))) / norm
        column++
      }
    }
  }
  /**
   * The part of a stroke `patch` keeps: its longest run in the patch and clear of the seam, as its
   * own cubic, or null when too little is left. Strokes are cut at the seam, as a hand cuts them,
   * not dropped whole.
   */
  function clipped(patch: Patch, stroke: OrganicHatchStroke): OrganicHatchStroke | null {
    return clippedPiece(patch, stroke)?.stroke ?? null
  }
  /** `clipped`, saying which of the kept piece's ends the seam cut. */
  function clippedPiece(patch: Patch, stroke: OrganicHatchStroke, keepShort = false): Piece | null {
    const whole = { stroke, patch, cutStart: false, cutEnd: false }
    const margin = options.seam > 0 ? options.seam / 2 + stroke.width / 2 : 0
    const inside = (t: number) => {
      const p = cubicAt(stroke, t)
      const found = owner(p.x, p.y)
      return found.patch.i === patch.i && found.patch.j === patch.j && found.seam >= margin
    }
    // Most strokes lie wholly in one patch: both ends and the middle inside, well clear of a seam.
    const ends = [0, 0.5, 1].map((t) => {
      const p = cubicAt(stroke, t)
      return owner(p.x, p.y)
    })
    const length = Math.hypot(stroke.end.x - stroke.start.x, stroke.end.y - stroke.start.y)
    const mine = ends.map((found) => found.patch.i === patch.i && found.patch.j === patch.j)
    if (mine.every(Boolean) && ends.every((found) => found.seam >= margin + length / 2)) return whole
    if (!mine.some(Boolean) && ends.every((found) => found.seam > length)) return null
    // The longest run of samples inside the patch, wherever it falls: a seam across a band
    // leaves each patch the part of the stroke on its side.
    const samples = 2 * CLIP_STEPS
    let t0 = 0
    let t1 = -1
    let runStart = -1
    for (let k = 0; k <= samples; k++) {
      if (inside(k / samples)) {
        if (runStart < 0) runStart = k
        if ((k - runStart) / samples > t1 - t0) {
          t0 = runStart / samples
          t1 = k / samples
        }
      } else runStart = -1
    }
    const short = t1 - t0 < MIN_KEPT
    if (short && (!keepShort || t1 - t0 < MIN_JOINED)) return null
    if (t0 === 0 && t1 === 1) return whole
    return {
      stroke: { ...subCubic(stroke, t0, t1), width: stroke.width },
      patch,
      cutStart: t0 > 0,
      cutEnd: t1 < 1,
      ...(short ? { short } : {}),
    }
  }

  return { cellW, cellH, site, owner, patchStrokes, clipped, clippedPiece }
}

/** About how many strokes a window holds. */
export function estimatePatchHatchStrokes(window: HatchWindow, input: Partial<PatchHatchOptions> = {}): number {
  const options = readPatchHatchOptions(input)
  if (!(window.width > 0) || !(window.height > 0)) return 0
  return Math.ceil(((window.width + 2) * (window.height + 2)) / (options.bandHeight * options.spacing))
}

/** Samples each half of a stroke is tested at, for clipping it at a seam. */
const CLIP_STEPS = 6
/** The least share of a stroke worth keeping after clipping. */
const MIN_KEPT = 0.25
/** The least share of a stroke kept when it joins a piece across the seam; alone, it is left out. */
const MIN_JOINED = 0.1
/** How much a stroke's middle may sway from straight, as a share of its band (`patch-hatch-v2`). */
const BEND = 0.06
/** Ends touch when their caps come this close, as a share of the two half widths. */
const CONNECT_CONTACT = 1.15
/** Joined pieces run on within this angle of each other, so a join never makes a hook. */
const JOIN_MAX_TURN_COS = Math.cos((35 * Math.PI) / 180)
/** How far to the side of each other two joined ends may lie, in stroke spacings. */
const JOIN_MAX_SIDESTEP = 0.6
/** The longest line a join makes, in band heights: a stroke is about 0.75 of one. */
const JOIN_MAX_LENGTH = 1.2

type Point = { x: number; y: number }
/** A stroke as a patch keeps it, and whether the seam cut its head (`start`) or foot (`end`). */
type Piece = { stroke: OrganicHatchStroke; patch: Patch; cutStart: boolean; cutEnd: boolean; short?: boolean }

/**
 * The pieces with every foot cut at a seam joined to a head cut on the other side, into one line.
 * A foot and a head are joined when each is the other's nearest within `reach` that it may join:
 * in another patch, the two pieces running on within 35° of each other, their ends no more than
 * `JOIN_MAX_SIDESTEP` spacings to the side, and the line no longer than `JOIN_MAX_LENGTH` bands.
 * A piece cut at both ends can join at both, so a line may run through a narrow patch. A piece too
 * short to keep alone (`short`) is drawn only when it joins. Each decision reads only the cut ends
 * within `reach` of the two, so a window draws the joins a larger window draws there, given the
 * pieces within twice the reach and a stroke's length of it.
 */
function joinAcrossSeams(
  pieces: readonly Piece[],
  { reach, spacing, bandHeight }: { reach: number; spacing: number; bandHeight: number },
): OrganicHatchStroke[] {
  type End = { piece: number; at: Point; far: Point; dir: Point; patch: Patch }
  const unit = (x: number, y: number): Point => {
    const length = Math.hypot(x, y) || 1
    return { x: x / length, y: y / length }
  }
  const heads: End[] = []
  const feet: End[] = []
  pieces.forEach(({ stroke: s, patch, cutStart, cutEnd }, piece) => {
    const along = unit(s.end.x - s.start.x, s.end.y - s.start.y)
    if (cutStart) heads.push({ piece, at: s.start, far: s.end, dir: along, patch })
    if (cutEnd) feet.push({ piece, at: s.end, far: s.start, dir: along, patch })
  })
  const cellKey = (x: number, y: number) => `${Math.floor(x / reach)},${Math.floor(y / reach)}`
  const index = (ends: End[]) => {
    const grid = new Map<string, number[]>()
    ends.forEach((end, k) => {
      const key = cellKey(end.at.x, end.at.y)
      const list = grid.get(key)
      if (list) list.push(k)
      else grid.set(key, [k])
    })
    return grid
  }
  const nearest = (from: End, ends: End[], grid: Map<string, number[]>): number => {
    const cx = Math.floor(from.at.x / reach)
    const cy = Math.floor(from.at.y / reach)
    let best = -1
    let bestDistance = reach * reach
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const k of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const end = ends[k]
          if (end.patch.i === from.patch.i && end.patch.j === from.patch.j) continue
          // The two pieces must run on nearly the same way, end to end, into one short line.
          if (end.dir.x * from.dir.x + end.dir.y * from.dir.y < JOIN_MAX_TURN_COS) continue
          if (Math.hypot(end.far.x - from.far.x, end.far.y - from.far.y) > JOIN_MAX_LENGTH * bandHeight) continue
          const way = unit(end.dir.x + from.dir.x, end.dir.y + from.dir.y)
          const gx = end.at.x - from.at.x
          const gy = end.at.y - from.at.y
          if (Math.abs(gx * way.y - gy * way.x) > JOIN_MAX_SIDESTEP * spacing) continue
          const d = gx * gx + gy * gy
          if (d < bestDistance || (d === bestDistance && best >= 0 && k < best)) {
            bestDistance = d
            best = k
          }
        }
    return best
  }
  const headGrid = index(heads)
  const footGrid = index(feet)
  const next = new Map<number, number>()
  const previous = new Set<number>()
  feet.forEach((foot) => {
    const h = nearest(foot, heads, headGrid)
    if (h < 0) return
    const back = nearest(heads[h], feet, footGrid)
    if (back < 0 || feet[back] !== foot) return
    next.set(foot.piece, heads[h].piece)
    previous.add(heads[h].piece)
  })
  const out: OrganicHatchStroke[] = []
  const done = new Set<number>()
  const follow = (first: number) => {
    const chain = [first]
    done.add(first)
    const head = pieces[first].stroke.start
    // A line through a narrow patch stops where it would pass the longest join; the rest starts its own.
    for (let at = next.get(first); at !== undefined && !done.has(at); at = next.get(at)) {
      const { end } = pieces[at].stroke
      if (Math.hypot(end.x - head.x, end.y - head.y) > JOIN_MAX_LENGTH * bandHeight) break
      chain.push(at)
      done.add(at)
    }
    if (chain.length > 1) out.push(joinedStroke(chain.map((k) => pieces[k].stroke)))
    else if (!pieces[first].short) out.push(pieces[first].stroke)
  }
  pieces.forEach((_, k) => {
    if (!previous.has(k)) follow(k)
  })
  // A loop has no first piece; none can form, as every piece runs down its band, but never drop one.
  pieces.forEach((_, k) => {
    if (!done.has(k)) follow(k)
  })
  return out
}

/** Pieces joined end to end as one cubic: through their line, each join at the cut ends' middle. */
function joinedStroke(chain: readonly OrganicHatchStroke[]): OrganicHatchStroke {
  const points: Point[] = []
  chain.forEach((piece, k) => {
    for (let step = 0; step <= 4; step++) {
      const t = step / 4
      if (k > 0 && step === 0) {
        const last = points[points.length - 1]
        points[points.length - 1] = { x: (last.x + piece.start.x) / 2, y: (last.y + piece.start.y) / 2 }
        continue
      }
      points.push(cubicAt(piece, t))
    }
  })
  const lengths = [0]
  for (let k = 1; k < points.length; k++)
    lengths.push(lengths[k - 1] + Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y))
  const total = lengths[lengths.length - 1]
  const at = (share: number): Point => {
    const target = share * total
    let k = 1
    while (k < lengths.length - 1 && lengths[k] < target) k++
    const span = lengths[k] - lengths[k - 1] || 1
    const t = (target - lengths[k - 1]) / span
    return {
      x: points[k - 1].x + (points[k].x - points[k - 1].x) * t,
      y: points[k - 1].y + (points[k].y - points[k - 1].y) * t,
    }
  }
  const start = points[0]
  const end = points[points.length - 1]
  const p1 = at(1 / 3)
  const p2 = at(2 / 3)
  // The widest piece's width, so a line never thins where it is joined.
  const width = Math.max(...chain.map((piece) => piece.width))
  return {
    start,
    c1: {
      x: (54 * p1.x - 27 * p2.x - 15 * start.x + 6 * end.x) / 18,
      y: (54 * p1.y - 27 * p2.y - 15 * start.y + 6 * end.y) / 18,
    },
    c2: {
      x: (54 * p2.x - 27 * p1.x + 6 * start.x - 15 * end.x) / 18,
      y: (54 * p2.y - 27 * p1.y + 6 * start.y - 15 * end.y) / 18,
    },
    end,
    width,
  }
}

function cubicAt({ start: a, c1: b, c2: c, end: d }: OrganicHatchStroke, t: number): Point {
  const u = 1 - t
  const w0 = u * u * u,
    w1 = 3 * u * u * t,
    w2 = 3 * u * t * t,
    w3 = t * t * t
  return { x: w0 * a.x + w1 * b.x + w2 * c.x + w3 * d.x, y: w0 * a.y + w1 * b.y + w2 * c.y + w3 * d.y }
}
/** The piece of a cubic between t0 and t1, as a cubic (de Casteljau). */
function subCubic(stroke: OrganicHatchStroke, t0: number, t1: number) {
  const lerp = (p: Point, q: Point, t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t })
  const split = (a: Point, b: Point, c: Point, d: Point, t: number) => {
    const ab = lerp(a, b, t),
      bc = lerp(b, c, t),
      cd = lerp(c, d, t)
    const abc = lerp(ab, bc, t),
      bcd = lerp(bc, cd, t)
    const m = lerp(abc, bcd, t)
    return { left: [a, ab, abc, m], right: [m, bcd, cd, d] }
  }
  const tail = split(stroke.start, stroke.c1, stroke.c2, stroke.end, t0).right
  const piece = split(tail[0], tail[1], tail[2], tail[3], t0 < 1 ? (t1 - t0) / (1 - t0) : 0).left
  return { start: piece[0], c1: piece[1], c2: piece[2], end: piece[3] }
}

/**
 * Strokes whose ends touch, drawn as one: two heads that touch make an arch (Λ), two feet a cup
 * (V), a foot and a head a line that runs on, each fitted as one curve through both. Ends touch
 * when their round caps overlap (`CONNECT_CONTACT` of the two widths). Each stroke joins at most
 * one other, the one whose end is nearest its own, and only when that stroke's nearest is it in
 * turn, so every decision reads only the ends within a stroke width of the two: a window draws the
 * connections a larger window draws there.
 */
function connectTouching(strokes: readonly OrganicHatchStroke[]): OrganicHatchStroke[] {
  const ends = strokes.flatMap((stroke, index) => [
    { index, at: stroke.start, foot: false },
    { index, at: stroke.end, foot: true },
  ])
  const widest = strokes.reduce((most, stroke) => Math.max(most, stroke.width), 0)
  const cell = Math.max(widest * CONNECT_CONTACT, 1e-6)
  const grid = new Map<string, number[]>()
  const keyOf = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`
  ends.forEach((end, k) => {
    const key = keyOf(end.at.x, end.at.y)
    const list = grid.get(key)
    if (list) list.push(k)
    else grid.set(key, [k])
  })
  // Each stroke's nearest touching end of another stroke, from either of its own ends.
  const best = strokes.map(() => ({ distance: Infinity, own: -1, other: -1 }))
  ends.forEach((end, k) => {
    const cx = Math.floor(end.at.x / cell)
    const cy = Math.floor(end.at.y / cell)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const m of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const near = ends[m]
          if (near.index === end.index) continue
          const distance = Math.hypot(near.at.x - end.at.x, near.at.y - end.at.y)
          const contact = ((strokes[end.index].width + strokes[near.index].width) / 2) * CONNECT_CONTACT
          if (distance > contact || distance >= best[end.index].distance) continue
          best[end.index] = { distance, own: k, other: m }
        }
  })
  const reversed = (stroke: OrganicHatchStroke): OrganicHatchStroke => ({
    start: stroke.end,
    c1: stroke.c2,
    c2: stroke.c1,
    end: stroke.start,
    width: stroke.width,
  })
  const out: OrganicHatchStroke[] = []
  strokes.forEach((stroke, index) => {
    const mine = best[index]
    if (mine.other < 0) {
      out.push(stroke)
      return
    }
    const partner = ends[mine.other].index
    const theirs = best[partner]
    if (theirs.other !== mine.own || theirs.own !== mine.other) {
      out.push(stroke)
      return
    }
    // A mutual pair: drawn once, by the stroke listed first.
    if (partner < index) return
    // This stroke runs into the touching end, the partner runs out of it.
    const into = ends[mine.own].foot ? stroke : reversed(stroke)
    const outOf = ends[mine.other].foot ? reversed(strokes[partner]) : strokes[partner]
    out.push(joinedStroke([into, outOf]))
  })
  return out
}

const meets = (stroke: OrganicHatchStroke, x0: number, y0: number, x1: number, y1: number) => {
  const half = stroke.width / 2
  const xs = [stroke.start.x, stroke.c1.x, stroke.c2.x, stroke.end.x]
  const ys = [stroke.start.y, stroke.c1.y, stroke.c2.y, stroke.end.y]
  return (
    Math.max(...xs) + half >= x0 &&
    Math.min(...xs) - half <= x1 &&
    Math.max(...ys) + half >= y0 &&
    Math.min(...ys) - half <= y1
  )
}

/**
 * The strokes of the patch field meeting `window`, in field coordinates. Exactly the spacing asked
 * for, whatever the window; a window estimated past `maxStrokes` is refused with a RangeError.
 */
export function patchHatchStrokes(
  window: HatchWindow,
  input: Partial<PatchHatchOptions> = {},
  { maxStrokes = DEFAULT_MAX_PATCH_STROKES }: { maxStrokes?: number } = {},
): { strokes: OrganicHatchStroke[]; options: PatchHatchOptions } {
  const options = readPatchHatchOptions(input)
  if (
    ![window.x, window.y, window.width, window.height].every(Number.isFinite) ||
    window.width <= 0 ||
    window.height <= 0
  )
    return { strokes: [], options }
  const estimate = estimatePatchHatchStrokes(window, options)
  if (estimate > maxStrokes)
    throw new RangeError(
      `This hatch window holds about ${estimate} strokes, over the limit of ${maxStrokes}. Split the window or widen the spacing.`,
    )
  const field = makeField(options)
  const x0 = window.x
  const y0 = window.y
  const x1 = window.x + window.width
  const y1 = window.y + window.height
  const strokes: OrganicHatchStroke[] = []
  // A patch reaches about 1.5 cells from its lattice cell once jittered and warped.
  const i0 = Math.floor(x0 / field.cellW) - 2
  const i1 = Math.floor(x1 / field.cellW) + 2
  const j0 = Math.floor(y0 / field.cellH) - 2
  const j1 = Math.floor(y1 / field.cellH) + 2
  // Joins and touching ends read the strokes round each one, so the pieces are made past the
  // window by twice the reach and two strokes' length, joined, connected, then kept where they
  // meet the window.
  const reach = (options.join ?? 0) * options.spacing
  const margin = 2 * reach + 4 * options.bandHeight
  const wide = { x0: x0 - margin, y0: y0 - margin, x1: x1 + margin, y1: y1 + margin }
  const pieces: Piece[] = []
  for (let j = j0 - 2; j <= j1 + 2; j++)
    for (let i = i0 - 2; i <= i1 + 2; i++) {
      const patch = field.site(i, j)
      field.patchStrokes(
        patch,
        (stroke) => {
          if (!meets(stroke, wide.x0, wide.y0, wide.x1, wide.y1)) return
          const kept = field.clippedPiece(patch, stroke, reach > 0)
          if (kept) pieces.push(kept)
        },
        wide,
      )
    }
  for (const stroke of connectTouching(joinPieces(pieces, options)))
    if (meets(stroke, x0, y0, x1, y1)) strokes.push(stroke)
  return { strokes, options }
}

/** The pieces joined across seams when `join` asks for it, else as they are. */
function joinPieces(pieces: readonly Piece[], options: PatchHatchOptions): OrganicHatchStroke[] {
  if (!options.join) return pieces.filter((piece) => !piece.short).map((piece) => piece.stroke)
  return joinAcrossSeams(pieces, {
    reach: options.join * options.spacing,
    spacing: options.spacing,
    bandHeight: options.bandHeight,
  })
}

/**
 * Strokes for a tile that repeats every `columns` × `rows` patch cells, as `patchHatchStrokes`
 * draws the open field: the patch lattice and its warp wrap, so nothing is blended. Each stroke is
 * listed once, by where its middle falls; draw it shifted by ± the tile size as well to wrap it.
 */
export function patchHatchTileStrokes(
  input: Partial<PatchHatchOptions>,
  { columns, rows }: Period,
): { strokes: OrganicHatchStroke[]; width: number; height: number } {
  const options = readPatchHatchOptions(input)
  const period = {
    columns: Math.max(2, Math.round(columns)),
    rows: Math.max(2, Math.round(rows) + (Math.round(rows) % 2)),
  }
  const field = makeField(options, period)
  const width = period.columns * field.cellW
  const height = period.rows * field.cellH
  const strokes: OrganicHatchStroke[] = []
  const listed = (stroke: OrganicHatchStroke) => {
    const mx = (stroke.start.x + stroke.end.x) / 2
    const my = (stroke.start.y + stroke.end.y) / 2
    return mx >= 0 && mx < width && my >= 0 && my < height
  }
  // Every piece round the tile is joined and connected first, then each line listed by its own
  // middle.
  const pieces: Piece[] = []
  for (let j = -2; j <= period.rows + 1; j++)
    for (let i = -2; i <= period.columns + 1; i++) {
      const patch = field.site(i, j)
      field.patchStrokes(patch, (stroke) => {
        const kept = field.clippedPiece(patch, stroke, Boolean(options.join))
        if (kept) pieces.push(kept)
      })
    }
  for (const stroke of connectTouching(joinPieces(pieces, options))) if (listed(stroke)) strokes.push(stroke)
  return { strokes, width, height }
}

/**
 * The patch field over a `width` × `height` artboard as one colour-inheriting SVG group of
 * individually editable strokes, origin (0,0), for the caller to clip. Records its generator, seed
 * and stroke count. Its density is always the asked spacing; past `maxStrokes` it throws.
 */
export function patchHatchSvgGroup(
  width: number,
  height: number,
  input: Partial<PatchHatchOptions> = {},
  { keep, ...limits }: { maxStrokes?: number; keep?: (stroke: OrganicHatchStroke) => boolean } = {},
): string {
  const options = readPatchHatchOptions(input)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    return `<g data-generator="${PATCH_HATCH_GENERATOR}" data-stroke-count="0"/>`
  const all = patchHatchStrokes({ x: 0, y: 0, width, height }, options, limits).strokes
  const strokes = keep ? all.filter(keep) : all
  const n = formatHatchNumber
  const paths = strokes.map(
    (stroke) => `<path d="${organicHatchStrokePath(stroke)}" stroke-width="${n(stroke.width)}"/>`,
  )
  return (
    `<g data-generator="${PATCH_HATCH_GENERATOR}" data-seed="${options.seed}" data-stroke-count="${paths.length}" ` +
    `data-spacing="${n(options.spacing)}" data-patch-size="${n(options.patchSize)}" ` +
    `fill="none" stroke="currentColor" stroke-linecap="round">\n${paths.join('\n')}\n</g>`
  )
}
