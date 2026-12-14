/** Poster typography: font stacks, letter-spaced text and coordinate labels. */
export type PosterFontId = 'modern-sans' | 'editorial-serif' | 'gallery-mono'

export interface PosterFont {
  id: PosterFontId
  label: string
  /** CSS font-family list; the host loads any web fonts it names. */
  stack: string
  weight: number
  /** Letter spacing of the title, in ems. */
  tracking: number
  subtitleTracking: number
}

const SANS = '"Montserrat", "Jost", "Helvetica Neue", Arial, system-ui, sans-serif'
const SERIF = '"Cormorant Garamond", "Playfair Display", Georgia, "Times New Roman", serif'
const MONO = '"JetBrains Mono", "IBM Plex Mono", ui-monospace, Menlo, Consolas, monospace'

export const POSTER_FONTS: readonly PosterFont[] = [
  { id: 'modern-sans', label: 'Modern sans', stack: SANS, weight: 400, tracking: 0.28, subtitleTracking: 0.22 },
  { id: 'editorial-serif', label: 'Editorial serif', stack: SERIF, weight: 500, tracking: 0.2, subtitleTracking: 0.12 },
  { id: 'gallery-mono', label: 'Gallery mono', stack: MONO, weight: 500, tracking: 0.24, subtitleTracking: 0.16 },
]

/** Monospace stack used for coordinates in every font. */
export const POSTER_COORDINATE_STACK = MONO

export function posterFont(id: PosterFontId | undefined): PosterFont {
  return POSTER_FONTS.find((font) => font.id === id) ?? POSTER_FONTS[0]
}

function hemisphere(value: number, positive: string, negative: string, digits: number) {
  return `${Math.abs(value).toFixed(digits)}° ${value >= 0 ? positive : negative}`
}

/** "49.2827° N · 123.1207° W" */
export function formatPosterCoordinates(latitude: number, longitude: number, digits = 4): string {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return ''
  const lng = ((((longitude + 180) % 360) + 360) % 360) - 180
  return `${hemisphere(latitude, 'N', 'S', digits)} · ${hemisphere(lng, 'E', 'W', digits)}`
}

type TextContext = Pick<CanvasRenderingContext2D, 'measureText' | 'fillText' | 'font' | 'textAlign'>

/** Width of `text` drawn one character at a time with `tracking` pixels between characters. */
export function measureTrackedText(context: TextContext, text: string, tracking: number): number {
  const characters = Array.from(text)
  let width = 0
  characters.forEach((character, index) => {
    width += context.measureText(character).width
    if (index < characters.length - 1) width += tracking
  })
  return width
}

/** Draw letter-spaced text aligned at `x`; returns its width. Canvas letterSpacing is not universal yet. */
export function fillTrackedText(
  context: TextContext,
  text: string,
  x: number,
  y: number,
  tracking: number,
  align: 'left' | 'center' | 'right',
): number {
  const width = measureTrackedText(context, text, tracking)
  let cursor = align === 'left' ? x : align === 'right' ? x - width : x - width / 2
  const previous = context.textAlign
  context.textAlign = 'left'
  for (const character of Array.from(text)) {
    context.fillText(character, cursor, y)
    cursor += context.measureText(character).width + tracking
  }
  context.textAlign = previous
  return width
}

/** Set `context.font` at the largest size up to `size` at which the tracked text fits `maxWidth`. */
export function fitTrackedText(
  context: TextContext,
  text: string,
  font: { stack: string; weight: number; tracking: number; italic?: boolean },
  size: number,
  maxWidth: number,
  minScale = 0.45,
): number {
  const set = (value: number) => {
    context.font = `${font.italic ? 'italic ' : ''}${font.weight} ${value}px ${font.stack}`
  }
  set(size)
  const width = measureTrackedText(context, text, size * font.tracking)
  if (width <= maxWidth || width <= 0) return size
  const fitted = Math.max(size * minScale, size * (maxWidth / width))
  set(fitted)
  return fitted
}
