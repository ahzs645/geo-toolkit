/** Effects for `MapEffects`: each function returns a drawing that takes its place and state from the map's frame. */
import { bearingTo, circleRing, densifyLine, lineLength, pointOnBearing } from '../calculations/corridor-geometry.js'
import type { MapEffect, MapEffectFrame, ScreenPoint } from './map-effects.js'

type Point = readonly [lng: number, lat: number]

/** A repeatable 0–1 value for a seed: particles keep their place from one frame, and one visit, to the next. */
const noise = (seed: number) => {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453
  return value - Math.floor(value)
}

/** Points close enough together to lie on the terrain, about 160 of them at most. */
const draped = (points: readonly Point[]) => densifyLine(points, Math.max(60, lineLength(points) / 160))

/** Joins the points that are on screen; a gap where one is behind the camera. */
function trace({ context, project }: MapEffectFrame, points: readonly Point[]) {
  context.beginPath()
  let open = false
  for (const [lng, lat] of points) {
    const at = project(lng, lat)
    if (!at) open = false
    else if (open) context.lineTo(...at)
    else {
      context.moveTo(...at)
      open = true
    }
  }
}

export interface MarchingLineOptions {
  color?: string
  width?: number
  /** Dash and gap, pixels. */
  dash?: [number, number]
  /** Pixels a second towards the line's end. 0 stands still. */
  speed?: number
  opacity?: number
  glow?: number
}

/** Dashes that run along a line towards its end. */
export function marchingLine(points: readonly Point[], options: MarchingLineOptions = {}): MapEffect {
  const { color = '#fff', width = 1.5, dash = [5, 5], speed = 14, opacity = 0.9, glow = 0 } = options
  const path = draped(points)
  return (frame) => {
    const { context, time } = frame
    context.strokeStyle = color
    context.lineWidth = width
    context.globalAlpha = opacity
    context.setLineDash(dash)
    context.lineDashOffset = -((time * speed) % (dash[0] + dash[1]))
    context.shadowColor = color
    context.shadowBlur = glow
    trace(frame, path)
    context.stroke()
  }
}

/** A slow pulse of light along a line, for a stretch that needs looking at. */
export function glowingLine(points: readonly Point[], color: string, width = 3): MapEffect {
  const path = draped(points)
  return (frame) => {
    const { context, time } = frame
    const pulse = 0.5 + 0.5 * Math.sin(time * 2.4)
    context.strokeStyle = color
    context.lineCap = 'round'
    context.lineJoin = 'round'
    trace(frame, path)
    context.globalAlpha = 0.16 + 0.2 * pulse
    context.lineWidth = width * 4
    context.stroke()
    context.globalAlpha = 0.95
    context.lineWidth = width
    context.stroke()
  }
}

export interface RangeRingOptions {
  color?: string
  /** Radii labelled on the ring, e.g. `(metres) => '2.5 km'`. */
  label?: (metres: number) => string
  /** Bright arcs that travel round outside the ring. */
  arcs?: boolean
}

/** A measured circle on the ground: ticks, a dashed ring at half the distance and arcs that travel round it. */
export function rangeRing(center: Point, radius: number, options: RangeRingOptions = {}): MapEffect {
  const { color = '#fff', label, arcs = true } = options
  const outer = circleRing(center, radius)
  const inner = circleRing(center, radius / 2, 64)
  const ticks = Array.from({ length: 36 }, (_, i) => [
    pointOnBearing(center, i * 10, radius),
    pointOnBearing(center, i * 10, radius * (i % 9 === 0 ? 0.94 : 0.972)),
  ])
  return (frame) => {
    const { context, project, time } = frame
    context.strokeStyle = color
    context.lineCap = 'round'
    context.globalAlpha = 0.72
    context.lineWidth = 1.2
    trace(frame, outer)
    context.stroke()
    context.globalAlpha = 0.55
    context.lineWidth = 1
    for (const tick of ticks) {
      trace(frame, tick)
      context.stroke()
    }
    context.globalAlpha = 0.4
    context.setLineDash([3, 5])
    context.lineDashOffset = -time * 5
    trace(frame, inner)
    context.stroke()
    context.setLineDash([])
    if (arcs) {
      context.globalAlpha = 0.95
      context.lineWidth = 2.6
      context.shadowColor = color
      context.shadowBlur = 8
      for (const [start, sweep, pace] of [
        [20, 26, 6],
        [140, 18, 6],
        [255, 34, 6],
      ]) {
        const from = start + time * pace
        const arc = Array.from({ length: 13 }, (_, i) =>
          pointOnBearing(center, from + (sweep * i) / 12, radius * 1.045),
        )
        trace(frame, arc)
        context.stroke()
      }
      context.shadowBlur = 0
    }
    if (label) {
      context.fillStyle = color
      context.globalAlpha = 0.7
      context.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace'
      context.textAlign = 'center'
      for (const metres of [radius, radius / 2]) {
        const at = project(...pointOnBearing(center, 0, metres))
        if (at) context.fillText(label(metres), at[0], at[1] - 6)
      }
    }
  }
}

/** Rings that spread from a point and fade. */
export function pulseAt(point: Point, color: string, size = 26): MapEffect {
  return ({ context, project, time }) => {
    const at = project(...point)
    if (!at) return
    context.strokeStyle = color
    context.lineWidth = 1.4
    for (const phase of [0, 0.5]) {
      const t = (time * 0.45 + phase) % 1
      context.globalAlpha = (1 - t) * 0.8
      context.beginPath()
      context.ellipse(at[0], at[1], 4 + size * t, (4 + size * t) * 0.62, 0, 0, Math.PI * 2)
      context.stroke()
    }
  }
}

/** A column of light standing on a point, so a small place can be found from far away. */
export function lightBeam(point: Point, color: string, height = 90): MapEffect {
  return ({ context, project, time }) => {
    const at = project(...point)
    if (!at) return
    const [x, y] = at
    const flicker = 0.75 + 0.25 * Math.sin(time * 3.1)
    const gradient = context.createLinearGradient(0, y, 0, y - height)
    gradient.addColorStop(0, color)
    gradient.addColorStop(1, 'rgba(0,0,0,0)')
    context.fillStyle = gradient
    for (const [half, alpha] of [
      [11, 0.16],
      [5, 0.3],
      [1.4, 0.95],
    ]) {
      context.globalAlpha = alpha * flicker
      context.beginPath()
      context.moveTo(x - half * 0.5, y)
      context.lineTo(x - half, y - height)
      context.lineTo(x + half, y - height)
      context.lineTo(x + half * 0.5, y)
      context.fill()
    }
  }
}

export interface PlumeSource {
  point: Point
  /** Relative strength, 0 to 1. */
  strength: number
}

/** Embers and smoke lifting off burning ground and drifting with the wind. */
export function smokePlume(
  sources: readonly PlumeSource[],
  { bearing, speed, limit = 320 }: { bearing: number; speed: number; limit?: number },
): MapEffect {
  const chosen =
    sources.length > limit ? sources.filter((_, i) => i % Math.ceil(sources.length / limit) === 0) : sources
  return ({ context, project, time, map }) => {
    if (!chosen.length) return
    // The drift is on the ground, so it turns with the map and shortens with the tilt.
    const origin = chosen[0].point
    const here = project(...origin)
    const there = project(...pointOnBearing(origin, bearing, 400))
    const drift: ScreenPoint = here && there ? [there[0] - here[0], there[1] - here[1]] : [0, -1]
    const length = Math.hypot(...drift) || 1
    const reach = Math.min(120, 26 + speed * 1.6) * Math.min(1.6, Math.max(0.5, (map.getZoom() - 8) / 3))
    context.globalCompositeOperation = 'lighter'
    chosen.forEach(({ point, strength }, i) => {
      const at = project(...point)
      if (!at) return
      const glow = 1.4 + strength * 2.6
      context.globalAlpha = 0.5 + 0.35 * Math.sin(time * 5 + i)
      context.fillStyle = strength > 0.45 ? '#ffd08a' : '#ff8a4c'
      context.beginPath()
      context.arc(at[0], at[1], glow, 0, Math.PI * 2)
      context.fill()
      for (let k = 0; k < 2; k++) {
        const seed = i * 7 + k
        const age = (time * (0.16 + 0.1 * noise(seed)) + noise(seed + 0.5)) % 1
        const sway = (noise(seed + 0.3) - 0.5) * 16 * age
        const x = at[0] + (drift[0] / length) * reach * age + sway
        const y = at[1] + (drift[1] / length) * reach * age - 20 * age
        context.globalAlpha = 0.2 * (1 - age) * (0.4 + strength)
        context.fillStyle = age < 0.3 ? '#ff9b5a' : '#b7a89c'
        context.beginPath()
        context.arc(x, y, 1.6 + 6 * age, 0, Math.PI * 2)
        context.fill()
      }
    })
  }
}

export interface WindStreakOptions {
  /** Bearing the air moves towards. */
  bearing: number
  /** km/h */
  speed: number
  /** mm/h; draws falling rain over the wind. */
  rain?: number
  color?: string
}

/** The wind over the whole view as drifting streaks, with rain falling through it. */
export function windStreaks({ bearing, speed, rain = 0, color = '#fff' }: WindStreakOptions): MapEffect {
  return ({ context, width, height, time, project, map }) => {
    const middle = map.getCenter()
    const here = project(middle.lng, middle.lat)
    const ahead = project(...pointOnBearing([middle.lng, middle.lat], bearing, 500))
    if (!here || !ahead) return
    const [dx, dy] = [ahead[0] - here[0], ahead[1] - here[1]]
    const length = Math.hypot(dx, dy) || 1
    const [ux, uy] = [dx / length, dy / length]
    const count = Math.round(Math.min(170, 18 + speed * 4))
    const pace = 14 + speed * 5
    context.strokeStyle = color
    context.lineCap = 'round'
    const [w, h] = [width + 160, height + 160]
    const wrap = (value: number, size: number) => (((value % size) + size) % size) - 80
    for (let i = 0; i < count; i++) {
      const rate = 0.6 + noise(i) * 0.8
      const x = wrap(noise(i + 0.11) * w + ux * pace * rate * time, w)
      const y = wrap(noise(i + 0.37) * h + uy * pace * rate * time, h)
      const tail = (6 + speed * 0.9) * rate
      context.globalAlpha = 0.1 + 0.26 * noise(i + 0.71)
      context.lineWidth = 0.7 + noise(i + 0.9) * 0.7
      context.beginPath()
      context.moveTo(x - ux * tail, y - uy * tail)
      context.lineTo(x, y)
      context.stroke()
    }
    if (rain <= 0) return
    const drops = Math.round(Math.min(420, 60 + rain * 34))
    const slant = Math.max(-0.7, Math.min(0.7, (ux * speed) / 60))
    context.strokeStyle = '#a9cdf2'
    context.lineWidth = 0.9
    for (let i = 0; i < drops; i++) {
      const y = wrap(noise(i + 0.21) * h + time * (420 + 260 * noise(i + 0.6)), h)
      const x = wrap(noise(i + 0.83) * w + slant * y, w)
      const drop = 8 + 9 * noise(i + 0.44)
      context.globalAlpha = 0.16 + 0.2 * noise(i + 0.13)
      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(x + slant * drop, y + drop)
      context.stroke()
    }
  }
}

/** A satellite's swath moving across an area once per `period` seconds, clipped to the area. */
export function sweepBand(ring: readonly Point[], { bearing = 190, period = 9, color = '#fff' } = {}): MapEffect {
  return (frame) => {
    const { context, width, height, time, project } = frame
    const t = (time % (period * 1.6)) / period
    if (t > 1 || ring.length < 3) return
    const [start, end] = [
      project(...pointOnBearing(ring[0], bearing, 0)),
      project(...pointOnBearing(ring[0], bearing, 1000)),
    ]
    if (!start || !end) return
    const angle = Math.atan2(end[1] - start[1], end[0] - start[0])
    trace(frame, ring)
    context.clip()
    context.translate(width / 2, height / 2)
    context.rotate(angle)
    const span = Math.hypot(width, height)
    const x = -span / 2 + span * t
    const band = context.createLinearGradient(x - 90, 0, x, 0)
    band.addColorStop(0, 'rgba(255,255,255,0)')
    band.addColorStop(1, color)
    context.fillStyle = band
    context.globalAlpha = 0.18
    context.fillRect(x - 90, -span, 90, span * 2)
    context.globalAlpha = 0.7
    context.fillStyle = color
    context.fillRect(x - 1, -span, 1.4, span * 2)
  }
}

/** A vehicle as an arrowhead on its heading, with a ring under it. */
export function vehicleAt(point: Point, bearing: number, color = '#fff'): MapEffect {
  return ({ context, project, time }) => {
    const at = project(...point)
    const ahead = project(...pointOnBearing(point, bearing, 60))
    if (!at || !ahead) return
    context.translate(...at)
    context.strokeStyle = color
    context.globalAlpha = 0.35 + 0.25 * Math.sin(time * 4)
    context.beginPath()
    context.arc(0, 0, 14, 0, Math.PI * 2)
    context.stroke()
    context.globalAlpha = 1
    context.rotate(Math.atan2(ahead[1] - at[1], ahead[0] - at[0]))
    context.fillStyle = color
    context.shadowColor = 'rgba(0,0,0,.7)'
    context.shadowBlur = 6
    context.beginPath()
    context.moveTo(9, 0)
    context.lineTo(-6, 5.5)
    context.lineTo(-3, 0)
    context.lineTo(-6, -5.5)
    context.closePath()
    context.fill()
  }
}

/** A position `seconds` into a loop over a path, for a patrol that repeats. */
export function loopPosition(path: readonly Point[], share: number): { point: Point; bearing: number } | null {
  if (path.length < 2) return null
  const at = (((share % 1) + 1) % 1) * (path.length - 1)
  const i = Math.min(path.length - 2, Math.floor(at))
  const [a, b] = [path[i], path[i + 1]]
  const t = at - i
  return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], bearing: bearingTo(a, b) }
}
