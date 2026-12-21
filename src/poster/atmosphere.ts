/**
 * Artistic light and weather over a poster's map: the sun's colour at a time of day and rain,
 * snow, fog or cloud shadows. A preview of mood, not a forecast.
 */
import type { PosterRect } from './layout.js'

type Context = CanvasRenderingContext2D

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

export interface AtmosphereLight {
  /** rgb of the light's tint. */
  tint: [number, number, number]
  /** Opacity of the tint (multiplied over the map), 0–1. */
  tintAlpha: number
  /** Opacity of the low sun's glow from its side of the map, 0–1. */
  glow: number
}

/** The tint and glow for the sun at `altitude` degrees: neutral by day, warm near the horizon, blue to night. */
export function atmosphereLight(altitude: number, strength = 1): AtmosphereLight {
  const warm = clamp01(1 - Math.abs(altitude - 1) / 7)
  const dark = clamp01((-altitude - 2) / 14)
  const mix = (a: number, b: number) => Math.round(a + (b - a) * dark)
  const s = clamp01(strength)
  return {
    tint: [mix(255, 22), mix(168, 34), mix(96, 86)],
    tintAlpha: s * Math.min(0.78, 0.34 * warm + 0.72 * dark),
    glow: s * warm * 0.42 * (1 - dark),
  }
}

export interface PaintAtmosphereOptions {
  /** Sun altitude and azimuth in degrees (see `sunPosition` in `/calculations`). */
  sunAltitude: number
  sunAzimuth: number
  /** The map's bearing, so the glow comes from the sun's side of the picture. */
  bearing?: number
  /** 0–1 (default 1). */
  strength?: number
}

/** Tint the map in `rect` for the time of day. */
export function paintAtmosphere(context: Context, rect: PosterRect, options: PaintAtmosphereOptions) {
  const light = atmosphereLight(options.sunAltitude, options.strength ?? 1)
  context.save()
  context.beginPath()
  context.rect(rect.x, rect.y, rect.width, rect.height)
  context.clip()
  if (light.tintAlpha > 0.001) {
    context.globalCompositeOperation = 'multiply'
    context.fillStyle = `rgba(${light.tint.join(', ')}, ${light.tintAlpha})`
    context.fillRect(rect.x, rect.y, rect.width, rect.height)
  }
  if (light.glow > 0.001) {
    const angle = ((options.sunAzimuth - (options.bearing ?? 0)) * Math.PI) / 180
    const reach = Math.max(rect.width, rect.height)
    const cx = rect.x + rect.width / 2 + Math.sin(angle) * reach * 0.62
    const cy = rect.y + rect.height / 2 - Math.cos(angle) * reach * 0.62
    const gradient = context.createRadialGradient(cx, cy, 0, cx, cy, reach)
    gradient.addColorStop(0, `rgba(255, 196, 120, ${light.glow})`)
    gradient.addColorStop(0.55, `rgba(255, 170, 110, ${light.glow * 0.35})`)
    gradient.addColorStop(1, 'rgba(255, 160, 100, 0)')
    context.globalCompositeOperation = 'screen'
    context.fillStyle = gradient
    context.fillRect(rect.x, rect.y, rect.width, rect.height)
  }
  context.restore()
}

export type PosterWeather = 'clear' | 'clouds' | 'rain' | 'snow' | 'fog'

export const POSTER_WEATHER: readonly { id: PosterWeather; label: string }[] = [
  { id: 'clear', label: 'Clear' },
  { id: 'clouds', label: 'Clouds' },
  { id: 'rain', label: 'Rain' },
  { id: 'snow', label: 'Snow' },
  { id: 'fog', label: 'Fog' },
]

/**
 * Typical weather for a latitude and month, by rough climate rules (no forecast, temperature or
 * elevation data): snow in high-latitude winters, rain in mid-latitude winters and tropical wet
 * seasons, fog in temperate autumns.
 */
export function seasonalWeather(lat: number, month: number): { weather: PosterWeather; reason: string } {
  if (!(Number.isInteger(month) && month >= 1 && month <= 12)) throw new RangeError('A month must be 1 to 12')
  const north = lat >= 0
  const seasonMonth = north ? month : ((month + 5) % 12) + 1
  const winter = seasonMonth === 12 || seasonMonth <= 2
  const autumn = seasonMonth === 10 || seasonMonth === 11
  const wet = seasonMonth >= 6 && seasonMonth <= 9
  const latitude = Math.abs(lat)
  if (winter && latitude >= 42) return { weather: 'snow', reason: 'High-latitude winter' }
  if (winter && latitude >= 30) return { weather: 'rain', reason: 'Mid-latitude winter' }
  if (latitude < 20 && wet) return { weather: 'rain', reason: 'Tropical wet season' }
  if (autumn && latitude >= 35) return { weather: 'fog', reason: 'Temperate autumn' }
  if (latitude >= 50 && !wet) return { weather: 'clouds', reason: 'High-latitude cloud' }
  return { weather: 'clear', reason: 'Fair season' }
}

function random(seed: number) {
  let state = seed >>> 0 || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface PaintWeatherOptions {
  weather: PosterWeather
  /** 0–1 (default 0.6). */
  strength?: number
  /** Output pixels per preview pixel, so a print shows the same pattern as its preview. */
  scale?: number
  /** Seconds, to animate a clip; 0 for a still. */
  time?: number
  seed?: number
}

/** Weather over the map in `rect`, the same pattern at any `scale`. */
export function paintWeather(context: Context, rect: PosterRect, options: PaintWeatherOptions) {
  const weather = options.weather
  if (weather === 'clear') return
  const strength = clamp01(options.strength ?? 0.6)
  if (strength <= 0) return
  const scale = options.scale ?? 1
  const time = options.time ?? 0
  const next = random(options.seed ?? 17)
  // The pattern is laid out in preview pixels, then scaled.
  const width = rect.width / scale
  const height = rect.height / scale
  const wrap = (value: number, size: number) => ((value % size) + size) % size
  context.save()
  context.beginPath()
  context.rect(rect.x, rect.y, rect.width, rect.height)
  context.clip()
  context.translate(rect.x, rect.y)
  context.scale(scale, scale)
  if (weather === 'rain') {
    context.globalCompositeOperation = 'multiply'
    context.fillStyle = `rgba(120, 132, 150, ${0.28 * strength})`
    context.fillRect(0, 0, width, height)
    context.globalCompositeOperation = 'source-over'
    const count = Math.round((width * height * strength) / 520)
    context.lineCap = 'round'
    for (let i = 0; i < count; i++) {
      const length = 8 + next() * 12
      const x = wrap(next() * width + time * 60, width)
      const y = wrap(next() * height + time * 420 * (0.8 + next() * 0.4), height)
      context.strokeStyle = `rgba(235, 242, 255, ${0.25 + next() * 0.35})`
      context.lineWidth = 0.6 + next() * 0.6
      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(x - length * 0.18, y - length)
      context.stroke()
    }
  } else if (weather === 'snow') {
    context.fillStyle = `rgba(255, 255, 255, ${0.12 * strength})`
    context.fillRect(0, 0, width, height)
    const count = Math.round((width * height * strength) / 360)
    for (let i = 0; i < count; i++) {
      const radius = 0.7 + next() ** 2 * 2.4
      const phase = next() * Math.PI * 2
      const x = wrap(next() * width + Math.sin(time * 1.3 + phase) * 6, width)
      const y = wrap(next() * height + time * (25 + radius * 12), height)
      context.fillStyle = `rgba(255, 255, 255, ${0.55 + next() * 0.4})`
      context.beginPath()
      context.arc(x, y, radius, 0, Math.PI * 2)
      context.fill()
    }
  } else if (weather === 'fog' || weather === 'clouds') {
    const fog = weather === 'fog'
    if (fog) {
      context.fillStyle = `rgba(236, 238, 240, ${0.28 * strength})`
      context.fillRect(0, 0, width, height)
    }
    const count = fog ? 14 : 9
    for (let i = 0; i < count; i++) {
      const radius = Math.max(width, height) * (fog ? 0.18 + next() * 0.22 : 0.1 + next() * 0.14)
      const x = wrap(next() * width + time * (fog ? 6 : 14), width + radius * 2) - radius
      const y = next() * height
      const gradient = context.createRadialGradient(x, y, 0, x, y, radius)
      const colour = fog ? '240, 242, 245' : '20, 26, 34'
      const alpha = (fog ? 0.5 : 0.22) * strength
      gradient.addColorStop(0, `rgba(${colour}, ${alpha})`)
      gradient.addColorStop(1, `rgba(${colour}, 0)`)
      context.globalCompositeOperation = fog ? 'screen' : 'multiply'
      context.fillStyle = gradient
      context.beginPath()
      context.ellipse(x, y, radius, radius * 0.62, 0, 0, Math.PI * 2)
      context.fill()
    }
  }
  context.restore()
}
