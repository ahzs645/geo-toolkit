/**
 * Relief views of bare ground: fifteen ways of drawing a grid of elevations that bring out banks,
 * ditches, old roads, river terraces and slumps a plain hillshade hides. Hillshades, slope, aspect,
 * local relief, sky view, openness, local dominance, multi-scale views and the blended view of
 * Kokalj and Somrak, with the legend text, default colours and named presets for each.
 *
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md. The methods are the
 * published ones, cited beside each view in `RELIEF_VIEWS`.
 *
 * Pure maths over typed arrays: no DOM, no MapLibre, no Node APIs, so the same code draws map tiles
 * in a worker and a picture in the phone app. Grids are row-major, row 0 on the north edge; angles
 * are degrees, clockwise from north. `reliefValues` measures, `reliefRgba` colours, and the
 * two are separate so a change of colour or contrast never measures the ground again.
 */
import type { TerrainRaster } from './analysis.js'

const RAD = Math.PI / 180
const HALF_PI = Math.PI / 2

export type ReliefView =
  | 'hillshade'
  | 'multi-hillshade'
  | 'slope'
  | 'aspect'
  | 'local-relief'
  | 'red-relief'
  | 'shaded-relief'
  | 'sky-view'
  | 'positive-openness'
  | 'negative-openness'
  | 'openness-difference'
  | 'combined'
  | 'local-dominance'
  | 'multi-scale-relief'
  | 'topographic-position'

/** Which size of feature `topographic-position` shows: all three as colours, or one as a ramp. */
export type ReliefPositionScale = 'colours' | 'strongest' | 'small' | 'medium' | 'broad'

/** Everything that changes what is measured. Only the fields a view reads matter to it. */
export interface ReliefSettings {
  view: ReliefView
  /** The sun, clockwise from north, and its height above the horizon. */
  sunAzimuth: number
  sunAltitude: number
  /** Heights multiplied by this before shading, slope and horizons. */
  exaggeration: number
  /** Metres: how far a horizon looks, or how wide the surface taken off for local relief is. */
  radius: number
  /** Local dominance: the ring looked at, and the observer's height above the ground (metres). */
  dominanceInner: number
  dominanceOuter: number
  dominanceEye: number
  /** Multi-scale relief: the feature sizes kept, metres, and the spacing power (1 or 2). */
  featureMin: number
  featureMax: number
  featurePower: number
  /** Multi-scale relief: 30% multi-direction hillshade mixed in, for the shape of the land. */
  featureShading: boolean
  positionScale: ReliefPositionScale
  /** Topographic position: larger brings out weaker features. */
  positionLightness: number
}

export const DEFAULT_RELIEF_SETTINGS: ReliefSettings = Object.freeze({
  view: 'combined',
  sunAzimuth: 315,
  sunAltitude: 35,
  exaggeration: 2,
  radius: 10,
  dominanceInner: 10,
  dominanceOuter: 20,
  dominanceEye: 1.7,
  featureMin: 0,
  featureMax: 20,
  featurePower: 2,
  featureShading: false,
  positionScale: 'colours',
  positionLightness: 1.2,
})

export type ReliefSettingName = Exclude<keyof ReliefSettings, 'view'>

export interface ReliefViewInfo {
  id: ReliefView
  label: string
  /** One line saying what it is good for. */
  summary: string
  /** What the two ends of the ramp mean, low then high. */
  ends: readonly [low: string, high: string]
  unit: '' | '°' | 'm'
  /** Zero is the middle of the ramp. */
  diverging: boolean
  /** The values drawn across the ramp when nothing better is known. */
  range: readonly [low: number, high: number]
  /** Under 1 widens the stretch (softer), over 1 narrows it. */
  contrast: number
  /** Under 1 lifts the middle tones, over 1 darkens them. */
  gamma: number
  /** Colours from low to high; empty where the view makes its own colours. */
  ramp: readonly string[]
  settings: readonly ReliefSettingName[]
  method: string
}

const GREY = ['#000000', '#ffffff'] as const
const GREY_REVERSED = ['#ffffff', '#000000'] as const
/** Sunk ground blue, raised ground red. */
export const RELIEF_BLUE_RED: readonly string[] = Object.freeze([
  '#2166ac',
  '#67a9cf',
  '#d1e5f0',
  '#f7f7f7',
  '#fddbc7',
  '#ef8a62',
  '#b2182b',
])
const HORIZON = ['exaggeration', 'radius'] as const
const HORIZON_METHOD = 'Openness: Yokoyama, Shirasawa and Pike 2002'

/** Every view, in the order a picker lists them. */
export const RELIEF_VIEWS: readonly ReliefViewInfo[] = Object.freeze([
  {
    id: 'combined',
    label: 'Combined (VAT)',
    summary: 'Hillshade, slope, openness and sky view blended: the clearest single view of most ground.',
    ends: ['Steep, or down in a hollow', 'Level or raised, open ground'],
    unit: '',
    diverging: false,
    range: [0, 1],
    contrast: 1.1,
    gamma: 1,
    ramp: GREY,
    settings: [],
    method: 'Visualisation for archaeological topography: Kokalj and Somrak 2019',
  },
  {
    id: 'hillshade',
    label: 'Hillshade',
    summary: 'Light from one side. Features in line with the sun can vanish: turn it to check.',
    ends: ['Facing away', 'Facing the sun'],
    unit: '',
    diverging: false,
    range: [0, 1],
    contrast: 0.85,
    gamma: 0.85,
    ramp: GREY,
    settings: ['sunAzimuth', 'sunAltitude', 'exaggeration'],
    method: 'Lambert shading from one sun',
  },
  {
    id: 'multi-hillshade',
    label: 'Hillshade, eight directions',
    summary: 'The mean of eight suns, so nothing hides by lying in line with the light.',
    ends: ['Steep', 'Level'],
    unit: '',
    diverging: false,
    range: [0.2, 1],
    contrast: 0.6,
    gamma: 1.2,
    ramp: GREY,
    settings: ['sunAltitude', 'exaggeration'],
    method: 'Mean of eight Lambert shadings, 45° apart',
  },
  {
    id: 'slope',
    label: 'Slope',
    summary: 'Steeper is darker, whichever way it faces: road cuts, terraces and gully edges.',
    ends: ['Level', 'Steep'],
    unit: '°',
    diverging: false,
    range: [0, 35],
    contrast: 0.85,
    gamma: 1,
    ramp: GREY_REVERSED,
    settings: ['exaggeration'],
    method: 'Horn 1981',
  },
  {
    id: 'aspect',
    label: 'Aspect',
    summary: 'Hue is the way the ground faces; strength is how steep it is.',
    ends: ['Level', 'Steep'],
    unit: '°',
    diverging: false,
    range: [0, 30],
    contrast: 1,
    gamma: 1,
    ramp: [],
    settings: ['sunAltitude', 'exaggeration'],
    method: 'Horn 1981',
  },
  {
    id: 'local-relief',
    label: 'Banks and hollows',
    summary: 'The hills taken away, leaving what stands above (red) or below (blue) the ground round it.',
    ends: ['Sunk', 'Raised'],
    unit: 'm',
    diverging: true,
    range: [-0.5, 0.5],
    contrast: 1,
    gamma: 1,
    ramp: RELIEF_BLUE_RED,
    settings: ['radius'],
    method: 'Local relief model: after Hesse 2010, a Gaussian surface taken off',
  },
  {
    id: 'red-relief',
    label: 'Red relief',
    summary: 'Brighter is raised, redder is steeper. Reads the same from every side.',
    ends: ['Sunk', 'Raised'],
    unit: 'm',
    diverging: true,
    range: [-0.5, 0.5],
    contrast: 1,
    gamma: 1,
    ramp: [],
    settings: ['radius', 'exaggeration'],
    method: 'After Chiba, Kaneta and Suzuki 2008, on a local relief model',
  },
  {
    id: 'shaded-relief',
    label: 'Banks and hollows, shaded',
    summary: 'Banks and hollows with an eight-direction hillshade over them for the shape of the land.',
    ends: ['Sunk', 'Raised'],
    unit: 'm',
    diverging: true,
    range: [-0.5, 0.5],
    contrast: 1,
    gamma: 1,
    ramp: RELIEF_BLUE_RED,
    settings: ['radius', 'sunAltitude', 'exaggeration'],
    method: 'Local relief model × multi-direction hillshade',
  },
  {
    id: 'sky-view',
    label: 'Sky view',
    summary: 'How much sky each point sees: hollows, ditches and pits go dark.',
    ends: ['Enclosed', 'Open'],
    unit: '',
    diverging: false,
    range: [0.8, 1],
    contrast: 0.85,
    gamma: 1,
    ramp: GREY,
    settings: HORIZON,
    method: 'Sky-view factor: Zakšek, Oštir and Kokalj 2011',
  },
  {
    id: 'positive-openness',
    label: 'Openness, above',
    summary: 'How far up the horizon stands round each point: brings out crests and edges.',
    ends: ['Enclosed', 'Crests and edges'],
    unit: '°',
    diverging: false,
    range: [65, 90],
    contrast: 0.85,
    gamma: 1,
    ramp: GREY,
    settings: HORIZON,
    method: HORIZON_METHOD,
  },
  {
    id: 'negative-openness',
    label: 'Openness, below',
    summary: 'The same looking down: brings out the bottoms of ditches, gullies and pits.',
    ends: ['Crests and edges', 'Hollows'],
    unit: '°',
    diverging: false,
    range: [65, 90],
    contrast: 0.85,
    gamma: 1,
    ramp: GREY,
    settings: HORIZON,
    method: HORIZON_METHOD,
  },
  {
    id: 'openness-difference',
    label: 'Ridges and valleys',
    summary: 'Openness above less openness below: ridges and rims light, ditches and valleys dark.',
    ends: ['Ditches and hollows', 'Ridges and rims'],
    unit: '°',
    diverging: true,
    range: [-15, 15],
    contrast: 0.85,
    gamma: 0.85,
    ramp: GREY,
    settings: HORIZON,
    method: 'Yokoyama and others 2002; Chiba, Kaneta and Suzuki 2008',
  },
  {
    id: 'local-dominance',
    label: 'Local dominance',
    summary: 'How far each point looks down on the ground round it: very low, spread mounds.',
    ends: ['Overlooked', 'Looks down on its surroundings'],
    unit: '°',
    diverging: false,
    range: [2, 14],
    contrast: 0.85,
    gamma: 1,
    ramp: GREY,
    settings: ['dominanceInner', 'dominanceOuter', 'dominanceEye'],
    method: 'Hesse 2016',
  },
  {
    id: 'multi-scale-relief',
    label: 'Multi-scale relief',
    summary: 'Raised and sunk ground of a chosen size, from ruts to terraces.',
    ends: ['Sunk', 'Raised'],
    unit: 'm',
    diverging: true,
    range: [-0.3, 0.3],
    contrast: 0.9,
    gamma: 0.85,
    ramp: GREY,
    settings: ['featureMin', 'featureMax', 'featurePower', 'featureShading'],
    method: 'Orengo and Petrie 2018',
  },
  {
    id: 'topographic-position',
    label: 'Standing out, by size',
    summary: 'Blue stands out over 1–5 m, green over 5–50 m, red over 50–500 m; white at every size.',
    ends: ['Like its surroundings', 'Stands out'],
    unit: '',
    diverging: false,
    range: [0, 1],
    contrast: 1,
    gamma: 0.8,
    ramp: GREY,
    settings: ['positionScale', 'positionLightness'],
    method: 'Lindsay, Cockburn and Russell 2015; colours after Guyot, Hubert-Moy and Lorho 2018',
  },
] satisfies ReliefViewInfo[])

const VIEW_BY_ID = new Map(RELIEF_VIEWS.map((view) => [view.id, view]))

export function reliefViewInfo(view: ReliefView): ReliefViewInfo {
  const info = VIEW_BY_ID.get(view)
  if (!info) throw new Error(`Unknown relief view: ${String(view)}`)
  return info
}

export const isReliefView = (value: string): value is ReliefView => VIEW_BY_ID.has(value as ReliefView)

export interface ReliefPreset {
  id: string
  label: string
  summary: string
  settings: Partial<ReliefSettings> & { view: ReliefView }
  /** Multiplies the view's own contrast. */
  contrast?: number
}

/** Named starting points: one tap sets the view, the sun, the exaggeration and the radius. */
export const RELIEF_PRESETS: readonly ReliefPreset[] = Object.freeze([
  {
    id: 'combined',
    label: 'Combined',
    summary: 'The clearest single view of banks, ditches and mounds',
    settings: { view: 'combined' },
  },
  {
    id: 'overview',
    label: 'Overview',
    summary: 'The general lie of the land',
    settings: { view: 'multi-hillshade', sunAltitude: 35, exaggeration: 2 },
  },
  {
    id: 'earthworks',
    label: 'Earthworks',
    summary: 'Banks, ditches, old roads and terraces',
    settings: { view: 'red-relief', exaggeration: 2, radius: 10 },
    contrast: 1.2,
  },
  {
    id: 'low-sun',
    label: 'Low sun',
    summary: 'Faint, spread features on gentle ground',
    settings: { view: 'hillshade', sunAzimuth: 315, sunAltitude: 20, exaggeration: 3 },
  },
  {
    id: 'banks',
    label: 'Banks and hollows',
    summary: 'What is raised (red) and what is sunk (blue)',
    settings: { view: 'local-relief', radius: 20 },
    contrast: 1.2,
  },
  {
    id: 'hillshade',
    label: 'Hillshade',
    summary: 'One sun from the north-west, 45° up: the traditional view',
    settings: { view: 'hillshade', sunAzimuth: 315, sunAltitude: 45, exaggeration: 1 },
  },
] satisfies ReliefPreset[])

/**
 * How much work a view may do. `light` looks in fewer directions with shorter reach, for a phone;
 * the picture is the same to a glance and a little coarser close up.
 */
export type ReliefQuality = 'full' | 'light'

interface QualityLimits {
  directions: number
  steps: number
  dominanceDirections: number
  /** Most cells any view looks from a cell; wider windows are cut here (`reliefReach`). */
  reach: number
  positionRadii: readonly (readonly number[])[]
}

const LIMITS: Readonly<Record<ReliefQuality, QualityLimits>> = {
  full: {
    directions: 16,
    steps: 14,
    dominanceDirections: 24,
    reach: 360,
    positionRadii: [
      [1, 2, 3, 4, 5],
      [5, 10, 15, 20, 25, 30, 35, 40, 45, 50],
      [50, 100, 150, 200, 250, 300, 350, 400, 450, 500],
    ],
  },
  light: {
    directions: 8,
    steps: 6,
    dominanceDirections: 12,
    reach: 128,
    positionRadii: [
      [1, 3, 5],
      [5, 25, 50],
      [50, 250, 500],
    ],
  },
}

/** Horizon radii of the combined view, metres: general terrain and flat terrain. */
const COMBINED_NEAR = 10
const COMBINED_FAR = 20

function multiScaleRadii(settings: ReliefSettings, cell: number, reach: number) {
  const power = settings.featurePower >= 2 ? 2 : 1
  const min = Math.max(settings.featureMin, cell)
  const max = Math.max(settings.featureMax, min + cell)
  const first = Math.max(0, Math.floor(((min - cell) / (2 * cell)) ** (1 / power)) || 0)
  const last = Math.max(first + 1, Math.ceil(((max - cell) / (2 * cell)) ** (1 / power)))
  return { inner: Math.min(reach, first ** power), outer: Math.min(reach, last ** power), count: last - first }
}

const blurSigma = (settings: ReliefSettings, cell: number, reach: number) =>
  Math.min(Math.max(0.6, settings.radius / cell), reach / 3)

const positionRadii = (cell: number, limits: QualityLimits) =>
  limits.positionRadii.map((scale) => [
    ...new Set(scale.map((metres) => Math.min(limits.reach, Math.max(1, Math.round(metres / cell))))),
  ])

/**
 * Cells a view reads beyond the cell it measures: the padding a map tile needs so tiles meet
 * without a seam.
 */
export function reliefReach(settings: ReliefSettings, cellSizeMeters: number, quality: ReliefQuality = 'full'): number {
  const limits = LIMITS[quality],
    cell = cellSizeMeters
  const cells = (metres: number) => Math.min(limits.reach, Math.max(1, Math.ceil(metres / cell)))
  switch (settings.view) {
    case 'hillshade':
    case 'multi-hillshade':
    case 'slope':
    case 'aspect':
      return 1
    case 'local-relief':
    case 'red-relief':
    case 'shaded-relief':
      return Math.min(limits.reach, Math.ceil(blurSigma(settings, cell, limits.reach) * 3) + 1)
    case 'sky-view':
    case 'positive-openness':
    case 'negative-openness':
    case 'openness-difference':
      return cells(settings.radius)
    case 'combined':
      return cells(COMBINED_FAR)
    case 'local-dominance':
      return cells(Math.max(settings.dominanceOuter, settings.dominanceInner + Math.max(1, cell)))
    case 'multi-scale-relief':
      return Math.max(1, multiScaleRadii(settings, cell, limits.reach).outer)
    case 'topographic-position':
      return Math.max(...positionRadii(cell, limits).flat())
  }
}

/** The part of a padded raster to measure, in cells. */
export interface ReliefCrop {
  col: number
  row: number
  width: number
  height: number
}

/** What was measured, for the crop alone. NaN where the ground is missing. */
export interface ReliefValues {
  view: ReliefView
  width: number
  height: number
  /** The value the ramp shows, in the view's unit (`aspect`: the slope, with the facing in `facing`). */
  value: Float32Array
  /** Degrees, exaggerated as the view is: `red-relief`. */
  slope?: Float32Array
  /** 0..1 light laid under the colours: `aspect`, `shaded-relief`, `multi-scale-relief`. */
  shade?: Float32Array
  /** Degrees clockwise from north, downhill: `aspect`. */
  facing?: Float32Array
  /** `topographic-position` in colours: red (broad), green (medium), blue (small), 0..1 each. */
  channels?: Float32Array
}

const squareCell = (raster: TerrainRaster) =>
  typeof raster.cellSizeMeters === 'number'
    ? raster.cellSizeMeters
    : Math.sqrt(raster.cellSizeMeters[0] * raster.cellSizeMeters[1])

/** Within 1e-5 rad of `Math.atan`, several times faster over millions of cells. */
function atan(x: number): number {
  const t = x < 0 ? -x : x
  const inside = t > 1 ? 1 / t : t
  const s = inside * inside
  const a =
    inside * (0.99997726 + s * (-0.33262347 + s * (0.19354346 + s * (-0.11643287 + s * (0.05265332 - s * 0.0117212)))))
  const angle = t > 1 ? HALF_PI - a : a
  return x < 0 ? -angle : angle
}

/** Rise per metre east and north at every cell of the crop (Horn's eight neighbours). */
function gradients(raster: TerrainRaster, crop: ReliefCrop) {
  const { width, height, elevations: z } = raster
  const cell = squareCell(raster)
  const east = new Float32Array(crop.width * crop.height)
  const north = new Float32Array(crop.width * crop.height)
  const scale = 1 / (8 * cell)
  for (let j = 0, o = 0; j < crop.height; j++) {
    const row = crop.row + j
    const up = (row > 0 ? row - 1 : row) * width,
      here = row * width,
      down = (row < height - 1 ? row + 1 : row) * width
    // A grid's edge has one neighbour, so its step is half as long.
    const rowSpan = row > 0 && row < height - 1 ? 1 : 2
    for (let i = 0; i < crop.width; i++, o++) {
      const col = crop.col + i
      const left = col > 0 ? col - 1 : col,
        right = col < width - 1 ? col + 1 : col
      const centre = z[here + col]
      if (centre !== centre) {
        east[o] = north[o] = NaN
        continue
      }
      // A missing neighbour counts as level with the cell.
      const at = (index: number) => {
        const value = z[index]
        return value === value ? value : centre
      }
      const nw = at(up + left),
        n = at(up + col),
        ne = at(up + right)
      const w = at(here + left),
        e = at(here + right)
      const sw = at(down + left),
        s = at(down + col),
        se = at(down + right)
      east[o] = (ne + 2 * e + se - nw - 2 * w - sw) * scale * (col > 0 && col < width - 1 ? 1 : 2)
      north[o] = (nw + 2 * n + ne - sw - 2 * s - se) * scale * rowSpan
    }
  }
  return { east, north }
}

type Gradients = ReturnType<typeof gradients>

function shadeFrom({ east, north }: Gradients, azimuth: number, altitude: number, exaggeration: number): Float32Array {
  const out = new Float32Array(east.length)
  const sunEast = Math.sin(azimuth * RAD) * Math.cos(altitude * RAD) * exaggeration,
    sunNorth = Math.cos(azimuth * RAD) * Math.cos(altitude * RAD) * exaggeration,
    sunUp = Math.sin(altitude * RAD),
    z2 = exaggeration * exaggeration
  for (let i = 0; i < out.length; i++) {
    const gx = east[i],
      gy = north[i]
    const light = (sunUp - gx * sunEast - gy * sunNorth) / Math.sqrt((gx * gx + gy * gy) * z2 + 1)
    out[i] = light < 0 ? 0 : light
  }
  return out
}

function shadeAllRound(g: Gradients, settings: ReliefSettings): Float32Array {
  const out = new Float32Array(g.east.length)
  for (let k = 0; k < 8; k++) {
    const one = shadeFrom(g, settings.sunAzimuth + k * 45, settings.sunAltitude, settings.exaggeration)
    for (let i = 0; i < out.length; i++) out[i] += one[i] / 8
  }
  return out
}

function slopeFrom({ east, north }: Gradients, exaggeration: number): Float32Array {
  const out = new Float32Array(east.length)
  for (let i = 0; i < out.length; i++)
    out[i] = atan(Math.sqrt(east[i] * east[i] + north[i] * north[i]) * exaggeration) / RAD
  return out
}

function facingFrom({ east, north }: Gradients): Float32Array {
  const out = new Float32Array(east.length)
  for (let i = 0; i < out.length; i++) {
    const angle = Math.atan2(-east[i], -north[i]) / RAD
    out[i] = angle < 0 ? angle + 360 : angle
  }
  return out
}

/** One direction's samples: the cell offset and 1 / its distance in metres, nearest first. */
interface Spoke {
  cols: Int32Array
  rows: Int32Array
  offsets: Int32Array
  inverse: Float64Array
  /** How many of them lie within the near radius. */
  near: number
}

/** Horizon spokes with samples close together near the cell and further apart away from it. */
function horizonSpokes(
  width: number,
  cell: number,
  radius: number,
  nearRadius: number,
  limits: QualityLimits,
): Spoke[] {
  const far = Math.min(limits.reach, radius / cell)
  return Array.from({ length: limits.directions }, (_, k) => {
    const angle = (k / limits.directions) * 2 * Math.PI
    const samples = new Map<string, { col: number; row: number; metres: number }>()
    for (let s = 1; s <= limits.steps; s++) {
      const distance = Math.max(1, far * (s / limits.steps) ** 1.6)
      const col = Math.round(Math.cos(angle) * distance),
        row = Math.round(Math.sin(angle) * distance)
      samples.set(`${col},${row}`, { col, row, metres: Math.hypot(col, row) * cell })
    }
    return spoke([...samples.values()], width, nearRadius + cell / 2)
  })
}

function spoke(list: { col: number; row: number; metres: number }[], width: number, near: number): Spoke {
  list.sort((a, b) => a.metres - b.metres)
  return {
    cols: Int32Array.from(list, (s) => s.col),
    rows: Int32Array.from(list, (s) => s.row),
    offsets: Int32Array.from(list, (s) => s.row * width + s.col),
    inverse: Float64Array.from(list, (s) => 1 / s.metres),
    near: list.filter((s) => s.metres <= near).length,
  }
}

/** Runs `measure` on each cell of the crop that has ground, saying whether its whole reach is inside. */
function eachCell(
  raster: TerrainRaster,
  crop: ReliefCrop,
  reach: number,
  measure: (out: number, index: number, col: number, row: number, inside: boolean) => void,
  missing: (out: number) => void,
) {
  const { width, height, elevations: z } = raster
  for (let j = 0, o = 0; j < crop.height; j++) {
    const row = crop.row + j
    const rowInside = row >= reach && row < height - reach
    for (let i = 0; i < crop.width; i++, o++) {
      const col = crop.col + i,
        index = row * width + col
      if (z[index] !== z[index]) missing(o)
      else measure(o, index, col, row, rowInside && col >= reach && col < width - reach)
    }
  }
}

const reachOf = (spokes: readonly Spoke[]) =>
  Math.max(...spokes.map((s) => Math.max(...s.cols.map(Math.abs), ...s.rows.map(Math.abs))))

type HorizonKind = 'sky-view' | 'positive-openness' | 'negative-openness' | 'openness-difference'

function horizons(
  raster: TerrainRaster,
  crop: ReliefCrop,
  kind: HorizonKind,
  settings: ReliefSettings,
  limits: QualityLimits,
): Float32Array {
  const { width, height, elevations: z } = raster
  const spokes = horizonSpokes(width, squareCell(raster), settings.radius, 0, limits)
  const out = new Float32Array(crop.width * crop.height)
  const ve = settings.exaggeration
  eachCell(
    raster,
    crop,
    reachOf(spokes),
    (o, index, col, row, inside) => {
      const h0 = z[index]
      let sum = 0
      for (const { cols, rows, offsets, inverse } of spokes) {
        let high = -Infinity,
          low = Infinity
        for (let s = 0; s < offsets.length; s++) {
          if (!inside) {
            const c = col + cols[s],
              r = row + rows[s]
            if (c < 0 || r < 0 || c >= width || r >= height) continue
          }
          // A comparison with NaN is false, so missing ground is passed over.
          const rise = (z[index + offsets[s]] - h0) * inverse[s]
          if (rise > high) high = rise
          if (rise < low) low = rise
        }
        if (high === -Infinity) high = low = 0
        if (kind === 'sky-view') {
          const t = high * ve
          if (t > 0) sum += t / Math.sqrt(1 + t * t)
        } else if (kind === 'positive-openness') sum += HALF_PI - atan(high * ve)
        else if (kind === 'negative-openness') sum += HALF_PI + atan(low * ve)
        else sum -= 0.5 * (atan(high * ve) + atan(low * ve))
      }
      const mean = sum / spokes.length
      out[o] = kind === 'sky-view' ? 1 - mean : mean / RAD
    },
    (o) => (out[o] = NaN),
  )
  return out
}

const unit = (value: number) => (value < 0 ? 0 : value > 1 ? 1 : value)

/** One layer stack of the combined view: hillshade, slope, positive openness, sky view. */
function vat(shade: number, slope: number, open: number, sky: number, flat: boolean): number {
  const steepest = flat ? 15 : 50,
    openLow = flat ? 85 : 68,
    skyLow = flat ? 0.9 : 0.7
  let base = unit(shade)
  // Slope, luminosity at 50%.
  base = 0.5 * (1 - unit(slope / steepest)) + 0.5 * base
  // Openness, overlay at 50%.
  const a = unit((open - openLow) / (93 - openLow))
  const overlay = base > 0.5 ? 1 - (1 - 2 * (base - 0.5)) * (1 - a) : 2 * base * a
  base = 0.5 * overlay + 0.5 * base
  // Sky view, multiply at 25%.
  return 0.25 * unit((sky - skyLow) / (1 - skyLow)) * base + 0.75 * base
}

/** Kokalj and Somrak's blend for general and for flat ground, half of each; true heights, one fixed sun. */
function combined(raster: TerrainRaster, crop: ReliefCrop, limits: QualityLimits): Float32Array {
  const { width, height, elevations: z } = raster
  const spokes = horizonSpokes(width, squareCell(raster), COMBINED_FAR, COMBINED_NEAR, limits)
  const g = gradients(raster, crop)
  const high35 = shadeFrom(g, 315, 35, 1),
    low15 = shadeFrom(g, 315, 15, 1),
    slope = slopeFrom(g, 1)
  const out = new Float32Array(crop.width * crop.height)
  eachCell(
    raster,
    crop,
    reachOf(spokes),
    (o, index, col, row, inside) => {
      const h0 = z[index]
      let sky1 = 0,
        open1 = 0,
        sky2 = 0,
        open2 = 0
      for (const { cols, rows, offsets, inverse, near } of spokes) {
        let high = -Infinity,
          nearHigh = -Infinity
        for (let s = 0; s < offsets.length; s++) {
          if (s === near) nearHigh = high
          if (!inside) {
            const c = col + cols[s],
              r = row + rows[s]
            if (c < 0 || r < 0 || c >= width || r >= height) continue
          }
          const rise = (z[index + offsets[s]] - h0) * inverse[s]
          if (rise > high) high = rise
        }
        if (near >= offsets.length) nearHigh = high
        if (high === -Infinity) high = 0
        if (nearHigh === -Infinity) nearHigh = 0
        if (nearHigh > 0) sky1 += nearHigh / Math.sqrt(1 + nearHigh * nearHigh)
        if (high > 0) sky2 += high / Math.sqrt(1 + high * high)
        open1 += HALF_PI - atan(nearHigh)
        open2 += HALF_PI - atan(high)
      }
      const n = spokes.length
      out[o] =
        0.5 * vat(high35[o], slope[o], open1 / n / RAD, 1 - sky1 / n, false) +
        0.5 * vat(low15[o], slope[o], open2 / n / RAD, 1 - sky2 / n, true)
    },
    (o) => (out[o] = NaN),
  )
  return out
}

/** Mean angle down to the ground on rings round each cell, from an eye a little above it. */
function localDominance(
  raster: TerrainRaster,
  crop: ReliefCrop,
  settings: ReliefSettings,
  limits: QualityLimits,
): Float32Array {
  const { width, height, elevations: z } = raster
  const cell = squareCell(raster)
  const step = Math.max(1, cell)
  const outer = Math.min(limits.reach * cell, Math.max(settings.dominanceOuter, settings.dominanceInner + step))
  const spokes = Array.from({ length: limits.dominanceDirections }, (_, k) => {
    const angle = (k / limits.dominanceDirections) * 2 * Math.PI
    const list: { col: number; row: number; metres: number }[] = []
    for (let metres = settings.dominanceInner; metres <= outer + 1e-3 && list.length < 64; metres += step) {
      const col = Math.round((Math.cos(angle) * metres) / cell),
        row = Math.round((Math.sin(angle) * metres) / cell)
      if (col || row) list.push({ col, row, metres: Math.hypot(col, row) * cell })
    }
    return spoke(list, width, 0)
  })
  const out = new Float32Array(crop.width * crop.height)
  eachCell(
    raster,
    crop,
    reachOf(spokes),
    (o, index, col, row, inside) => {
      const eye = z[index] + settings.dominanceEye
      let sum = 0,
        count = 0
      for (const { cols, rows, offsets, inverse } of spokes)
        for (let s = 0; s < offsets.length; s++) {
          if (!inside) {
            const c = col + cols[s],
              r = row + rows[s]
            if (c < 0 || r < 0 || c >= width || r >= height) continue
          }
          const ground = z[index + offsets[s]]
          if (ground !== ground) continue
          sum += atan((eye - ground) * inverse[s])
          count++
        }
      out[o] = count ? sum / count / RAD : 0
    },
    (o) => (out[o] = NaN),
  )
  return out
}

/** One pass of a running mean along rows or columns; missing cells carry no weight. */
function boxPass(
  value: Float64Array,
  weight: Float64Array,
  width: number,
  height: number,
  radius: number,
  alongRows: boolean,
) {
  const lines = alongRows ? height : width,
    length = alongRows ? width : height,
    stride = alongRows ? 1 : width,
    lineStride = alongRows ? width : 1
  const line = new Float64Array(length),
    lineWeight = new Float64Array(length)
  const norm = 1 / (2 * radius + 1)
  for (let l = 0; l < lines; l++) {
    const start = l * lineStride
    for (let i = 0; i < length; i++) {
      line[i] = value[start + i * stride]
      lineWeight[i] = weight[start + i * stride]
    }
    let sum = 0,
      total = 0
    for (let i = 0; i < Math.min(radius, length); i++) {
      sum += line[i]
      total += lineWeight[i]
    }
    for (let i = 0; i < length; i++) {
      if (i + radius < length) {
        sum += line[i + radius]
        total += lineWeight[i + radius]
      }
      if (i - radius - 1 >= 0) {
        sum -= line[i - radius - 1]
        total -= lineWeight[i - radius - 1]
      }
      value[start + i * stride] = sum * norm
      weight[start + i * stride] = total * norm
    }
  }
}

/** Heights as value × weight pairs about a reference, so running sums stay exact. */
function weighted(raster: TerrainRaster) {
  const { elevations: z } = raster
  const count = raster.width * raster.height
  const value = new Float64Array(count),
    weight = new Float64Array(count)
  let reference = 0
  for (let i = 0; i < count; i++)
    if (z[i] === z[i]) {
      reference = z[i]
      break
    }
  for (let i = 0; i < count; i++)
    if (z[i] === z[i]) {
      value[i] = z[i] - reference
      weight[i] = 1
    }
  return { value, weight, reference }
}

function smoothed(raster: TerrainRaster, radii: readonly number[]): Float32Array {
  const { width, height } = raster
  const { value, weight, reference } = weighted(raster)
  for (const radius of radii) {
    if (radius < 1) continue
    boxPass(value, weight, width, height, radius, true)
    boxPass(value, weight, width, height, radius, false)
  }
  const out = new Float32Array(value.length)
  for (let i = 0; i < out.length; i++) out[i] = weight[i] > 1e-9 ? value[i] / weight[i] + reference : NaN
  return out
}

/** Three running means whose joint spread is a Gaussian's of `sigma` cells. */
function gaussianBoxes(sigma: number): number[] {
  const variance = 12 * sigma * sigma
  let lower = Math.floor(Math.sqrt(variance / 3 + 1))
  if (lower % 2 === 0) lower--
  const narrow = Math.round((variance - 3 * lower * lower - 12 * lower - 9) / (-4 * lower - 4))
  return [0, 1, 2].map((i) => ((i < narrow ? lower : lower + 2) - 1) / 2)
}

/** The ground's broad surface: a Gaussian mean of `sigma` cells, missing cells passed over. */
export function smoothedGround(raster: TerrainRaster, sigma: number): Float32Array {
  return smoothed(raster, gaussianBoxes(sigma))
}

function cropped(values: Float32Array, width: number, crop: ReliefCrop): Float32Array {
  const out = new Float32Array(crop.width * crop.height)
  for (let j = 0; j < crop.height; j++) {
    const from = (crop.row + j) * width + crop.col
    out.set(values.subarray(from, from + crop.width), j * crop.width)
  }
  return out
}

function localRelief(raster: TerrainRaster, crop: ReliefCrop, settings: ReliefSettings, limits: QualityLimits) {
  const broad = cropped(
    smoothedGround(raster, blurSigma(settings, squareCell(raster), limits.reach)),
    raster.width,
    crop,
  )
  return subtractFromGround(raster, crop, broad)
}

function subtractFromGround(raster: TerrainRaster, crop: ReliefCrop, surface: Float32Array): Float32Array {
  for (let j = 0, o = 0; j < crop.height; j++)
    for (let i = 0; i < crop.width; i++, o++)
      surface[o] = raster.elevations[(crop.row + j) * raster.width + crop.col + i] - surface[o]
  return surface
}

function multiScaleRelief(raster: TerrainRaster, crop: ReliefCrop, settings: ReliefSettings, limits: QualityLimits) {
  const { inner, outer, count } = multiScaleRadii(settings, squareCell(raster), limits.reach)
  // The published sum of differences between successive surfaces cancels to its first less its last.
  const wide = cropped(smoothed(raster, [outer]), raster.width, crop)
  if (inner < 1) {
    subtractFromGround(raster, crop, wide)
    for (let i = 0; i < wide.length; i++) wide[i] /= count
    return wide
  }
  const narrow = cropped(smoothed(raster, [inner]), raster.width, crop)
  for (let j = 0, o = 0; j < crop.height; j++)
    for (let i = 0; i < crop.width; i++, o++) {
      const ground = raster.elevations[(crop.row + j) * raster.width + crop.col + i]
      wide[o] = ground === ground ? (narrow[o] - wide[o]) / count : NaN
    }
  return wide
}

/**
 * Metres: ground flatter than this is taken to vary this much. The published measure divides by the
 * local deviation alone, which on still water makes a feature of every rounded centimetre.
 */
const FLAT_DEVIATION = 0.05

/** Red (broad), green (medium), blue (small): how many local standard deviations a cell stands out. */
function topographicPosition(
  raster: TerrainRaster,
  crop: ReliefCrop,
  settings: ReliefSettings,
  limits: QualityLimits,
): Float32Array {
  const { width, height, elevations: z } = raster
  const scales = positionRadii(squareCell(raster), limits)
  const { value, weight } = weighted(raster)
  const across = width + 1
  const sum = new Float64Array(across * (height + 1)),
    squares = new Float64Array(across * (height + 1)),
    counts = new Float64Array(across * (height + 1))
  for (let row = 0; row < height; row++) {
    let a = 0,
      b = 0,
      c = 0
    for (let col = 0; col < width; col++) {
      const v = value[row * width + col]
      a += v
      b += v * v
      c += weight[row * width + col]
      const o = (row + 1) * across + col + 1
      sum[o] = sum[o - across] + a
      squares[o] = squares[o - across] + b
      counts[o] = counts[o - across] + c
    }
  }
  const out = new Float32Array(crop.width * crop.height * 3)
  for (let j = 0, o = 0; j < crop.height; j++) {
    const row = crop.row + j
    for (let i = 0; i < crop.width; i++, o += 3) {
      const col = crop.col + i,
        index = row * width + col
      if (z[index] !== z[index]) {
        out[o] = out[o + 1] = out[o + 2] = NaN
        continue
      }
      for (let s = 0; s < 3; s++) {
        let most = 0
        for (const radius of scales[s]) {
          const top = Math.max(0, row - radius) * across,
            bottom = Math.min(height, row + radius + 1) * across
          const left = Math.max(0, col - radius),
            right = Math.min(width, col + radius + 1)
          const n = counts[bottom + right] - counts[top + right] - counts[bottom + left] + counts[top + left]
          if (n < 3) continue
          const mean = (sum[bottom + right] - sum[top + right] - sum[bottom + left] + sum[top + left]) / n
          const variance =
            (squares[bottom + right] - squares[top + right] - squares[bottom + left] + squares[top + left]) / n -
            mean * mean
          const deviation = Math.abs(value[index] - mean) / Math.max(FLAT_DEVIATION, Math.sqrt(Math.max(0, variance)))
          if (deviation > most) most = deviation
        }
        out[o + 2 - s] = 1 - Math.exp(-settings.positionLightness * most)
      }
    }
  }
  return out
}

/**
 * Measures one view over `crop` (default the whole raster). Give the raster `reliefReach` cells of
 * padding round the crop where the ground goes on, or the outermost cells look at less ground than
 * the rest.
 */
export function reliefValues(
  raster: TerrainRaster,
  settings: ReliefSettings,
  options: { crop?: ReliefCrop; quality?: ReliefQuality } = {},
): ReliefValues {
  const crop = options.crop ?? { col: 0, row: 0, width: raster.width, height: raster.height }
  if (crop.col < 0 || crop.row < 0 || crop.col + crop.width > raster.width || crop.row + crop.height > raster.height)
    throw new Error('A relief crop must lie inside its raster')
  const limits = LIMITS[options.quality ?? 'full']
  const base = { view: settings.view, width: crop.width, height: crop.height }
  switch (settings.view) {
    case 'hillshade': {
      const g = gradients(raster, crop)
      return { ...base, value: shadeFrom(g, settings.sunAzimuth, settings.sunAltitude, settings.exaggeration) }
    }
    case 'multi-hillshade':
      return { ...base, value: shadeAllRound(gradients(raster, crop), settings) }
    case 'slope':
      return { ...base, value: slopeFrom(gradients(raster, crop), settings.exaggeration) }
    case 'aspect': {
      const g = gradients(raster, crop)
      return {
        ...base,
        value: slopeFrom(g, settings.exaggeration),
        facing: facingFrom(g),
        shade: shadeAllRound(g, settings),
      }
    }
    case 'local-relief':
      return { ...base, value: localRelief(raster, crop, settings, limits) }
    case 'red-relief':
      return {
        ...base,
        value: localRelief(raster, crop, settings, limits),
        slope: slopeFrom(gradients(raster, crop), settings.exaggeration),
      }
    case 'shaded-relief':
      return {
        ...base,
        value: localRelief(raster, crop, settings, limits),
        shade: shadeAllRound(gradients(raster, crop), settings),
      }
    case 'sky-view':
    case 'positive-openness':
    case 'negative-openness':
    case 'openness-difference':
      return { ...base, value: horizons(raster, crop, settings.view, settings, limits) }
    case 'combined':
      return { ...base, value: combined(raster, crop, limits) }
    case 'local-dominance':
      return { ...base, value: localDominance(raster, crop, settings, limits) }
    case 'multi-scale-relief':
      return {
        ...base,
        value: multiScaleRelief(raster, crop, settings, limits),
        ...(settings.featureShading ? { shade: shadeAllRound(gradients(raster, crop), settings) } : {}),
      }
    case 'topographic-position': {
      const channels = topographicPosition(raster, crop, settings, limits)
      const value = new Float32Array(crop.width * crop.height)
      const pick = { broad: 0, medium: 1, small: 2 }[settings.positionScale as 'broad' | 'medium' | 'small']
      for (let i = 0; i < value.length; i++)
        value[i] =
          pick === undefined
            ? Math.max(channels[i * 3], channels[i * 3 + 1], channels[i * 3 + 2])
            : channels[i * 3 + pick]
      return settings.positionScale === 'colours' ? { ...base, value, channels } : { ...base, value }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Colour

/** Everything that changes how measured values are drawn. */
export interface ReliefLook {
  /** Values at the two ends of the ramp. A diverging view keeps zero in the middle. */
  range: readonly [low: number, high: number]
  gamma: number
  /** Colours from low to high, `#rrggbb`; two or more. Views with colours of their own ignore it. */
  ramp: readonly string[]
  /** Metres: ground below this is drawn as if under water. */
  waterLevel?: number | null
  /** Drawn for red-cyan glasses (`anaglyph.ts`). */
  anaglyph?: ReliefAnaglyph | null
}

export interface ReliefAnaglyph {
  /** Metres: ground at this height lies at the screen; higher ground stands out of it. */
  referenceElevation: number
  /** 1 to 4; 2 is medium. */
  strength: number
  /** High ground sinks instead, for a reader who sees banks as ditches. */
  invert?: boolean
}

export const reliefLook = (view: ReliefView): ReliefLook => {
  const { range, gamma, ramp } = reliefViewInfo(view)
  return { range, gamma, ramp: ramp.length ? ramp : GREY }
}

function hexBytes(color: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(color.trim())
  if (!match) throw new Error(`Relief ramp colours must be #rrggbb, got "${color}"`)
  const value = parseInt(match[1], 16)
  return [value >> 16, (value >> 8) & 255, value & 255]
}

const RAMP_STEPS = 512

const rampBytes = (colors: readonly string[]): Uint8ClampedArray => {
  if (colors.length < 2) throw new Error('A relief ramp needs two colours or more')
  const stops = colors.map(hexBytes)
  const out = new Uint8ClampedArray(RAMP_STEPS * 3)
  for (let i = 0; i < RAMP_STEPS; i++) {
    const at = (i / (RAMP_STEPS - 1)) * (stops.length - 1)
    const k = Math.min(stops.length - 2, Math.floor(at))
    for (let c = 0; c < 3; c++) out[i * 3 + c] = stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (at - k)
  }
  return out
}

/**
 * RGBA bytes (straight alpha) for measured values; clear where the ground is missing. Pass the
 * elevations of the same cells to draw a `waterLevel`.
 */
export function reliefRgba(values: ReliefValues, look: ReliefLook, elevations?: ArrayLike<number>): Uint8ClampedArray {
  const { view, value, slope, shade, facing, channels } = values
  const { diverging } = reliefViewInfo(view)
  const [low, high] = look.range
  const above = Math.max(high, 1e-6),
    below = Math.min(low, -1e-6),
    span = Math.max(high - low, 1e-6)
  const { gamma } = look
  const water = look.waterLevel ?? null
  if (water !== null && !elevations) throw new Error('A relief water level needs the elevations')
  const ramp = rampBytes(look.ramp)
  const out = new Uint8ClampedArray(value.length * 4)
  for (let i = 0, o = 0; i < value.length; i++, o += 4) {
    const v = value[i]
    if (v !== v) continue
    let t = diverging ? 0.5 + 0.5 * (v >= 0 ? Math.min(1, v / above) : -Math.min(1, v / below)) : unit((v - low) / span)
    if (gamma !== 1) t = t ** gamma
    let r: number, g: number, b: number
    if (channels) {
      r = 255 * channels[i * 3] ** gamma
      g = 255 * channels[i * 3 + 1] ** gamma
      b = 255 * channels[i * 3 + 2] ** gamma
    } else if (facing) {
      const light = 255 * (0.35 + 0.65 * shade![i])
      const hue = facing[i] / 60
      const channel = (n: number) => {
        const k = (n + hue) % 6
        return light * (1 - t * unit(Math.min(k, 4 - k)))
      }
      r = channel(5)
      g = channel(3)
      b = channel(1)
    } else if (slope) {
      const steep = unit(slope[i] / 40)
      r = 255 * t
      g = r * (1 - 0.8 * steep)
      b = r * (1 - 0.95 * steep)
    } else {
      const k = Math.round(t * (RAMP_STEPS - 1)) * 3
      r = ramp[k]
      g = ramp[k + 1]
      b = ramp[k + 2]
      if (shade) {
        if (view === 'shaded-relief') {
          const light = 0.3 + 0.7 * shade[i]
          r *= light
          g *= light
          b *= light
        } else {
          const light = 0.3 * 255 * shade[i]
          r = 0.7 * r + light
          g = 0.7 * g + light
          b = 0.7 * b + light
        }
      }
    }
    if (water !== null && elevations![i] < water) {
      // Pale at the edge, deep blue from 3 m down.
      const depth = unit((water - elevations![i]) / 3),
        cover = 0.55 + 0.3 * depth
      r += (107 - 92 * depth - r) * cover
      g += (173 - 104 * depth - g) * cover
      b += (235 - 87 * depth - b) * cover
    }
    out[o] = r
    out[o + 1] = g
    out[o + 2] = b
    out[o + 3] = 255
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Contrast

/**
 * The range that leaves the lowest and highest `clip` share of the values at the ends of the ramp
 * (default 2% each); the same distance either side of zero for a diverging view. Null with too
 * little ground to judge by.
 */
export function reliefStretch(values: ReliefValues, clip = 0.02): [low: number, high: number] | null {
  const present = values.value.filter((v) => v === v)
  if (present.length < 64) return null
  present.sort()
  const at = (share: number) => present[Math.round(share * (present.length - 1))]
  const low = at(clip),
    high = at(1 - clip)
  if (reliefViewInfo(values.view).diverging) {
    const most = Math.max(Math.abs(low), Math.abs(high), 1e-3)
    return [-most, most]
  }
  return high - low > 1e-4 ? [low, high] : null
}

/** A stretch made softer (contrast under 1) or harder (over 1) about its middle. */
export function withContrast(range: readonly [number, number], contrast: number): [number, number] {
  const middle = (range[0] + range[1]) / 2,
    half = (range[1] - range[0]) / 2 / Math.max(0.05, contrast)
  return [middle - half, middle + half]
}

/**
 * The next automatic range, or the one in use when the new one is close to it. A range is part of
 * a tile's address, so a pan that barely changes the ground must not redraw every tile. New ranges
 * are rounded to two figures of their width for the same reason.
 */
export function steadyRange(
  current: readonly [number, number] | null,
  next: readonly [number, number],
  tolerance = 0.2,
): readonly [number, number] {
  const width = next[1] - next[0]
  if (current) {
    const slack = tolerance * Math.max(width, current[1] - current[0])
    if (Math.abs(current[0] - next[0]) <= slack && Math.abs(current[1] - next[1]) <= slack) return current
  }
  const step = 10 ** (Math.floor(Math.log10(width)) - 1)
  const digits = Math.max(0, -Math.floor(Math.log10(step)))
  const round = (value: number) => Number((Math.round(value / step) * step).toFixed(digits))
  return [round(next[0]), round(next[1])]
}

// ---------------------------------------------------------------------------------------------
// Rounded heights

/**
 * Heights with the steps of a rounded source smoothed out. Some elevation tiles store heights to
 * the nearest 6 or 12 cm, which draws level ground as terraces once it is shaded. Each cell moves
 * towards the mean of its neighbours, but never further than the rounding could have moved it (half
 * a step), so steep ground and real edges stay as they were.
 */
export function softenRounding(raster: TerrainRaster, step: number, passes = 4): Float32Array {
  const { width, height } = raster
  const source = Float32Array.from({ length: width * height }, (_, i) => raster.elevations[i])
  if (!(step > 0)) return source
  const half = step / 2
  let from = source.slice(),
    to = new Float32Array(source.length)
  for (let pass = 0; pass < passes; pass++) {
    for (let row = 0; row < height; row++)
      for (let col = 0; col < width; col++) {
        const i = row * width + col,
          here = from[i]
        if (here !== here) {
          to[i] = NaN
          continue
        }
        let sum = 4 * here,
          weight = 4
        const add = (value: number, w: number) => {
          if (value === value) {
            sum += value * w
            weight += w
          }
        }
        if (col > 0) add(from[i - 1], 2)
        if (col < width - 1) add(from[i + 1], 2)
        if (row > 0) {
          add(from[i - width], 2)
          if (col > 0) add(from[i - width - 1], 1)
          if (col < width - 1) add(from[i - width + 1], 1)
        }
        if (row < height - 1) {
          add(from[i + width], 2)
          if (col > 0) add(from[i + width - 1], 1)
          if (col < width - 1) add(from[i + width + 1], 1)
        }
        const mean = sum / weight
        to[i] = mean < source[i] - half ? source[i] - half : mean > source[i] + half ? source[i] + half : mean
      }
    const swap = from
    from = to
    to = swap
  }
  return from
}
