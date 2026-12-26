import { placeMarks, type Mark } from './marks.js'
import type { Box } from './surrounds.js'
import { casedText, textWidth, type LetterStyle, type TextCase } from './text.js'

export interface TextStyle extends LetterStyle {
  size?: number
  color?: string
  underline?: boolean
  strike?: boolean
  textCase?: TextCase
}
/** A part of a text in a style of its own, over the one of the whole. */
export type TextRun = TextStyle & { text: string }
export interface TextOptions extends TextStyle {
  /** `justify` fills every line of a paragraph but its last. */
  align?: 'left' | 'center' | 'right' | 'justify'
  /** Where the text is in a box that is higher. */
  vertical?: 'top' | 'center' | 'bottom'
}
type Piece = Required<Pick<TextRun, 'text' | 'size'>> & TextStyle & { width: number }
type Word = { pieces: Piece[]; space: Piece; width: number }
const sameStyle = (a: TextStyle, b: TextStyle) =>
  a.size === b.size &&
  a.color === b.color &&
  a.font === b.font &&
  (['bold', 'italic', 'underline', 'strike'] as const).every((key) => !a[key] === !b[key])
/** What of a style goes on a mark, without what is left out. */
const inked = ({ bold, italic, underline, strike, font, color }: TextStyle) =>
  Object.fromEntries(Object.entries({ bold, italic, underline, strike, font, color }).filter(([, value]) => value !== undefined)) as Omit<TextStyle, 'size'> // prettier-ignore
export interface LinePlace {
  x: number
  y: number
  align?: 'left' | 'center' | 'right'
  /** In degrees, clockwise, about `x` and `y`. */
  turn?: number
}
/** One line of text in a style, at the left, the middle or the right of `x`; small capitals are several marks. */
export function lineMarks(
  text: string,
  { x, y, align = 'left', turn }: LinePlace,
  { size = 10, textCase, ...style }: TextStyle,
): Mark[] {
  const parts = casedText(text, textCase)
  const turned = turn ? { turn } : {}
  if (parts.length === 1) return [{ type: 'text', x, y, text: parts[0].text, size: size * parts[0].share, ...inked(style), ...(align === 'left' ? {} : { align }), ...turned }] // prettier-ignore
  const wide = lineLength(text, { size, textCase, ...style })
  const angle = ((turn ?? 0) * Math.PI) / 180
  let along = align === 'center' ? -wide / 2 : align === 'right' ? -wide : 0
  return parts.map((part) => {
    const mark: Mark = { type: 'text', x: x + along * Math.cos(angle), y: y + along * Math.sin(angle), text: part.text, size: size * part.share, ...inked(style), ...turned } // prettier-ignore
    along += textWidth(part.text, size * part.share, style)
    return mark
  })
}
export const lineLength = (text: string, { size = 10, textCase, ...style }: TextStyle) =>
  casedText(text, textCase).reduce((sum, part) => sum + textWidth(part.text, size * part.share, style), 0)
/** A text, or parts of it in styles of their own, wrapped to its box from the top. */
export function textMarks(
  box: Box,
  text: string | readonly TextRun[],
  { size = 12, align = 'left', vertical = 'top', textCase, ...whole }: TextOptions = {},
): Mark[] {
  const runs = (typeof text === 'string' ? [{ text }] : text).flatMap(
    (run: TextRun) =>
    casedText(run.text, run.textCase ?? textCase).map((part): TextRun => ({ ...run, text: part.text, ...(part.share === 1 ? {} : { size: (run.size ?? size) * part.share }) })), // prettier-ignore
  )
  const paragraphs: Word[][] = [[]]
  let open: Word | undefined
  for (const run of runs) {
    const { text: words, ...own } = run
    const style = { ...whole, ...own, size: run.size ?? size }
    const piece = (part: string): Piece => ({ ...style, text: part, width: textWidth(part, style.size, style) })
    words.split(/\r?\n/).forEach((paragraph, line) => {
      if (line) {
        paragraphs.push([])
        open = undefined
      }
      paragraph.split(' ').forEach((part, i) => {
        if (i || !open) paragraphs.at(-1)!.push((open = { pieces: [], space: piece(' '), width: 0 }))
        if (part) {
          const added = piece(part)
          open.pieces.push(added)
          open.width += added.width
        }
      })
    })
  }
  const marks: Mark[] = []
  let top = 0
  const put = (line: Word[], last: boolean) => {
    const tall = Math.max(...line.flatMap(({ pieces }) => pieces.map((p) => p.size)), 0) || size
    const width = line.reduce((sum, word, i) => sum + word.width + (i ? word.space.width : 0), 0)
    const free = box.width - width
    const extra = align === 'justify' && !last && line.length > 1 ? Math.max(0, free) / (line.length - 1) : 0
    // What stands side by side in one style is one text, so that a file keeps its words together.
    const parts: (Piece & { x: number })[] = []
    let x = align === 'center' ? free / 2 : align === 'right' ? free : 0
    const add = (piece: Piece) => {
      const before = parts.at(-1)
      if (before && !extra && sameStyle(before, piece)) {
        before.text += piece.text
        before.width += piece.width
      } else parts.push({ ...piece, x })
      x += piece.width
    }
    line.forEach((word, i) => {
      if (i && extra) x += word.space.width + extra
      else if (i) add(word.space)
      word.pieces.forEach(add)
    })
    const single = parts.length === 1 && align !== 'justify'
    for (const part of parts) {
      if (!part.text.trim()) continue
      const at = !single ? part.x : align === 'center' ? box.width / 2 : align === 'right' ? box.width : 0
      marks.push({ type: 'text', x: at, y: top + tall, text: part.text, size: part.size, ...inked(part), align: single ? align : 'left' }) // prettier-ignore
    }
    top += tall * 1.2
  }
  for (const words of paragraphs) {
    let line: Word[] = []
    let width = 0
    for (const word of words) {
      const longer = width + word.space.width + word.width
      if (line.some((w) => w.pieces.length) && longer > box.width) {
        put(line, false)
        line = [word]
        width = word.width
      } else {
        width = line.length ? longer : word.width
        line.push(word)
      }
    }
    put(line, true)
  }
  const down = vertical === 'top' ? 0 : (box.height - top) * (vertical === 'center' ? 0.5 : 1)
  return down ? placeMarks(marks, 0, down) : marks
}
/** How wide the widest line of a text is and how high all are, wrapped to a width or not at all. */
export function textExtent(text: string | readonly TextRun[], options: TextOptions = {}, width = Infinity): Box {
  const marks = textMarks({ width, height: 0 }, text, { ...options, align: 'left', vertical: 'top' })
  const { size = 12 } = options
  let [wide, high] = [0, 0]
  for (const mark of marks) {
    if (mark.type !== 'text') continue
    wide = Math.max(wide, mark.x + textWidth(mark.text, mark.size, mark))
    high = Math.max(high, mark.y + mark.size * 0.2)
  }
  return { width: wide, height: high || size * 1.2 }
}
/** The largest size, up to the one asked for and down to `least`, at which a text fits its box. Its parts keep their shares. */
export function fittedText(
  box: Box,
  text: string | readonly TextRun[],
  options: TextOptions = {},
  least = 4,
): { runs: TextRun[]; size: number; fits: boolean } {
  const { size = 12 } = options
  const runs = typeof text === 'string' ? [{ text }] : text
  for (let now = size; ; now = Math.max(least, now * 0.96)) {
    const share = now / size
    const smaller = runs.map((run) => (run.size ? { ...run, size: run.size * share } : { ...run }))
    const extent = textExtent(smaller, { ...options, size: now }, box.width)
    const fits = extent.width <= box.width + 0.01 && extent.height <= box.height + 0.01
    if (fits || now <= least) return { runs: smaller, size: now, fits }
  }
}
