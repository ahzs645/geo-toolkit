/**
 * Terrain analysis from a grid of elevations: slope, aspect, sun illumination with cast shadows,
 * and the RGBA overlays and legends built on them (slope-angle classes, aspect wheel, elevation
 * band, flat ground, a combined elevation + slope + aspect filter, and a shadow overlay).
 *
 * Pure maths over typed arrays: no DOM, no MapLibre, no Node APIs, so it runs in a web worker
 * or a MapLibre protocol handler that turns DEM tiles into raster tiles, and in the phone app.
 * Every grid is row-major with row 0 on the north edge and column 0 on the west edge. Angles are
 * degrees; azimuths and aspects are clockwise from true north (0 = N, 90 = E).
 */

import { sunPosition } from '../calculations/astronomy.js'
import { EARTH_CIRCUMFERENCE_METERS, mercatorToLngLat } from './terrain.js'

const RAD = Math.PI / 180

export type AspectSector = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW'

/** The eight aspect sectors, clockwise from north. */
export const ASPECT_SECTORS: readonly AspectSector[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

/** Plain names for legends. */
export const ASPECT_SECTOR_NAMES: Readonly<Record<AspectSector, string>> = {
  N: 'North',
  NE: 'Northeast',
  E: 'East',
  SE: 'Southeast',
  S: 'South',
  SW: 'Southwest',
  W: 'West',
  NW: 'Northwest',
}

export interface TerrainRaster {
  width: number
  height: number
  /** Row-major, row 0 = north edge, metres; NaN = missing. */
  elevations: ArrayLike<number>
  /** Ground size of one cell, or `[x, y]` when the cells are not square. */
  cellSizeMeters: number | readonly [x: number, y: number]
}

/** Below this slope (degrees) a cell has no meaningful aspect, which is reported as NaN. */
export const FLAT_ASPECT_SLOPE_DEGREES = 0.5

/** Part of a raster, in cells. */
export interface TerrainRasterCrop {
  col: number
  row: number
  width: number
  height: number
}

/** The crop asked for, or the whole raster. */
function cropOf({ width, height }: TerrainRaster, crop?: TerrainRasterCrop): TerrainRasterCrop {
  if (!crop) return { col: 0, row: 0, width, height }
  const { col, row } = crop
  const whole = [col, row, crop.width, crop.height].every((value) => Number.isInteger(value) && value >= 0)
  if (!whole || col + crop.width > width || row + crop.height > height)
    throw new Error(`Terrain crop ${crop.width}×${crop.height} at ${col},${row} is not inside ${width}×${height}`)
  return crop
}

function cellSizes(raster: TerrainRaster): [x: number, y: number] {
  const size = raster.cellSizeMeters
  const [x, y] = typeof size === 'number' ? [size, size] : size
  if (!(x > 0) || !(y > 0)) throw new Error(`Terrain cell size must be positive, got ${String(size)}`)
  return [x, y]
}

function checkRaster(raster: TerrainRaster) {
  const { width, height, elevations } = raster
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0)
    throw new Error(`Terrain raster size must be whole cells, got ${width}×${height}`)
  if (elevations.length < width * height)
    throw new Error(`Terrain raster needs ${width * height} elevations, got ${elevations.length}`)
}

/**
 * Rate of change between two neighbours over `span` metres: central where both exist, one-sided
 * (against the centre) where only one does, NaN where neither does.
 */
function difference(before: number, after: number, centre: number, span: number): number {
  const hasBefore = Number.isFinite(before),
    hasAfter = Number.isFinite(after)
  if (hasBefore && hasAfter) return (after - before) / (2 * span)
  if (hasAfter) return (after - centre) / span
  if (hasBefore) return (centre - before) / span
  return NaN
}

/**
 * Visits every cell of `area` (default the whole raster) with its gradient: `dzdx` metres of rise
 * per metre east, `dzdy` per metre north. Missing cells, and cells with no neighbour on an axis,
 * are visited with NaN.
 */
function forEachGradient(
  raster: TerrainRaster,
  visit: (index: number, dzdx: number, dzdy: number) => void,
  area = cropOf(raster),
) {
  const { width, height, elevations: z } = raster
  const [cx, cy] = cellSizes(raster)
  const nan = NaN
  for (let row = area.row; row < area.row + area.height; row++) {
    const rowStart = row * width
    for (let col = area.col; col < area.col + area.width; col++) {
      const index = rowStart + col,
        centre = z[index]
      if (!Number.isFinite(centre)) {
        visit(index, nan, nan)
        continue
      }
      const west = col > 0 ? z[index - 1] : nan,
        east = col < width - 1 ? z[index + 1] : nan
      // Row 0 is the north edge, so north is the row above.
      const south = row < height - 1 ? z[index + width] : nan,
        north = row > 0 ? z[index - width] : nan
      visit(index, difference(west, east, centre, cx), difference(south, north, centre, cy))
    }
  }
}

/**
 * Horn's gradient (1981) from the eight cells around each one, the method of ArcGIS's Slope and
 * Aspect tools, GDAL and terra. A missing neighbour is left out and its side reweighted while at
 * least seven of the eight are known, as ArcGIS documents; so the grid's outer cells have none.
 */
function forEachHornGradient(raster: TerrainRaster, visit: (index: number, dzdx: number, dzdy: number) => void) {
  const { width, height, elevations: z } = raster
  const [cx, cy] = cellSizes(raster)
  const side = (a: number, b: number, c: number) => {
    let sum = 0,
      weight = 0
    for (const [value, times] of [
      [a, 1],
      [b, 2],
      [c, 1],
    ])
      if (Number.isFinite(value)) {
        sum += times * value
        weight += times
      }
    return sum / weight
  }
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const i = row * width + col
      if (row === 0 || col === 0 || row === height - 1 || col === width - 1 || !Number.isFinite(z[i])) {
        visit(i, NaN, NaN)
        continue
      }
      const nw = z[i - width - 1],
        n = z[i - width],
        ne = z[i - width + 1],
        w = z[i - 1],
        e = z[i + 1],
        sw = z[i + width - 1],
        s = z[i + width],
        se = z[i + width + 1]
      let known = 0
      for (const v of [nw, n, ne, w, e, sw, s, se]) if (Number.isFinite(v)) known++
      if (known < 7) visit(i, NaN, NaN)
      else visit(i, (side(ne, e, se) - side(nw, w, sw)) / (2 * cx), (side(nw, n, ne) - side(sw, s, se)) / (2 * cy))
    }
}

export interface SlopeAspectOptions {
  /**
   * `neighbours` (the default) reads the four cells beside each one and reaches the grid's edge.
   * `horn` reads all eight, as ArcGIS, GDAL and terra do: use it where a figure has to match theirs.
   */
  method?: 'neighbours' | 'horn'
  /** Below this slope aspect is NaN. ArcGIS calls only level ground flat: give 0 to match it. */
  flatBelowDegrees?: number
}

/**
 * Slope in degrees (0..90) and aspect, the compass direction the slope faces (downhill), in
 * degrees clockwise from true north (0..360). Aspect is NaN where the slope is under
 * {@link FLAT_ASPECT_SLOPE_DEGREES}; both are NaN where the cell or both neighbours on an axis
 * are missing. Edge cells use one-sided differences, as do cells next to a missing neighbour.
 * `method: 'horn'` follows ArcGIS instead, and has no value in the outer cells.
 */
export function slopeAspectGrid(
  raster: TerrainRaster,
  options: SlopeAspectOptions = {},
): { slopeDegrees: Float32Array; aspectDegrees: Float32Array } {
  checkRaster(raster)
  const aspectDegrees = new Float32Array(raster.width * raster.height)
  return { slopeDegrees: computeSlopeAspect(raster, aspectDegrees, options), aspectDegrees }
}

/** Slope in degrees, and aspect into `aspectDegrees` when given (the slope-only kinds skip it). */
function computeSlopeAspect(
  raster: TerrainRaster,
  aspectDegrees: Float32Array | null,
  { method = 'neighbours', flatBelowDegrees = FLAT_ASPECT_SLOPE_DEGREES }: SlopeAspectOptions = {},
): Float32Array {
  checkRaster(raster)
  const slopeDegrees = new Float32Array(raster.width * raster.height)
  const each = method === 'horn' ? forEachHornGradient : forEachGradient
  each(raster, (index, dzdx, dzdy) => {
    const slope = Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy)) / RAD
    slopeDegrees[index] = slope
    if (!aspectDegrees) return
    if (!(slope >= flatBelowDegrees && slope > 0)) aspectDegrees[index] = NaN
    else {
      // Downhill is against the gradient: (east, north) = (-dzdx, -dzdy).
      const aspect = Math.atan2(-dzdx, -dzdy) / RAD
      aspectDegrees[index] = aspect < 0 ? aspect + 360 : aspect + 0 // + 0 turns -0 into 0
    }
  })
  return slopeDegrees
}

function sectorIndex(aspectDegrees: number): number {
  if (!Number.isFinite(aspectDegrees)) return -1
  const normal = ((aspectDegrees % 360) + 360) % 360
  return Math.floor((normal + 22.5) / 45) % 8
}

/**
 * The 45° sector an aspect falls in, each centred on its direction (N is 337.5°–22.5°). A
 * boundary belongs to the sector clockwise of it: 22.5° is NE. NaN (flat or missing) is null.
 */
export function aspectSector(aspectDegrees: number): AspectSector | null {
  const index = sectorIndex(aspectDegrees)
  return index < 0 ? null : ASPECT_SECTORS[index]
}

export interface SunAngle {
  /** Clockwise from true north. */
  azimuthDegrees: number
  /** Above the horizon; negative below it. */
  altitudeDegrees: number
}

/**
 * The sun's direction at a place and time, from the toolkit's `sunPosition` (which already
 * reports azimuth clockwise from north, converted from the almanac's south-based angle).
 */
export function sunAngleAt(date: Date, lat: number, lng: number): SunAngle {
  const { azimuth, altitude } = sunPosition(date, lat, lng)
  return { azimuthDegrees: azimuth, altitudeDegrees: altitude }
}

/** Vertical tolerance (metres) before terrain up-sun counts as casting a shadow. */
const SHADOW_TOLERANCE_METERS = 0.01

/**
 * Zeroes the cells of `out` that terrain up-sun shadows. Rather than marching a ray from every
 * cell (O(n·steps)), this sweeps the grid once from the sun's side and carries a shadow surface:
 * the height a sun ray grazing the highest terrain so far reaches at each cell. A cell lies in
 * shadow when that surface is above it. Each line of cells along the major axis of the sun's
 * direction reads the previous line one cell up-sun, interpolated linearly across the minor axis.
 * O(n), a few milliseconds for a 514² tile. `out` holds the cells of `area`; the sweep still
 * crosses the whole raster, as terrain outside the area casts shadows into it.
 *
 * The horizon is the raster: terrain outside it casts nothing, so a tile renderer that wants
 * shadows from beyond its edge must pass a raster padded on the sun's side.
 */
function applyCastShadows(
  raster: TerrainRaster,
  sun: SunAngle,
  zFactor: number,
  out: Float32Array,
  area: TerrainRasterCrop,
) {
  const { width, height, elevations: z } = raster
  if (width === 0 || height === 0) return
  const [cx, cy] = cellSizes(raster)
  const azimuth = sun.azimuthDegrees * RAD
  // Cells per metre toward the sun; rows run south.
  const dCol = Math.sin(azimuth) / cx,
    dRow = -Math.cos(azimuth) / cy
  const byRow = Math.abs(dRow) >= Math.abs(dCol)
  const major = byRow ? dRow : dCol,
    minor = byRow ? dCol : dRow
  const metresPerStep = 1 / Math.abs(major)
  const drop = metresPerStep * Math.tan(sun.altitudeDegrees * RAD)
  let along = minor * metresPerStep
  if (Math.abs(along) < 1e-9) along = 0
  const towardSun = major > 0 ? 1 : -1
  const lines = byRow ? height : width,
    lineLength = byRow ? width : height
  const lineStride = byRow ? width : 1,
    alongStride = byRow ? 1 : width
  // The area's cells along a line, and the lines it takes in.
  const first = byRow ? area.col : area.row,
    last = first + (byRow ? area.width : area.height)
  const firstLine = byRow ? area.row : area.col,
    lastLine = firstLine + (byRow ? area.height : area.width)
  const outStride = byRow ? 1 : area.width
  let previous = new Float64Array(lineLength)
  let current = new Float64Array(lineLength)
  for (let step = 0; step < lines; step++) {
    // Start on the line nearest the sun, whose up-sun neighbour is outside the raster.
    const line = towardSun < 0 ? step : lines - 1 - step
    const drawn = line >= firstLine && line < lastLine
    const outStart = (line - firstLine) * (byRow ? area.width : 1)
    for (let k = 0; k < lineLength; k++) {
      const index = line * lineStride + k * alongStride
      let shadow = -Infinity
      if (step > 0) {
        const position = k + along
        const k0 = Math.floor(position),
          fraction = position - k0
        if (k0 >= 0 && k0 < lineLength) {
          if (fraction === 0) shadow = previous[k0]
          else if (k0 + 1 < lineLength) shadow = previous[k0] * (1 - fraction) + previous[k0 + 1] * fraction
        }
        shadow -= drop
      }
      const ground = z[index] * zFactor
      if (Number.isFinite(ground)) {
        if (drawn && k >= first && k < last && shadow > ground + SHADOW_TOLERANCE_METERS)
          out[outStart + (k - first) * outStride] = 0
        current[k] = shadow > ground ? shadow : ground
      } else current[k] = shadow
    }
    const swap = previous
    previous = current
    current = swap
  }
}

/**
 * Illumination 0..1: the cosine between the sun and the surface normal (Lambert), clamped at 0
 * for slopes facing away. 0 everywhere when the sun is at or below the horizon; NaN where the
 * slope cannot be measured (missing data). With `castShadows`, cells shadowed by terrain along
 * the sun ray within the raster are 0 (see the horizon note on the sweep: terrain outside the
 * raster casts nothing). `zFactor` exaggerates heights for both the normal and the shadows. With
 * `crop`, only those cells are lit and returned (`crop.width` × `crop.height`), under the shadows
 * of the whole raster: a tile padded toward the sun is lit at its own size.
 */
export function shadeGrid(
  raster: TerrainRaster,
  sun: SunAngle,
  options: { castShadows?: boolean; zFactor?: number; crop?: TerrainRasterCrop } = {},
): Float32Array {
  checkRaster(raster)
  const zFactor = options.zFactor ?? 1
  const area = cropOf(raster, options.crop)
  const out = new Float32Array(area.width * area.height)
  const altitude = sun.altitudeDegrees * RAD,
    azimuth = sun.azimuthDegrees * RAD
  const up = altitude > 0
  const sunEast = Math.cos(altitude) * Math.sin(azimuth),
    sunNorth = Math.cos(altitude) * Math.cos(azimuth),
    sunUp = Math.sin(altitude)
  // Cells are visited in the order they are kept.
  let next = 0
  const light = (_index: number, dzdx: number, dzdy: number) => {
    const at = next++
    if (!Number.isFinite(dzdx) || !Number.isFinite(dzdy)) {
      out[at] = NaN
      return
    }
    if (!up) return
    const gx = dzdx * zFactor,
      gy = dzdy * zFactor
    // Unit normal (-gx, -gy, 1) / |…| dotted with the unit vector toward the sun.
    const lit = (sunUp - gx * sunEast - gy * sunNorth) / Math.sqrt(gx * gx + gy * gy + 1)
    out[at] = lit > 0 ? (lit < 1 ? lit : 1) : 0
  }
  forEachGradient(raster, light, area)
  if (up && options.castShadows) applyCastShadows(raster, sun, zFactor, out, area)
  return out
}

export type TerrainAnalysisKind = 'slope' | 'aspect' | 'elevation' | 'flat' | 'custom' | 'shade'

export interface TerrainAnalysisFilter {
  /** Metres. */
  minElevation: number
  maxElevation: number
  /** Degrees. */
  minSlope: number
  maxSlope: number
  aspects: readonly AspectSector[]
  /** Degrees; the `flat` kind marks slopes at or under this. */
  flatMaxSlope: number
}

export const DEFAULT_TERRAIN_ANALYSIS_FILTER: TerrainAnalysisFilter = Object.freeze({
  minElevation: 500,
  maxElevation: 2000,
  minSlope: 35,
  maxSlope: 45,
  aspects: Object.freeze(['N', 'NE', 'E'] as AspectSector[]),
  flatMaxSlope: 5,
})

/** A slope class covers `min <= slope < max` degrees (no `max`: no upper bound). */
export interface SlopeClass {
  min: number
  max?: number
  color: string
  label: string
}

/**
 * The conventional slope-angle shading bands of backcountry maps. Under 27° is left clear.
 */
export const SLOPE_ANGLE_CLASSES: readonly SlopeClass[] = Object.freeze([
  { min: 27, max: 30, color: '#f2d72c', label: '27–30°' },
  { min: 30, max: 35, color: '#f39424', label: '30–35°' },
  { min: 35, max: 40, color: '#e0362c', label: '35–40°' },
  { min: 40, max: 45, color: '#b5279c', label: '40–45°' },
  { min: 45, color: '#4a2483', label: '45° and over' },
])

/**
 * A cyclic aspect wheel from the Okabe–Ito colour-blind-safe set (plus a violet to close the
 * circle): cool blues facing north through greens and yellow to warm oranges facing south.
 */
export const ASPECT_COLORS: Readonly<Record<AspectSector, string>> = Object.freeze({
  N: '#0072b2',
  NE: '#56b4e9',
  E: '#009e73',
  SE: '#f0e442',
  S: '#e69f00',
  SW: '#d55e00',
  W: '#cc79a7',
  NW: '#7b5fb5',
})

/** The elevation band ramp (viridis stops), low to high. */
export const ELEVATION_RAMP: readonly string[] = Object.freeze(['#440154', '#3b528b', '#21918c', '#5ec962', '#fde725'])

/** The `flat` kind's colour. */
export const FLAT_TERRAIN_COLOR = '#2a9df4'

/** The `custom` kind's highlight. */
export const CUSTOM_TERRAIN_COLOR = '#e5177e'

/** Alpha (0..1) of the shade overlay where the ground gets no sun at all. */
export const SHADE_MAX_ALPHA = 0.7

export interface TerrainAnalysisOptions {
  filter?: Partial<TerrainAnalysisFilter>
  slopeClasses?: readonly SlopeClass[]
  /** Required for `shade`. */
  sun?: SunAngle
  /** 0..1 alpha multiplier, default 1. */
  opacity?: number
  /** Only these cells are coloured and returned; the rest of the raster is read as their surroundings. */
  crop?: TerrainRasterCrop
}

type Rgb = [r: number, g: number, b: number, a: number]

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb()` or `rgba()` to bytes; anything else throws. */
function parseColor(color: string): Rgb {
  const text = color.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)
  if (hex) {
    let digits = hex[1]
    if (digits.length === 3) digits = digits.replace(/./g, (d) => d + d)
    const value = (offset: number) => parseInt(digits.slice(offset, offset + 2), 16)
    return [value(0), value(2), value(4), digits.length === 8 ? value(6) : 255]
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/i.exec(text)
  if (rgb) {
    const alphaText = rgb[4]
    const alpha =
      alphaText === undefined ? 1 : alphaText.endsWith('%') ? parseFloat(alphaText) / 100 : parseFloat(alphaText)
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Math.round(alpha * 255)]
  }
  throw new Error(`Terrain analysis colours must be hex or rgb(), got "${color}"`)
}

const withOpacity = (color: Rgb, opacity: number): Rgb => [color[0], color[1], color[2], Math.round(color[3] * opacity)]

function resolveFilter(options: TerrainAnalysisOptions): TerrainAnalysisFilter {
  return { ...DEFAULT_TERRAIN_ANALYSIS_FILTER, ...options.filter }
}

function resolveOpacity(options: TerrainAnalysisOptions): number {
  const opacity = options.opacity ?? 1
  return Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1
}

function put(out: Uint8ClampedArray, index: number, color: Rgb) {
  const o = index * 4
  out[o] = color[0]
  out[o + 1] = color[1]
  out[o + 2] = color[2]
  out[o + 3] = color[3]
}

/** 256 RGBA entries across a ramp of colours. */
function rampTable(colors: readonly string[], opacity: number): Uint8ClampedArray {
  const stops = colors.map(parseColor)
  const table = new Uint8ClampedArray(256 * 4)
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (stops.length - 1)
    const s = Math.min(stops.length - 2, Math.floor(t)),
      f = t - s
    const a = stops[s],
      b = stops[Math.min(stops.length - 1, s + 1)]
    for (let c = 0; c < 4; c++) table[i * 4 + c] = Math.round(a[c] + (b[c] - a[c]) * f)
    table[i * 4 + 3] = Math.round(table[i * 4 + 3] * opacity)
  }
  return table
}

/**
 * RGBA bytes (`width × height × 4`, straight alpha) for one analysis kind; transparent where
 * nothing is highlighted or the data is missing. With `crop`, the bytes of those cells only.
 *
 * - `slope`: `slopeClasses` (default {@link SLOPE_ANGLE_CLASSES}); slopes in no class are clear.
 * - `aspect`: {@link ASPECT_COLORS}, only the sectors in `filter.aspects` when the caller passes
 *   them, else all eight; flat ground (no aspect) is clear.
 * - `elevation`: {@link ELEVATION_RAMP} across `minElevation..maxElevation`, clear outside.
 * - `flat`: {@link FLAT_TERRAIN_COLOR} where slope `<= flatMaxSlope`.
 * - `custom`: {@link CUSTOM_TERRAIN_COLOR} where elevation is in `[minElevation, maxElevation]`,
 *   slope in `[minSlope, maxSlope]` and the aspect sector in `aspects`.
 * - `shade`: black with alpha `(1 - illumination) × SHADE_MAX_ALPHA`, cast shadows on; needs `sun`.
 *
 * `opacity` multiplies every alpha. Filter values not passed come from
 * {@link DEFAULT_TERRAIN_ANALYSIS_FILTER}.
 */
export function terrainAnalysisRgba(
  kind: TerrainAnalysisKind,
  raster: TerrainRaster,
  options: TerrainAnalysisOptions = {},
): Uint8ClampedArray {
  checkRaster(raster)
  // The other kinds are padded by a cell at most, so they are coloured whole and cut.
  if (options.crop && kind !== 'shade') {
    const area = cropOf(raster, options.crop)
    const whole = terrainAnalysisRgba(kind, raster, { ...options, crop: undefined })
    const cut = new Uint8ClampedArray(area.width * area.height * 4)
    for (let row = 0; row < area.height; row++) {
      const from = ((row + area.row) * raster.width + area.col) * 4
      cut.set(whole.subarray(from, from + area.width * 4), row * area.width * 4)
    }
    return cut
  }
  const { width, height } = cropOf(raster, options.crop)
  const count = width * height
  const out = new Uint8ClampedArray(count * 4)
  const filter = resolveFilter(options)
  const opacity = resolveOpacity(options)
  const z = raster.elevations

  switch (kind) {
    case 'elevation': {
      const table = rampTable(ELEVATION_RAMP, opacity)
      const low = filter.minElevation,
        high = filter.maxElevation
      const scale = high > low ? 255 / (high - low) : 0
      for (let i = 0; i < count; i++) {
        const value = z[i]
        if (!(value >= low && value <= high)) continue
        const t = Math.round((value - low) * scale) * 4,
          o = i * 4
        out[o] = table[t]
        out[o + 1] = table[t + 1]
        out[o + 2] = table[t + 2]
        out[o + 3] = table[t + 3]
      }
      return out
    }
    case 'shade': {
      if (!options.sun) throw new Error('The shade analysis needs a sun angle')
      const light = shadeGrid(raster, options.sun, { castShadows: true, crop: options.crop })
      const maxAlpha = 255 * SHADE_MAX_ALPHA * opacity
      for (let i = 0; i < count; i++) {
        const value = light[i]
        if (!Number.isFinite(value)) continue
        out[i * 4 + 3] = Math.round((1 - value) * maxAlpha)
      }
      return out
    }
    case 'slope': {
      const classes = (options.slopeClasses ?? SLOPE_ANGLE_CLASSES).map((entry) => ({
        min: entry.min,
        max: entry.max ?? Infinity,
        color: withOpacity(parseColor(entry.color), opacity),
      }))
      const slopeDegrees = computeSlopeAspect(raster, null)
      for (let i = 0; i < count; i++) {
        const slope = slopeDegrees[i]
        if (!Number.isFinite(slope)) continue
        for (let c = 0; c < classes.length; c++) {
          const entry = classes[c]
          if (slope >= entry.min && slope < entry.max) {
            put(out, i, entry.color)
            break
          }
        }
      }
      return out
    }
    case 'aspect': {
      const shown = options.filter?.aspects ?? ASPECT_SECTORS
      const palette = ASPECT_SECTORS.map((sector) =>
        shown.includes(sector) ? withOpacity(parseColor(ASPECT_COLORS[sector]), opacity) : null,
      )
      const { aspectDegrees } = slopeAspectGrid(raster)
      for (let i = 0; i < count; i++) {
        const sector = sectorIndex(aspectDegrees[i])
        const color = sector < 0 ? null : palette[sector]
        if (color) put(out, i, color)
      }
      return out
    }
    case 'flat': {
      const color = withOpacity(parseColor(FLAT_TERRAIN_COLOR), opacity)
      const slopeDegrees = computeSlopeAspect(raster, null)
      for (let i = 0; i < count; i++) if (slopeDegrees[i] <= filter.flatMaxSlope) put(out, i, color)
      return out
    }
    case 'custom': {
      const color = withOpacity(parseColor(CUSTOM_TERRAIN_COLOR), opacity)
      const allowed = ASPECT_SECTORS.map((sector) => filter.aspects.includes(sector))
      const { slopeDegrees, aspectDegrees } = slopeAspectGrid(raster)
      for (let i = 0; i < count; i++) {
        const value = z[i],
          slope = slopeDegrees[i]
        if (!(value >= filter.minElevation && value <= filter.maxElevation)) continue
        if (!(slope >= filter.minSlope && slope <= filter.maxSlope)) continue
        const sector = sectorIndex(aspectDegrees[i])
        if (sector >= 0 && allowed[sector]) put(out, i, color)
      }
      return out
    }
    default:
      throw new Error(`Unknown terrain analysis kind: ${String(kind)}`)
  }
}

const formatNumber = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1))

/**
 * Legend entries for one analysis kind, matching {@link terrainAnalysisRgba} for the same
 * options. Colours are opaque except the shade entries, whose alpha is the overlay's.
 */
export function terrainAnalysisLegend(
  kind: TerrainAnalysisKind,
  options: TerrainAnalysisOptions = {},
): Array<{ color: string; label: string }> {
  const filter = resolveFilter(options)
  switch (kind) {
    case 'slope':
      return (options.slopeClasses ?? SLOPE_ANGLE_CLASSES).map(({ color, label }) => ({ color, label }))
    case 'aspect': {
      const shown = options.filter?.aspects ?? ASPECT_SECTORS
      return ASPECT_SECTORS.filter((sector) => shown.includes(sector)).map((sector) => ({
        color: ASPECT_COLORS[sector],
        label: ASPECT_SECTOR_NAMES[sector],
      }))
    }
    case 'elevation': {
      const low = filter.minElevation,
        high = filter.maxElevation
      const last = ELEVATION_RAMP.length - 1
      return ELEVATION_RAMP.map((color, i) => ({
        color,
        label: `${Math.round(low + ((high - low) * i) / last)} m`,
      }))
    }
    case 'flat':
      return [{ color: FLAT_TERRAIN_COLOR, label: `0–${formatNumber(filter.flatMaxSlope)}°` }]
    case 'custom': {
      const aspects = ASPECT_SECTORS.filter((sector) => filter.aspects.includes(sector))
      const label = [
        `${formatNumber(filter.minElevation)}–${formatNumber(filter.maxElevation)} m`,
        `${formatNumber(filter.minSlope)}–${formatNumber(filter.maxSlope)}°`,
        aspects.length ? aspects.join(', ') : 'no aspects',
      ].join(' · ')
      return [{ color: CUSTOM_TERRAIN_COLOR, label }]
    }
    case 'shade':
      return [
        { color: 'rgba(0, 0, 0, 0)', label: 'Full sun' },
        { color: `rgba(0, 0, 0, ${SHADE_MAX_ALPHA / 2})`, label: 'Low sun' },
        { color: `rgba(0, 0, 0, ${SHADE_MAX_ALPHA})`, label: 'Shade' },
      ]
    default:
      throw new Error(`Unknown terrain analysis kind: ${String(kind)}`)
  }
}

/**
 * Metres per pixel at the centre row of a Web Mercator tile: `tileSize` is the tile's own pixel
 * width at zoom `z` (512 for a 512 px DEM tile, not counting any buffer border added around it).
 * Mercator scale changes across a tile by well under 1 % from zoom 8 up, so one size per tile
 * serves slope and shade.
 */
export function tileCellSizeMeters(z: number, tileY: number, tileSize: number): number {
  const tiles = 2 ** z
  const [, latitude] = mercatorToLngLat(0, (tileY + 0.5) / tiles)
  return (EARTH_CIRCUMFERENCE_METERS * Math.cos(latitude * RAD)) / (tileSize * tiles)
}
