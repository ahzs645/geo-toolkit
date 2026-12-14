/** Paint a poster sheet (frame, map, title) on a 2D canvas. Browser canvas or any compatible context. */
import {
  posterFrame,
  titleAnchor,
  type PosterFrame,
  type PosterLayoutId,
  type PosterRect,
  type PosterTitlePosition,
} from './layout.js'
import {
  fillTrackedText,
  fitTrackedText,
  measureTrackedText,
  posterFont,
  POSTER_COORDINATE_STACK,
  type PosterFontId,
} from './text.js'
import { paintOrnament, type PosterOrnament } from './overlay.js'

export interface PosterColors {
  /** Sheet, mat and footer colour. */
  paper: string
  /** Title colour. */
  text: string
  /** Subtitle, coordinates and rules; defaults to `text`. */
  muted?: string
  /** A holiday card's greeting, ornament and border; defaults to `text`. */
  accent?: string
}

export interface PosterContent {
  title?: string
  subtitle?: string
  /** Usually formatPosterCoordinates(lat, lng). */
  coordinates?: string
  /** Small mark in the corner, such as a credit or attribution. */
  signature?: string
  /** A holiday card's greeting line, such as "Merry Christmas". */
  greeting?: string
}

export interface PaintPosterOptions {
  width: number
  height: number
  layout: PosterLayoutId
  colors: PosterColors
  content: PosterContent
  font?: PosterFontId
  /** Where a full-bleed title floats; framed layouts centre theirs in the footer. Default 'bc'. */
  titlePosition?: PosterTitlePosition
  /** Full bleed only: opacity of a soft paper panel behind the title, 0–1. Default 0.7. */
  backdrop?: number
  /** Upper-case the title (default true). */
  uppercase?: boolean
  /** A holiday card's ornament, hung over the top of the map window (default 'bauble'). */
  ornament?: PosterOrnament
  /**
   * The map, drawn into the frame's map rectangle. Leave it out to keep that rectangle
   * transparent, so the same painting can sit over a live map as its preview.
   */
  map?: CanvasImageSource | null
}

type Context = CanvasRenderingContext2D

function withAlpha(color: string, alpha: number) {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim())
  if (!hex) return color
  const value = Number.parseInt(hex[1], 16)
  return `rgba(${value >> 16}, ${(value >> 8) & 255}, ${value & 255}, ${Math.max(0, Math.min(1, alpha))})`
}

function roundedRect(context: Context, rect: PosterRect, radius: number) {
  const r = Math.min(radius, rect.width / 2, rect.height / 2)
  context.beginPath()
  context.moveTo(rect.x + r, rect.y)
  context.arcTo(rect.x + rect.width, rect.y, rect.x + rect.width, rect.y + rect.height, r)
  context.arcTo(rect.x + rect.width, rect.y + rect.height, rect.x, rect.y + rect.height, r)
  context.arcTo(rect.x, rect.y + rect.height, rect.x, rect.y, r)
  context.arcTo(rect.x, rect.y, rect.x + rect.width, rect.y, r)
  context.closePath()
}

interface Line {
  text: string
  size: number
  stack: string
  weight: number
  tracking: number
  color: string
  gap: number
}

function blockLines(options: PaintPosterOptions, titleSize: number): Line[] {
  const font = posterFont(options.font)
  const muted = options.colors.muted ?? options.colors.text
  const lines: Line[] = []
  const title = options.content.title?.trim()
  if (title) {
    const text = options.uppercase === false ? title : title.toLocaleUpperCase()
    lines.push({
      text,
      size: titleSize,
      stack: font.stack,
      weight: font.weight,
      tracking: font.tracking,
      color: options.colors.text,
      gap: 0.42,
    })
  }
  const subtitle = options.content.subtitle?.trim()
  if (subtitle)
    lines.push({
      text: subtitle.toLocaleUpperCase(),
      size: titleSize * 0.34,
      stack: font.stack,
      weight: 500,
      tracking: font.subtitleTracking,
      color: muted,
      gap: 0.75,
    })
  const coordinates = options.content.coordinates?.trim()
  if (coordinates)
    lines.push({
      text: coordinates,
      size: titleSize * 0.26,
      stack: POSTER_COORDINATE_STACK,
      weight: 400,
      tracking: 0.08,
      color: muted,
      gap: 0.75,
    })
  return lines
}

function blockHeight(lines: Line[]) {
  return lines.reduce((total, line, index) => total + line.size + (index ? line.size * line.gap : 0), 0)
}

function drawLines(
  context: Context,
  lines: Line[],
  x: number,
  top: number,
  align: 'left' | 'center' | 'right',
  maxWidth: number,
) {
  let y = top
  context.textBaseline = 'top'
  lines.forEach((line, index) => {
    if (index) y += line.size * line.gap
    const size = fitTrackedText(
      context,
      line.text,
      { stack: line.stack, weight: line.weight, tracking: line.tracking },
      line.size,
      maxWidth,
    )
    context.fillStyle = line.color
    fillTrackedText(context, line.text, x, y + (line.size - size) / 2, size * line.tracking, align)
    y += line.size
  })
}

/** A holiday card's border, greeting and ornament. */
function paintHolidayCard(context: Context, options: PaintPosterOptions, frame: PosterFrame) {
  const { width, height, colors } = options
  const short = Math.min(width, height)
  const accent = colors.accent ?? colors.text
  const side = frame.map.x
  context.save()
  // A double rule round the card.
  context.strokeStyle = withAlpha(accent, 0.8)
  context.lineWidth = Math.max(1, short * 0.003)
  const outer = side * 0.42
  context.strokeRect(outer, outer, width - 2 * outer, height - 2 * outer)
  context.lineWidth = Math.max(1, short * 0.0012)
  context.setLineDash([Math.max(1, short * 0.004), Math.max(2, short * 0.008)])
  const inner = side * 0.6
  context.strokeRect(inner, inner, width - 2 * inner, height - 2 * inner)
  context.setLineDash([])
  // A thin edge round the map window.
  roundedRect(context, frame.map, frame.radius)
  context.strokeStyle = withAlpha(accent, 0.55)
  context.lineWidth = Math.max(1, short * 0.002)
  context.stroke()
  context.restore()

  const header = frame.header
  const greeting = options.content.greeting?.trim()
  const ornamentSize = short * 0.085
  if (header && greeting) {
    const size = fitTrackedText(
      context,
      greeting,
      { stack: '"Playfair Display", "Iowan Old Style", Georgia, serif', weight: 500, tracking: 0.01, italic: true },
      header.height * 0.5,
      header.width * 0.86,
    )
    context.fillStyle = accent
    context.textBaseline = 'middle'
    fillTrackedText(
      context,
      greeting,
      header.x + header.width / 2,
      header.y + header.height * 0.42,
      size * 0.01,
      'center',
    )
  }
  paintOrnament(
    context,
    options.ornament ?? 'bauble',
    frame.map.x + frame.map.width / 2,
    frame.map.y,
    ornamentSize,
    accent,
    colors.paper,
  )
}

/** Paint the sheet and return its frame, so a caller can place a live map at `frame.map`. */
export function paintPoster(context: Context, options: PaintPosterOptions): PosterFrame {
  const { width, height, layout, colors } = options
  const frame = posterFrame(width, height, layout)
  const short = Math.min(width, height)
  const portrait = width / height < 0.9
  context.save()
  context.clearRect(0, 0, width, height)
  const sheet = layout === 'gallery-mat' || layout === 'fine-art' || layout === 'holiday-card'
  if (sheet) {
    context.fillStyle = colors.paper
    context.fillRect(0, 0, width, height)
  }
  if (frame.radius > 0) {
    roundedRect(context, frame.map, frame.radius)
    if (options.map) {
      context.save()
      context.clip()
      context.drawImage(options.map, frame.map.x, frame.map.y, frame.map.width, frame.map.height)
      context.restore()
    } else {
      // A transparent window for a live map underneath.
      context.save()
      context.globalCompositeOperation = 'destination-out'
      context.fill()
      context.restore()
    }
  } else if (options.map) context.drawImage(options.map, frame.map.x, frame.map.y, frame.map.width, frame.map.height)
  else context.clearRect(frame.map.x, frame.map.y, frame.map.width, frame.map.height)

  if (layout === 'holiday-card') paintHolidayCard(context, options, frame)

  if (layout === 'minimal-fade' && frame.footer) {
    const solid = Math.round(frame.footer.y + frame.footer.height * 0.22)
    const gradient = context.createLinearGradient(0, solid - frame.fade, 0, solid)
    gradient.addColorStop(0, withAlpha(colors.paper, 0))
    gradient.addColorStop(0.6, withAlpha(colors.paper, 0.72))
    gradient.addColorStop(1, withAlpha(colors.paper, 1))
    context.fillStyle = gradient
    context.fillRect(0, solid - frame.fade, width, frame.fade)
    context.fillStyle = colors.paper
    context.fillRect(0, solid, width, height - solid)
  }
  if (layout === 'gallery-mat') {
    const inset = Math.max(1, short * 0.011)
    context.strokeStyle = withAlpha(colors.muted ?? colors.text, 0.55)
    context.lineWidth = Math.max(1, short * 0.0012)
    context.strokeRect(
      frame.map.x - inset,
      frame.map.y - inset,
      frame.map.width + 2 * inset,
      frame.map.height + 2 * inset,
    )
  }

  if (frame.footer) {
    const footer = frame.footer
    const titleSize = layout === 'fine-art' ? footer.height * 0.27 : footer.height * 0.3
    const lines = blockLines(options, titleSize)
    if (layout === 'fine-art') {
      // Exhibition label: title and subtitle on the left, coordinates on the right.
      const coordinates = lines.filter((line) => line.stack === POSTER_COORDINATE_STACK)
      const left = lines.filter((line) => line.stack !== POSTER_COORDINATE_STACK)
      const leftTop = footer.y + (footer.height - blockHeight(left)) / 2
      drawLines(context, left, footer.x, leftTop, 'left', footer.width * 0.62)
      if (coordinates.length) {
        const coordinateTop = leftTop + blockHeight(left) - coordinates[0].size
        drawLines(context, coordinates, footer.x + footer.width, coordinateTop, 'right', footer.width * 0.36)
      }
    } else {
      const total = blockHeight(lines)
      const top =
        footer.y +
        (footer.height - total) / 2 +
        (layout === 'minimal-fade' ? footer.height * 0.06 : layout === 'holiday-card' ? -footer.height * 0.04 : 0)
      drawLines(context, lines, footer.x + footer.width / 2, top, 'center', footer.width * 0.86)
      if (layout === 'minimal-fade' && lines.length > 1) {
        // Rules either side of the subtitle line.
        const second = lines[1]
        const y = top + lines[0].size + second.size * second.gap + second.size / 2
        const size = fitTrackedText(
          context,
          second.text,
          { stack: second.stack, weight: second.weight, tracking: second.tracking },
          second.size,
          footer.width * 0.86,
        )
        const half = measureTrackedText(context, second.text, size * second.tracking) / 2 + second.size * 1.2
        const length = short * 0.08
        const centre = footer.x + footer.width / 2
        if (half + length < footer.width / 2) {
          context.strokeStyle = withAlpha(colors.muted ?? colors.text, 0.5)
          context.lineWidth = Math.max(1, short * 0.0012)
          context.beginPath()
          context.moveTo(centre - half - length, y)
          context.lineTo(centre - half, y)
          context.moveTo(centre + half, y)
          context.lineTo(centre + half + length, y)
          context.stroke()
        }
      }
    }
  } else {
    const titleSize = width * (portrait ? 0.072 : 0.046)
    const lines = blockLines(options, titleSize)
    if (lines.length) {
      const margin = width * (portrait ? 0.06 : 0.04)
      const total = blockHeight(lines)
      const anchor = titleAnchor(frame.map, options.titlePosition ?? 'bc', margin + titleSize * 0.4, total)
      const backdrop = options.backdrop ?? 0.7
      if (backdrop > 0) {
        let widest = 0
        for (const line of lines) {
          const size = fitTrackedText(
            context,
            line.text,
            { stack: line.stack, weight: line.weight, tracking: line.tracking },
            line.size,
            width - 2 * margin,
          )
          widest = Math.max(widest, measureTrackedText(context, line.text, size * line.tracking))
        }
        widest = Math.min(widest, width - 2 * margin)
        const pad = titleSize * 0.45
        const left =
          anchor.align === 'left' ? anchor.x : anchor.align === 'right' ? anchor.x - widest : anchor.x - widest / 2
        context.fillStyle = withAlpha(colors.paper, backdrop * 0.82)
        roundedRect(
          context,
          { x: left - pad, y: anchor.top - pad, width: widest + 2 * pad, height: total + 2 * pad },
          pad * 0.6,
        )
        context.fill()
      }
      drawLines(context, lines, anchor.x, anchor.top, anchor.align, width - 2 * margin)
    }
  }

  const signature = options.content.signature?.trim()
  if (signature) {
    const size = Math.max(9, short * 0.0125)
    context.font = `500 ${size}px ${POSTER_COORDINATE_STACK}`
    context.textBaseline = 'bottom'
    context.textAlign = 'right'
    const background = layout === 'full-bleed'
    context.fillStyle = withAlpha(background ? colors.text : (colors.muted ?? colors.text), background ? 0.75 : 0.7)
    const inset = sheet ? frame.map.x : short * 0.025
    const bottom =
      layout === 'holiday-card' && frame.footer
        ? frame.footer.y + frame.footer.height
        : height - Math.max(size * 0.8, inset * 0.35)
    context.fillText(signature, width - inset, bottom)
  }
  context.restore()
  return frame
}
