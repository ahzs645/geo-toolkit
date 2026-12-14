/** Poster frames and title anchors in output pixels. Pure geometry; no browser needed. */
export interface PosterRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * - `full-bleed`: the map fills the sheet; the title floats over it at `titlePosition`.
 * - `gallery-mat`: an even mat round the map, a hairline inside it and a wide footer plaque.
 * - `minimal-fade`: the map fills the sheet and fades into a footer under the title.
 * - `fine-art`: a narrow archival margin and a short footer with the title.
 * - `holiday-card`: a greeting card: a greeting over a rounded map window, an ornament and a footer.
 */
export type PosterLayoutId = 'full-bleed' | 'gallery-mat' | 'minimal-fade' | 'fine-art' | 'holiday-card'

export const POSTER_LAYOUTS: readonly { id: PosterLayoutId; label: string; description: string }[] = [
  { id: 'full-bleed', label: 'Full bleed', description: 'Edge-to-edge map with a floating title' },
  { id: 'gallery-mat', label: 'Gallery mat', description: 'Even mat, hairline rule and a wide plaque' },
  { id: 'minimal-fade', label: 'Minimal fade', description: 'Full-bleed map dissolving into a title footer' },
  { id: 'fine-art', label: 'Fine art', description: 'Narrow archival margin and an exhibition title' },
  { id: 'holiday-card', label: 'Holiday card', description: 'Greeting, ornament and a rounded map window' },
]

export interface PosterFrame {
  /** Where the map is drawn. */
  map: PosterRect
  /** Where a framed layout's title block sits; null for full bleed. */
  footer: PosterRect | null
  /** Height of the fade over the map's bottom (minimal fade only). */
  fade: number
  /** Where a holiday card's greeting sits; null otherwise. */
  header: PosterRect | null
  /** Corner radius of the map window (0 for square corners). */
  radius: number
}

export function posterFrame(width: number, height: number, layout: PosterLayoutId): PosterFrame {
  if (!(width > 0 && height > 0)) throw new RangeError('Poster size must be positive')
  const short = Math.min(width, height)
  const whole = { x: 0, y: 0, width, height }
  if (layout === 'full-bleed') return { map: whole, footer: null, fade: 0, header: null, radius: 0 }
  if (layout === 'minimal-fade') {
    const footer = Math.round(height * 0.24)
    return {
      map: whole,
      footer: { x: 0, y: height - footer, width, height: footer },
      fade: Math.round(footer * 1.6),
      header: null,
      radius: 0,
    }
  }
  if (layout === 'holiday-card') {
    const side = Math.round(short * 0.075)
    const header = Math.round(short * 0.14)
    const footer = Math.round(short * 0.19)
    const footerTop = height - Math.round(side * 0.5) - footer
    const map = {
      x: side,
      y: side + header,
      width: Math.max(1, width - 2 * side),
      height: Math.max(1, footerTop - side - header),
    }
    return {
      map,
      header: { x: side, y: side, width: map.width, height: header },
      footer: { x: side, y: footerTop, width: map.width, height: footer },
      fade: 0,
      radius: Math.round(short * 0.035),
    }
  }
  const [margin, footerShare] = layout === 'fine-art' ? [0.056, 0.165] : [0.062, 0.23]
  const side = Math.round(short * margin)
  const footer = Math.round(short * footerShare)
  const map = { x: side, y: side, width: Math.max(1, width - 2 * side), height: Math.max(1, height - side - footer) }
  return {
    map,
    footer: { x: side, y: map.y + map.height, width: map.width, height: footer },
    fade: 0,
    header: null,
    radius: 0,
  }
}

/** Nine anchors: top/middle/bottom × left/center/right. */
export type PosterTitlePosition = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br'

export const POSTER_TITLE_POSITIONS: readonly { id: PosterTitlePosition; label: string }[] = [
  { id: 'tl', label: 'Top left' },
  { id: 'tc', label: 'Top center' },
  { id: 'tr', label: 'Top right' },
  { id: 'ml', label: 'Center left' },
  { id: 'mc', label: 'Center' },
  { id: 'mr', label: 'Center right' },
  { id: 'bl', label: 'Bottom left' },
  { id: 'bc', label: 'Bottom center' },
  { id: 'br', label: 'Bottom right' },
]

export interface TitleAnchor {
  /** x of the text's alignment edge or centre. */
  x: number
  /** Top of the title block. */
  top: number
  align: 'left' | 'center' | 'right'
}

/** Place a title block of `blockHeight` inside `area` with `margin` from its edges. */
export function titleAnchor(
  area: PosterRect,
  position: PosterTitlePosition,
  margin: number,
  blockHeight: number,
): TitleAnchor {
  const vertical = position[0]
  const horizontal = position[1]
  const align = horizontal === 'l' ? 'left' : horizontal === 'r' ? 'right' : 'center'
  const x =
    align === 'left' ? area.x + margin : align === 'right' ? area.x + area.width - margin : area.x + area.width / 2
  const top =
    vertical === 't'
      ? area.y + margin
      : vertical === 'b'
        ? area.y + area.height - margin - blockHeight
        : area.y + (area.height - blockHeight) / 2
  return { x, top, align }
}

/** The output-pixel rectangle a preview of `previewWidth` CSS pixels maps to, for WYSIWYG renders. */
export function scaleRect(rect: PosterRect, scale: number): PosterRect {
  return { x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale }
}
