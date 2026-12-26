import { fontFamily } from './text.js'

export type Point = readonly [x: number, y: number]
/** The corners of an area. What is drawn with one as its `clip` shows inside it only. */
export type Ring = readonly Point[]
interface Paint {
  fill?: string
  /** Of the fill, 0 to 1. */
  opacity?: number
  stroke?: string
  strokeWidth?: number
  /** Of the stroke, 0 to 1. */
  strokeOpacity?: number
  dash?: readonly number[]
  /** How a line ends and turns. Left out, it stops at its end and has pointed corners. */
  cap?: 'butt' | 'round' | 'square'
  join?: 'bevel' | 'round' | 'miter'
}
/** What a page is drawn with: few enough kinds to write as SVG and as PDF alike. Colours are #rrggbb. */
export type Mark =
  | ({ type: 'rect'; x: number; y: number; width: number; height: number } & Paint)
  /** `holes` are cut out of a closed path. */
  | ({
      type: 'path'
      points: readonly Point[]
      closed?: boolean
      holes?: readonly (readonly Point[])[]
      clip?: Ring
    } & Paint)
  | ({ type: 'circle'; x: number; y: number; r: number } & Paint)
  /** `y` is the baseline. `turn` is in degrees, clockwise, about `x` and `y`. */
  | {
      type: 'text'
      x: number
      y: number
      text: string
      size: number
      bold?: boolean
      italic?: boolean
      underline?: boolean
      strike?: boolean
      /** The name of a font family; Helvetica or its like when left out. */
      font?: string
      color?: string
      align?: 'left' | 'center' | 'right'
      turn?: number
    }
  | {
      type: 'image'
      x: number
      y: number
      width: number
      height: number
      jpeg: Uint8Array
      pixelWidth: number
      pixelHeight: number
      clip?: Ring
    }

export interface Page {
  width: number
  height: number
}

const escape = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const n = (value: number) => String(Math.round(value * 1000) / 1000)
function paint({ fill, opacity, stroke, strokeWidth = 1, strokeOpacity = 1, dash, cap, join }: Paint) {
  return (
    ` fill="${fill ? escape(fill) : 'none'}"` +
    (fill && opacity !== undefined && opacity < 1 ? ` fill-opacity="${n(opacity)}"` : '') +
    (stroke && strokeWidth > 0 ? ` stroke="${escape(stroke)}" stroke-width="${n(strokeWidth)}"` : '') +
    (stroke && strokeOpacity < 1 ? ` stroke-opacity="${n(strokeOpacity)}"` : '') +
    (stroke && dash?.length ? ` stroke-dasharray="${dash.map(n).join(' ')}"` : '') +
    (stroke && cap && cap !== 'butt' ? ` stroke-linecap="${cap}"` : '') +
    (stroke && join && join !== 'miter' ? ` stroke-linejoin="${join}"` : '')
  )
}
export function base64(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}
function clipped(svg: string, ring?: Ring) {
  if (!ring) return svg
  const points = ring.map((p) => p.map(n).join(' ')).join('L')
  // Two rings with one name are the same ring, so a page can say it twice.
  const id = 'clip' + [...points].reduce((sum, c) => (Math.imul(sum, 31) + c.charCodeAt(0)) >>> 0, 7).toString(36)
  return `<clipPath id="${id}"><path d="M${points}Z"/></clipPath><g clip-path="url(#${id})">${svg}</g>`
}
export function svgMark(mark: Mark): string {
  switch (mark.type) {
    case 'rect':
      return `<rect x="${n(mark.x)}" y="${n(mark.y)}" width="${n(mark.width)}" height="${n(mark.height)}"${paint(mark)}/>`
    case 'circle':
      return `<circle cx="${n(mark.x)}" cy="${n(mark.y)}" r="${n(mark.r)}"${paint(mark)}/>`
    case 'path':
      return clipped(`<path d="${[mark.points, ...(mark.holes ?? [])].map((line) => `M${line.map((p) => p.map(n).join(' ')).join('L')}${mark.closed ? 'Z' : ''}`).join('')}"${mark.holes ? ' fill-rule="evenodd"' : ''}${paint(mark)}/>`, mark.clip) // prettier-ignore
    case 'text':
      return (
        `<text x="${n(mark.x)}" y="${n(mark.y)}" font-family="${escape(fontFamily(mark.font))}" font-size="${n(mark.size)}"` +
        (mark.bold ? ' font-weight="700"' : '') +
        (mark.italic ? ' font-style="italic"' : '') +
        (mark.underline || mark.strike
          ? ` text-decoration="${[mark.underline && 'underline', mark.strike && 'line-through'].filter(Boolean).join(' ')}"`
          : '') +
        (mark.align && mark.align !== 'left' ? ` text-anchor="${mark.align === 'center' ? 'middle' : 'end'}"` : '') +
        (mark.turn ? ` transform="rotate(${n(mark.turn)} ${n(mark.x)} ${n(mark.y)})"` : '') +
        ` fill="${escape(mark.color ?? '#000000')}" xml:space="preserve">${escape(mark.text)}</text>`
      )
    case 'image':
      return clipped(
        `<image x="${n(mark.x)}" y="${n(mark.y)}" width="${n(mark.width)}" height="${n(mark.height)}" preserveAspectRatio="none" href="data:image/jpeg;base64,${base64(mark.jpeg)}"/>`,
        mark.clip,
      )
  }
}
/** The marks as one SVG file, the size of the page. */
export const pageSvg = ({ width, height }: Page, marks: readonly Mark[], background: string | null = '#ffffff') =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}pt" height="${n(height)}pt" viewBox="0 0 ${n(width)} ${n(height)}">` +
  (background ? `<rect width="100%" height="100%" fill="${escape(background)}"/>` : '') +
  marks.map(svgMark).join('') +
  '</svg>'

/** Moves and scales marks, so that something drawn in its own box can go anywhere on a page. */
export function placeMarks(marks: readonly Mark[], dx: number, dy: number, scale = 1): Mark[] {
  const at = ([x, y]: Point): Point => [x * scale + dx, y * scale + dy]
  return marks.map((mark) => {
    if (mark.type === 'path') {
      const { strokeWidth, dash } = mark
      return {
        ...mark,
        points: mark.points.map(at),
        ...(mark.holes ? { holes: mark.holes.map((hole) => hole.map(at)) } : {}),
        ...(mark.clip ? { clip: mark.clip.map(at) } : {}),
        ...sizes(strokeWidth, dash, scale),
      }
    }
    const [x, y] = at([mark.x, mark.y])
    if (mark.type === 'text') return { ...mark, x, y, size: mark.size * scale }
    if (mark.type === 'circle')
      return { ...mark, x, y, r: mark.r * scale, ...sizes(mark.strokeWidth, mark.dash, scale) }
    const box = { ...mark, x, y, width: mark.width * scale, height: mark.height * scale }
    if (box.type === 'rect') return { ...box, ...sizes(box.strokeWidth, box.dash, scale) }
    return box.clip ? { ...box, clip: box.clip.map(at) } : box
  })
}
const sizes = (strokeWidth: number | undefined, dash: readonly number[] | undefined, scale: number) => ({
  ...(strokeWidth === undefined ? {} : { strokeWidth: strokeWidth * scale }),
  ...(dash ? { dash: dash.map((d) => d * scale) } : {}),
})
