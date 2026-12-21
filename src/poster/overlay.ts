/** Marks painted over a poster's map: pins, routes, ornaments and the moon. Canvas 2D only. */

type Context = CanvasRenderingContext2D
type Point = readonly [number, number]

export type PosterMarkerStyle = 'pin' | 'heart' | 'star' | 'dot' | 'ring'

export const POSTER_MARKER_STYLES: readonly { id: PosterMarkerStyle; label: string }[] = [
  { id: 'pin', label: 'Pin' },
  { id: 'heart', label: 'Heart' },
  { id: 'star', label: 'Star' },
  { id: 'dot', label: 'Dot' },
  { id: 'ring', label: 'Ring' },
]

function heartPath(context: Context, x: number, y: number, size: number) {
  // A heart `size` wide, its bottom tip at (x, y + size * 0.45).
  const s = size / 2
  context.beginPath()
  context.moveTo(x, y + s * 0.9)
  context.bezierCurveTo(x - s * 1.25, y + s * 0.05, x - s * 0.95, y - s * 0.95, x, y - s * 0.4)
  context.bezierCurveTo(x + s * 0.95, y - s * 0.95, x + s * 1.25, y + s * 0.05, x, y + s * 0.9)
  context.closePath()
}

function starPath(context: Context, x: number, y: number, outer: number, inner: number, points = 5) {
  context.beginPath()
  for (let i = 0; i < points * 2; i++) {
    const radius = i % 2 ? inner : outer
    const angle = -Math.PI / 2 + (i * Math.PI) / points
    const px = x + Math.cos(angle) * radius
    const py = y + Math.sin(angle) * radius
    if (i) context.lineTo(px, py)
    else context.moveTo(px, py)
  }
  context.closePath()
}

export interface PaintMarkerOptions {
  /** Where the marker points to, in canvas pixels. */
  x: number
  y: number
  /** Marker height in pixels. */
  size: number
  style: PosterMarkerStyle
  color: string
  /** Edge colour, usually the paper's (default white). */
  outline?: string
  label?: string
  labelColor?: string
  /** Canvas font for the label (size is set from `size`). */
  labelFamily?: string
}

/** A place marker; a pin's tip, and every other style's centre, is at (x, y). */
export function paintMarker(context: Context, options: PaintMarkerOptions) {
  const { x, y, size, style, color } = options
  const outline = options.outline ?? '#ffffff'
  const line = Math.max(1, size * 0.08)
  context.save()
  context.lineJoin = 'round'
  context.shadowColor = 'rgba(0, 0, 0, 0.28)'
  context.shadowBlur = size * 0.25
  context.shadowOffsetY = size * 0.06
  context.fillStyle = color
  context.strokeStyle = outline
  context.lineWidth = line
  let top = y - size / 2
  if (style === 'pin') {
    const r = size * 0.32
    const cy = y - size + r
    context.beginPath()
    context.moveTo(x, y)
    context.bezierCurveTo(x - r * 0.35, y - size * 0.25, x - r * 1.05, cy + r * 0.55, x - r, cy)
    context.arc(x, cy, r, Math.PI, 0)
    context.bezierCurveTo(x + r * 1.05, cy + r * 0.55, x + r * 0.35, y - size * 0.25, x, y)
    context.closePath()
    context.fill()
    context.shadowColor = 'transparent'
    context.stroke()
    context.beginPath()
    context.arc(x, cy, r * 0.38, 0, Math.PI * 2)
    context.fillStyle = outline
    context.fill()
    top = y - size
  } else if (style === 'heart') {
    heartPath(context, x, y, size)
    context.fill()
    context.shadowColor = 'transparent'
    context.stroke()
  } else if (style === 'star') {
    starPath(context, x, y, size / 2, size / 4.6)
    context.fill()
    context.shadowColor = 'transparent'
    context.stroke()
  } else if (style === 'ring') {
    context.beginPath()
    context.arc(x, y, size * 0.4, 0, Math.PI * 2)
    context.lineWidth = size * 0.16
    context.strokeStyle = outline
    context.stroke()
    context.shadowColor = 'transparent'
    context.lineWidth = size * 0.1
    context.strokeStyle = color
    context.stroke()
    context.beginPath()
    context.arc(x, y, size * 0.12, 0, Math.PI * 2)
    context.fill()
  } else {
    context.beginPath()
    context.arc(x, y, size * 0.28, 0, Math.PI * 2)
    context.fill()
    context.shadowColor = 'transparent'
    context.stroke()
  }
  context.restore()
  const label = options.label?.trim()
  if (label) {
    const fontSize = Math.max(9, size * 0.42)
    context.save()
    context.font = `600 ${fontSize}px ${options.labelFamily ?? 'system-ui, sans-serif'}`
    context.textAlign = 'center'
    context.textBaseline = 'bottom'
    context.lineJoin = 'round'
    context.lineWidth = fontSize * 0.28
    context.strokeStyle = outline
    context.strokeText(label, x, top - size * 0.12)
    context.fillStyle = options.labelColor ?? color
    context.fillText(label, x, top - size * 0.12)
    context.restore()
  }
}

export type PosterRouteStyle = 'solid' | 'dashed' | 'dotted' | 'glow'

export const POSTER_ROUTE_STYLES: readonly { id: PosterRouteStyle; label: string }[] = [
  { id: 'solid', label: 'Solid' },
  { id: 'glow', label: 'Glow' },
  { id: 'dashed', label: 'Dashed' },
  { id: 'dotted', label: 'Dotted' },
]

export interface PaintRouteOptions {
  /** The route in canvas pixels. */
  points: readonly Point[]
  color: string
  /** Line width in pixels. */
  width: number
  style?: PosterRouteStyle
  /** Casing under the line, usually the paper colour; none by default. */
  casing?: string
  /** Mark the start (hollow) and end (filled) points. */
  endpoints?: boolean
  /** A dot at the last point, for a replay's playhead. */
  head?: boolean
}

/** A route as a smooth line over the map. */
export function paintRoute(context: Context, options: PaintRouteOptions) {
  const { points, color, width } = options
  if (points.length < 2) return
  const style = options.style ?? 'solid'
  const trace = () => {
    context.beginPath()
    context.moveTo(points[0][0], points[0][1])
    for (let i = 1; i < points.length; i++) context.lineTo(points[i][0], points[i][1])
  }
  context.save()
  context.lineCap = 'round'
  context.lineJoin = 'round'
  if (options.casing) {
    trace()
    context.strokeStyle = options.casing
    context.lineWidth = width * 2.2
    context.globalAlpha = 0.85
    context.stroke()
    context.globalAlpha = 1
  }
  if (style === 'glow') {
    trace()
    context.strokeStyle = color
    context.lineWidth = width * 3.5
    context.globalAlpha = 0.22
    context.shadowColor = color
    context.shadowBlur = width * 6
    context.stroke()
    context.globalAlpha = 1
    context.shadowBlur = 0
    trace()
    context.lineWidth = width
    context.stroke()
    trace()
    context.strokeStyle = 'rgba(255, 255, 255, 0.65)'
    context.lineWidth = width * 0.35
    context.stroke()
  } else {
    trace()
    context.strokeStyle = color
    context.lineWidth = width
    if (style === 'dashed') context.setLineDash([width * 3, width * 2.2])
    if (style === 'dotted') context.setLineDash([0.01, width * 2])
    context.stroke()
    context.setLineDash([])
  }
  const dot = (point: Point, radius: number, fill: string, stroke: string) => {
    context.beginPath()
    context.arc(point[0], point[1], radius, 0, Math.PI * 2)
    context.fillStyle = fill
    context.fill()
    context.lineWidth = Math.max(1, width * 0.5)
    context.strokeStyle = stroke
    context.stroke()
  }
  const paper = options.casing ?? '#ffffff'
  if (options.endpoints) {
    dot(points[0], width * 1.5, paper, color)
    if (!options.head) dot(points[points.length - 1], width * 1.5, color, paper)
  }
  if (options.head) {
    const last = points[points.length - 1]
    context.beginPath()
    context.arc(last[0], last[1], width * 3.2, 0, Math.PI * 2)
    context.fillStyle = color
    context.globalAlpha = 0.25
    context.fill()
    context.globalAlpha = 1
    dot(last, width * 1.7, color, paper)
  }
  context.restore()
}

export type PosterOrnament = 'none' | 'bauble' | 'star' | 'snowflake' | 'heart' | 'gift'

export const POSTER_ORNAMENTS: readonly { id: PosterOrnament; label: string }[] = [
  { id: 'bauble', label: 'Bauble' },
  { id: 'star', label: 'Star' },
  { id: 'snowflake', label: 'Snowflake' },
  { id: 'heart', label: 'Heart' },
  { id: 'gift', label: 'Gift' },
  { id: 'none', label: 'None' },
]

/** A holiday ornament `size` tall centred on (x, y). */
export function paintOrnament(
  context: Context,
  ornament: PosterOrnament,
  x: number,
  y: number,
  size: number,
  color: string,
  paper: string,
) {
  if (ornament === 'none') return
  const r = size / 2
  context.save()
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.shadowColor = 'rgba(0, 0, 0, 0.18)'
  context.shadowBlur = size * 0.12
  context.shadowOffsetY = size * 0.04
  if (ornament === 'bauble') {
    const cy = y + r * 0.12
    context.fillStyle = color
    context.beginPath()
    context.arc(x, cy, r * 0.78, 0, Math.PI * 2)
    context.fill()
    context.shadowColor = 'transparent'
    context.fillStyle = paper
    context.fillRect(x - r * 0.22, cy - r * 0.98, r * 0.44, r * 0.24)
    context.strokeStyle = paper
    context.lineWidth = Math.max(1, r * 0.06)
    context.beginPath()
    context.arc(x, cy - r * 1.08, r * 0.12, 0, Math.PI * 2)
    context.stroke()
    context.globalAlpha = 0.5
    context.beginPath()
    context.ellipse(x, cy, r * 0.78, r * 0.22, 0, 0, Math.PI * 2)
    context.stroke()
    context.globalAlpha = 0.35
    context.fillStyle = '#ffffff'
    context.beginPath()
    context.arc(x - r * 0.3, cy - r * 0.3, r * 0.16, 0, Math.PI * 2)
    context.fill()
  } else if (ornament === 'star') {
    context.fillStyle = color
    starPath(context, x, y, r, r * 0.42)
    context.fill()
  } else if (ornament === 'heart') {
    context.fillStyle = color
    heartPath(context, x, y - r * 0.1, size)
    context.fill()
  } else if (ornament === 'snowflake') {
    context.shadowColor = 'transparent'
    context.strokeStyle = color
    context.lineWidth = Math.max(1, size * 0.07)
    for (let i = 0; i < 6; i++) {
      const angle = (i * Math.PI) / 3
      const cos = Math.cos(angle)
      const sin = Math.sin(angle)
      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(x + cos * r, y + sin * r)
      for (const at of [0.55, 0.8]) {
        const bx = x + cos * r * at
        const by = y + sin * r * at
        const twig = r * (at === 0.55 ? 0.28 : 0.18)
        for (const turn of [-0.7, 0.7]) {
          context.moveTo(bx, by)
          context.lineTo(bx + Math.cos(angle + turn) * twig, by + Math.sin(angle + turn) * twig)
        }
      }
      context.stroke()
    }
  } else if (ornament === 'gift') {
    const w = size * 0.82
    const top = y - r * 0.4
    context.fillStyle = color
    context.fillRect(x - w / 2, top, w, r * 1.3)
    context.shadowColor = 'transparent'
    context.fillRect(x - w * 0.56, top - r * 0.26, w * 1.12, r * 0.3)
    context.fillStyle = paper
    context.fillRect(x - r * 0.09, top - r * 0.26, r * 0.18, r * 1.56)
    context.strokeStyle = color
    context.lineWidth = Math.max(1, r * 0.12)
    context.beginPath()
    context.ellipse(x - r * 0.26, top - r * 0.48, r * 0.26, r * 0.16, -0.5, 0, Math.PI * 2)
    context.ellipse(x + r * 0.26, top - r * 0.48, r * 0.26, r * 0.16, 0.5, 0, Math.PI * 2)
    context.stroke()
  }
  context.restore()
}

/**
 * The moon's disc lit to `illumination` (0–1), the lit side on the right while waxing (as seen
 * from the northern hemisphere).
 */
export function paintMoonPhase(
  context: Context,
  x: number,
  y: number,
  radius: number,
  illumination: number,
  waxing: boolean,
  colors: { lit: string; dark: string },
) {
  const lit = Math.min(1, Math.max(0, illumination))
  context.save()
  context.beginPath()
  context.arc(x, y, radius, 0, Math.PI * 2)
  context.fillStyle = colors.dark
  context.fill()
  // The terminator is an ellipse whose half-width runs from r (new) through 0 (quarter) to r (full).
  const side = waxing ? 1 : -1
  const terminator = radius * Math.abs(1 - 2 * lit)
  context.beginPath()
  context.arc(x, y, radius, -Math.PI / 2, Math.PI / 2, side < 0)
  context.ellipse(x, y, terminator, radius, 0, Math.PI / 2, -Math.PI / 2, lit > 0.5 ? side < 0 : side > 0)
  context.closePath()
  context.fillStyle = colors.lit
  context.fill()
  context.restore()
}
