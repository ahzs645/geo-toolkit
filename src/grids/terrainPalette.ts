/** Shared terrain ramps and pixel writers. Requires no canvas or browser. */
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
  const degrees = aspectDegrees(eastGradient, northGradient)
  return Number.isNaN(degrees) ? { state: 'flat', degrees: null } : { state: 'aspect', degrees }
}
/** {@link terrainAspectFromGradient}'s bearing for a finite gradient, NaN where it is flat. */
function aspectDegrees(eastGradient: number, northGradient: number): number {
  if (Math.hypot(eastGradient, northGradient) <= 1e-10) return NaN
  return ((Math.atan2(-eastGradient, -northGradient) * 180) / Math.PI + 360) % 360
}

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
export type Color = [number, number, number]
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

type ColorTarget = { [channel: number]: number }
/**
 * Writes the colour `t` of the way from `a` to `b` at `target[offset…offset + 2]`. Write in
 * place to avoid allocating an array at every pixel.
 */
function mixInto(target: ColorTarget, offset: number, a: Color, b: Color, t: number) {
  target[offset] = Math.round(a[0] + (b[0] - a[0]) * t)
  target[offset + 1] = Math.round(a[1] + (b[1] - a[1]) * t)
  target[offset + 2] = Math.round(a[2] + (b[2] - a[2]) * t)
}
function copyInto(target: ColorTarget, offset: number, color: Color) {
  target[offset] = color[0]
  target[offset + 1] = color[1]
  target[offset + 2] = color[2]
}
export function slopeInto(target: ColorTarget, offset: number, degrees: number) {
  let upper = -1
  for (let i = 0; i < slopeColors.length; i++)
    if (slopeColors[i].value >= degrees) {
      upper = i
      break
    }
  if (upper <= 0) return copyInto(target, offset, slopeColors[upper === 0 ? 0 : slopeColors.length - 1].rgb)
  const a = slopeColors[upper - 1],
    b = slopeColors[upper]
  mixInto(target, offset, a.rgb, b.rgb, (degrees - a.value) / (b.value - a.value))
}
export function elevationInto(target: ColorTarget, offset: number, value: number, min: number, max: number) {
  const position = clamp((value - min) / Math.max(0.01, max - min), 0, 1) * (elevationColors.length - 1)
  const index = Math.min(elevationColors.length - 2, Math.floor(position))
  mixInto(target, offset, elevationColors[index], elevationColors[index + 1], position - index)
}
/** Write RGB for a finite gradient, using the neutral colour on flat ground. */
export function aspectInto(target: ColorTarget, offset: number, eastGradient: number, northGradient: number) {
  const degrees = aspectDegrees(eastGradient, northGradient)
  if (Number.isNaN(degrees)) return copyInto(target, offset, flatAspectColor)
  const index = Math.min(aspectColors.length - 2, Math.floor(degrees / 45))
  const a = aspectColors[index],
    b = aspectColors[index + 1]
  mixInto(target, offset, a.rgb, b.rgb, (degrees - a.value) / (b.value - a.value))
}
/** RGB value on the terrain slope ramp. */
export const terrainSlopeColor = (degrees: number): Color => {
  const color: Color = [0, 0, 0]
  slopeInto(color, 0, degrees)
  return color
}
export const terrainElevationColor = (value: number, min: number, max: number): Color => {
  const color: Color = [0, 0, 0]
  elevationInto(color, 0, value, min, max)
  return color
}
