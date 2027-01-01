/**
 * Bounded display products made from the selected analytical terrain source.
 * The preview grid never replaces the native source used for analysis.
 * Unsupported pixels stay transparent, including on the optional water mask.
 */
import type { BBox } from '../calculations/geo.js'
import { MEAN_EARTH_RADIUS_METERS } from '../calculations/polygon.js'

type Coordinate = [number, number]

/** Metres above the source's vertical datum. Nonfinite values indicate no data. */
export interface ElevationSource {
  elevationAt(longitude: number, latitude: number): number
}

export interface TerrainDisplayOptions {
  /** Light direction clockwise from north, in degrees. Defaults to north-west (315°). */
  sunAzimuth?: number
  /** Degrees above the horizon, from 0 to 90. Defaults to 45°. */
  sunElevation?: number
  /** Requested spacing in metres. The result reports the actual interval after budgeting. */
  contourInterval?: number
  /** Elevation threshold in the source datum. The mask does not model hydrologic connectivity. */
  waterLevel?: number
  /** Override the browser's PNG encoder when rendering in a worker or without a DOM. */
  encodeImage?: (pixels: Uint8ClampedArray, width: number, height: number) => string
}

export interface TerrainDisplay {
  hillshade: string
  slope: string
  elevation: string
  /** Downslope bearing clockwise from geographic north; flat terrain is neutral grey. */
  aspect: string
  /** At or below waterLevel, or null if the threshold was omitted. */
  water: string | null
  /** Counts refer to the preview cells. Missing data is excluded from covered and submerged counts. */
  submergedCells: number
  coveredCells: number
  totalCells: number
  /** Preview heights at pixel centres, west to east then north to south. Missing cells are NaN.
   * dx and dy are approximate cell dimensions in metres at the centre of the extent. */
  grid: { width: number; height: number; values: Float64Array; dx: number; dy: number }
  /** Row-major RGBA buffers, aligned with grid.values, for textured relief and custom renderers. */
  pixels: {
    elevation: Uint8ClampedArray
    slope: Uint8ClampedArray
    hillshade: Uint8ClampedArray
    aspect: Uint8ClampedArray
    water: Uint8ClampedArray | null
  }
  /** MapLibre image source corners: north-west, north-east, south-east, south-west. */
  coordinates: [Coordinate, Coordinate, Coordinate, Coordinate]
  contours: GeoJSON.FeatureCollection<GeoJSON.MultiLineString>
  /** True only when the zero contour alone exceeds the segment budget. */
  contoursOmitted: boolean
  resolutionM: number
  contourInterval: number
  elevationRange: [number, number]
}

export const TERRAIN_SLOPE_STOPS = [
  { value: 0, color: '#edf4d2' },
  { value: 15, color: '#93b88d' },
  { value: 25, color: '#e2c375' },
  { value: 35, color: '#d38245' },
  { value: 45, color: '#a8483c' },
  { value: 60, color: '#69373e' },
] as const

/** Cyclic compass colors: 0° and 360° share north's color. */
export const TERRAIN_ASPECT_STOPS = [
  { value: 0, label: 'N', color: '#dc2626' },
  { value: 45, label: 'NE', color: '#f97316' },
  { value: 90, label: 'E', color: '#eab308' },
  { value: 135, label: 'SE', color: '#84cc16' },
  { value: 180, label: 'S', color: '#16a34a' },
  { value: 225, label: 'SW', color: '#06b6d4' },
  { value: 270, label: 'W', color: '#2563eb' },
  { value: 315, label: 'NW', color: '#a855f7' },
  { value: 360, label: 'N', color: '#dc2626' },
] as const
export const TERRAIN_ASPECT_FLAT_COLOR = '#cbd5e1'

export type TerrainAspect = { state: 'aspect'; degrees: number } | { state: 'flat' | 'no-data'; degrees: null }

/**
 * dz/deast and dz/dnorth use the same metric gradient convention as hillshade.
 * Aspect points downhill, opposite that gradient, clockwise from north.
 * The tiny flat threshold suppresses numerical noise, not a slope-class rule.
 */
export function terrainAspectFromGradient(eastGradient: number, northGradient: number): TerrainAspect {
  if (!Number.isFinite(eastGradient) || !Number.isFinite(northGradient)) return { state: 'no-data', degrees: null }
  if (Math.hypot(eastGradient, northGradient) <= 1e-10) return { state: 'flat', degrees: null }
  return {
    state: 'aspect',
    degrees: ((Math.atan2(-eastGradient, -northGradient) * 180) / Math.PI + 360) % 360,
  }
}

const MAX_CONTOUR_SEGMENTS = 60_000
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
type Color = [number, number, number]
const rgb = (hex: string): Color => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
]
const slopeColors = TERRAIN_SLOPE_STOPS.map((stop) => ({ value: stop.value, rgb: rgb(stop.color) }))
const aspectColors = TERRAIN_ASPECT_STOPS.map((stop) => ({ value: stop.value, rgb: rgb(stop.color) }))
const flatAspectColor = rgb(TERRAIN_ASPECT_FLAT_COLOR)
export const TERRAIN_ELEVATION_COLORS = ['#dce7c6', '#a7bea0', '#698d79', '#baa77c', '#d5cbb2', '#f0eee9'] as const
const elevationColors: Color[] = TERRAIN_ELEVATION_COLORS.map(rgb)

function mix(a: Color, b: Color, t: number): Color {
  return a.map((value, index) => Math.round(value + (b[index] - value) * t)) as Color
}
function slopeColor(degrees: number): Color {
  const upper = slopeColors.findIndex((stop) => stop.value >= degrees)
  if (upper <= 0) return slopeColors[upper === 0 ? 0 : slopeColors.length - 1].rgb
  const a = slopeColors[upper - 1],
    b = slopeColors[upper]
  return mix(a.rgb, b.rgb, (degrees - a.value) / (b.value - a.value))
}
function elevationColor(value: number, min: number, max: number): Color {
  const position = clamp((value - min) / Math.max(0.01, max - min), 0, 1) * (elevationColors.length - 1)
  const index = Math.min(elevationColors.length - 2, Math.floor(position))
  return mix(elevationColors[index], elevationColors[index + 1], position - index)
}
function aspectColor(degrees: number): Color {
  const index = Math.min(aspectColors.length - 2, Math.floor(degrees / 45))
  const a = aspectColors[index],
    b = aspectColors[index + 1]
  return mix(a.rgb, b.rgb, (degrees - a.value) / (b.value - a.value))
}
/** Encode a row-major RGBA terrain layer in a browser, using the preview's pixel dimensions. */
export function encodeTerrainPng(pixels: Uint8ClampedArray, width: number, height: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw Error('The browser could not create a terrain display canvas.')
  const image = context.createImageData(width, height)
  image.data.set(pixels)
  context.putImageData(image, 0, 0)
  return canvas.toDataURL('image/png')
}

/** Join shared marching-square edges so contour labels can follow real lines. */
function stitchSegments(segments: Coordinate[][]): Coordinate[][] {
  const key = (p: Coordinate) => `${p[0].toFixed(9)},${p[1].toFixed(9)}`
  const at = new Map<string, number[]>()
  const keys = segments.map((segment, i) =>
    segment.map((p) => {
      const value = key(p),
        entries = at.get(value) ?? []
      entries.push(i)
      at.set(value, entries)
      return value
    }),
  )
  const used = new Uint8Array(segments.length),
    lines: Coordinate[][] = []
  const walk = (start: number, first: number) => {
    const line: Coordinate[] = [segments[start][first]]
    let index = start,
      incoming = keys[start][first]
    while (!used[index]) {
      used[index] = 1
      const outgoing = keys[index][0] === incoming ? 1 : 0
      line.push(segments[index][outgoing])
      incoming = keys[index][outgoing]
      const candidates = (at.get(incoming) ?? []).filter((candidate) => !used[candidate])
      if (candidates.length !== 1) break
      index = candidates[0]
    }
    if (line.length > 1) lines.push(line)
  }
  // Open ends first; closed loops are consumed by the second pass.
  segments.forEach((_, index) => {
    if (used[index]) return
    const first = keys[index].findIndex((value) => at.get(value)?.length === 1)
    if (first >= 0) walk(index, first)
  })
  segments.forEach((_, index) => {
    if (!used[index]) walk(index, 0)
  })
  return lines
}

export function buildTerrainDisplay(
  source: ElevationSource,
  bounds: BBox,
  resolution = 160,
  options: TerrainDisplayOptions = {},
): TerrainDisplay {
  if (
    bounds.length !== 4 ||
    !bounds.every(Number.isFinite) ||
    bounds[0] >= bounds[2] ||
    bounds[1] >= bounds[3] ||
    bounds[0] < -180 ||
    bounds[2] > 180 ||
    bounds[1] < -85 ||
    bounds[3] > 85
  )
    throw Error('Terrain display requires a finite, non-wrapping geographic extent.')
  const { sunAzimuth = 315, sunElevation = 45, waterLevel, encodeImage = encodeTerrainPng } = options
  let contourInterval = options.contourInterval ?? 1
  if (!Number.isFinite(contourInterval) || contourInterval <= 0)
    throw new RangeError('Contour spacing must be a positive number of metres.')
  if (!Number.isFinite(sunAzimuth) || !Number.isFinite(sunElevation) || sunElevation < 0 || sunElevation > 90)
    throw new RangeError('Use a finite light direction and an elevation from 0 to 90 degrees.')
  if (waterLevel !== undefined && !Number.isFinite(waterLevel))
    throw new RangeError('Water level must be a finite elevation in metres.')
  const azimuth = ((sunAzimuth % 360) * Math.PI) / 180
  const altitude = (sunElevation * Math.PI) / 180
  const sunEast = Math.sin(azimuth) * Math.cos(altitude)
  const sunNorth = Math.cos(azimuth) * Math.cos(altitude)
  const sunUp = Math.sin(altitude)
  const maxSide = Math.round(clamp(Number.isFinite(resolution) ? resolution : 160, 32, 384))
  const midLat = (bounds[1] + bounds[3]) / 2
  const widthMeters =
    (((bounds[2] - bounds[0]) * Math.PI) / 180) * MEAN_EARTH_RADIUS_METERS * Math.cos((midLat * Math.PI) / 180)
  const heightMeters = (((bounds[3] - bounds[1]) * Math.PI) / 180) * MEAN_EARTH_RADIUS_METERS
  const aspectRatio = widthMeters / heightMeters
  const width = Math.max(8, aspectRatio >= 1 ? maxSide : Math.round(maxSide * aspectRatio))
  const height = Math.max(8, aspectRatio <= 1 ? maxSide : Math.round(maxSide / aspectRatio))
  const dx = widthMeters / width,
    dy = heightMeters / height
  const lonStep = (bounds[2] - bounds[0]) / width,
    latStep = (bounds[3] - bounds[1]) / height
  const coordinate = (col: number, row: number): Coordinate => [
    bounds[0] + (col + 0.5) * lonStep,
    bounds[3] - (row + 0.5) * latStep,
  ]
  const values = new Float64Array(width * height)
  let minimum = Infinity,
    maximum = -Infinity
  let coveredCells = 0
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const value = source.elevationAt(...coordinate(col, row))
      values[row * width + col] = Number.isFinite(value) ? value : NaN
      if (Number.isFinite(value)) {
        coveredCells++
        minimum = Math.min(minimum, value)
        maximum = Math.max(maximum, value)
      }
    }
  const hillshade = new Uint8ClampedArray(width * height * 4)
  const slope = new Uint8ClampedArray(width * height * 4)
  const elevation = new Uint8ClampedArray(width * height * 4)
  const aspect = new Uint8ClampedArray(width * height * 4)
  const water = waterLevel === undefined ? null : new Uint8ClampedArray(width * height * 4)
  let submergedCells = 0
  const write = (buffer: Uint8ClampedArray, index: number, color: Color) => {
    const offset = index * 4
    buffer[offset] = color[0]
    buffer[offset + 1] = color[1]
    buffer[offset + 2] = color[2]
    buffer[offset + 3] = 255
  }
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const index = row * width + col,
        value = values[index]
      if (!Number.isFinite(value)) continue
      write(elevation, index, elevationColor(value, minimum, maximum))
      if (water && waterLevel !== undefined && value <= waterLevel) {
        write(water, index, [14, 134, 196])
        submergedCells++
      }
      const west = Math.max(0, col - 1),
        east = Math.min(width - 1, col + 1)
      const north = Math.max(0, row - 1),
        south = Math.min(height - 1, row + 1)
      const neighbours = [
        values[row * width + west],
        values[row * width + east],
        values[north * width + col],
        values[south * width + col],
      ]
      // A missing neighbour does not erase measured ground at this pixel. Prefer a central
      // difference, then a supported one-sided difference. Never bridge a gap or replace a
      // missing centre with an interpolated height: true no-data remains transparent.
      const gradient = (before: number, after: number, beforeDistance: number, afterDistance: number) => {
        if (beforeDistance && afterDistance && Number.isFinite(before) && Number.isFinite(after))
          return (after - before) / (beforeDistance + afterDistance)
        if (afterDistance && Number.isFinite(after)) return (after - value) / afterDistance
        if (beforeDistance && Number.isFinite(before)) return (value - before) / beforeDistance
        return NaN
      }
      const zx = gradient(neighbours[0], neighbours[1], (col - west) * dx, (east - col) * dx)
      const zy = gradient(neighbours[3], neighbours[2], (south - row) * dy, (row - north) * dy)
      if (!Number.isFinite(zx) || !Number.isFinite(zy)) continue
      const normal = Math.hypot(zx, zy, 1)
      // Dot product of the unit surface normal with the light direction.
      const light = clamp((-zx * sunEast - zy * sunNorth + sunUp) / normal, 0, 1)
      const shade = Math.round(55 + light * 200)
      write(hillshade, index, [shade, shade, shade])
      write(slope, index, slopeColor((Math.atan(Math.hypot(zx, zy)) * 180) / Math.PI))
      const direction = terrainAspectFromGradient(zx, zy)
      if (direction.state === 'aspect') write(aspect, index, aspectColor(direction.degrees))
      else if (direction.state === 'flat') write(aspect, index, flatAspectColor)
    }

  // Count edge crossings before allocating line coordinates (two per segment).
  // Return the effective interval so the legend can always describe the drawn lines.
  const cells: { col: number; row: number; heights: [number, number, number, number]; low: number; high: number }[] = []
  for (let row = 0; row < height - 1; row++)
    for (let col = 0; col < width - 1; col++) {
      const heights: [number, number, number, number] = [
        values[row * width + col],
        values[row * width + col + 1],
        values[(row + 1) * width + col + 1],
        values[(row + 1) * width + col],
      ]
      if (!heights.every(Number.isFinite)) continue
      const low = Math.min(...heights),
        high = Math.max(...heights)
      if (high - low > 1e-9) cells.push({ col, row, heights, low, high })
    }
  const exceedsBudget = (interval: number) => {
    let crossings = 0
    for (const { heights } of cells) {
      let previous = Math.floor(heights[3] / interval)
      for (const value of heights) {
        const current = Math.floor(value / interval)
        crossings += Math.abs(current - previous)
        previous = current
      }
      if (crossings > MAX_CONTOUR_SEGMENTS * 2) return true
    }
    return false
  }
  // Work with integer contour indices so decimal intervals produce joinable levels.
  // At very small spacings, first ensure those indices can be incremented safely.
  const largest = coveredCells ? Math.max(Math.abs(minimum), Math.abs(maximum)) : 0
  while (largest / contourInterval > Number.MAX_SAFE_INTEGER) contourInterval *= 2
  let contoursOmitted = false
  while (exceedsBudget(contourInterval)) {
    // A surface alternating above and below zero can exceed the budget at *every* spacing.
    if (contourInterval > largest || !Number.isFinite(contourInterval * 2)) {
      contoursOmitted = true
      break
    }
    contourInterval *= 2
  }
  const contours = new Map<number, Coordinate[][]>()
  for (const cell of contoursOmitted ? [] : cells) {
    const { col, row, heights } = cell
    const corners: Array<[number, number]> = [
      [col, row],
      [col + 1, row],
      [col + 1, row + 1],
      [col, row + 1],
    ]
    const highIndex = Math.floor(cell.high / contourInterval)
    for (let tick = Math.floor(cell.low / contourInterval) + 1; tick <= highIndex; tick++) {
      const level = tick * contourInterval
      const intersections: Array<{ edge: number; point: Coordinate }> = []
      for (let edge = 0; edge < 4; edge++) {
        const next = (edge + 1) % 4,
          a = heights[edge],
          b = heights[next]
        // Half-open classification avoids double hits on equal-valued corners.
        if (a < level === b < level) continue
        const fraction = (level - a) / (b - a)
        intersections.push({
          edge,
          point: coordinate(
            corners[edge][0] + (corners[next][0] - corners[edge][0]) * fraction,
            corners[edge][1] + (corners[next][1] - corners[edge][1]) * fraction,
          ),
        })
      }
      const lines = contours.get(level) ?? []
      if (intersections.length === 2) lines.push([intersections[0].point, intersections[1].point])
      else if (intersections.length === 4) {
        // Bilinear asymptotic decider for ambiguous saddle cells.
        const a = heights[0] - level,
          b = heights[1] - level,
          c = heights[2] - level,
          d = heights[3] - level
        const pairAdjacent = a * c - b * d >= 0
        const pairs = pairAdjacent
          ? [
              [0, 1],
              [2, 3],
            ]
          : [
              [0, 3],
              [1, 2],
            ]
        for (const [first, second] of pairs) lines.push([intersections[first].point, intersections[second].point])
      }
      if (lines.length) contours.set(level, lines)
    }
  }
  return {
    hillshade: encodeImage(hillshade, width, height),
    slope: encodeImage(slope, width, height),
    elevation: encodeImage(elevation, width, height),
    aspect: encodeImage(aspect, width, height),
    water: water ? encodeImage(water, width, height) : null,
    grid: { width, height, values, dx, dy },
    pixels: { elevation, slope, hillshade, aspect, water },
    coveredCells,
    totalCells: values.length,
    submergedCells,
    coordinates: [
      [bounds[0], bounds[3]],
      [bounds[2], bounds[3]],
      [bounds[2], bounds[1]],
      [bounds[0], bounds[1]],
    ],
    contoursOmitted,
    contours: {
      type: 'FeatureCollection',
      features: [...contours].map(([level, lines]) => ({
        type: 'Feature',
        properties: {
          elevation: level,
          elevation_m: level,
          index: Math.round(level / contourInterval) % 5 === 0,
          interval_m: contourInterval,
          preview_resolution_m: Math.max(dx, dy),
        },
        geometry: { type: 'MultiLineString', coordinates: stitchSegments(lines) },
      })),
    },
    resolutionM: Math.max(dx, dy),
    contourInterval,
    elevationRange: Number.isFinite(minimum) ? [minimum, maximum] : [0, 0],
  }
}
