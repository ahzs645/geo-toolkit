import { placeMarks, type Mark, type Point } from './marks.js'
import { textWidth } from './text.js'

export interface Box {
  width: number
  height: number
}

/* ---- Scale bar ---- */
export const SCALE_UNITS = {
  Kilometers: { metres: 1000, short: 'km' },
  Meters: { metres: 1, short: 'm' },
  Miles: { metres: 1609.344, short: 'mi' },
  Feet: { metres: 0.3048, short: 'ft' },
  'Nautical Miles': { metres: 1852, short: 'NM' },
  Yards: { metres: 0.9144, short: 'yd' },
} as const
export type ScaleUnit = keyof typeof SCALE_UNITS
export type ScaleBarStyle = 'line' | 'alternating'

/** The largest 1, 2, 2.5 or 5 × 10ⁿ that is not over a value. */
export function roundDown(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value) + 1e-9)
  return [5, 2.5, 2, 1].find((step) => step * power <= value * (1 + 1e-9))! * power
}
export interface ScaleBarOptions {
  /** The map's scale as the number after "1:". */
  scale: number
  units?: ScaleUnit
  divisions?: number
  /** What a division stands for. Left out, it is the largest round one that fits; given, the bar is as long as it comes out. */
  division?: number
  subdivisions?: number
  style?: ScaleBarStyle
  size?: number
  color?: string
}
/** A scale bar that fits its box: round divisions, as wide as they can be. */
export function scaleBarMarks(
  box: Box,
  {
    scale,
    units = 'Kilometers',
    divisions = 2,
    division: asked,
    subdivisions = 4,
    style = 'line',
    size = 10,
    color = '#000000',
  }: ScaleBarOptions,
) {
  const unit = SCALE_UNITS[units]
  const label = (value: number) => Number(value.toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 6 })
  /** Points on the page for one unit on the ground. */
  const perUnit = ((unit.metres / scale) * 72) / 0.0254
  // The labels at the ends stand half outside the bar, and the unit after the last one.
  const room = (value: number) =>
    box.width -
    textWidth('0', size) / 2 -
    textWidth(label(value * divisions), size) / 2 -
    textWidth(' ' + unit.short, size)
  if (!(scale > 0) || (!asked && room(1) <= 0)) return { marks: [] as Mark[], division: 0, width: 0 }
  let division = asked || roundDown(room(1) / perUnit / divisions)
  while (!asked && division * divisions * perUnit > room(division)) division = roundDown(division * 0.999)
  const left = textWidth('0', size) / 2
  const width = division * perUnit
  const bar = Math.max(4, size * 0.6)
  const top = size * 1.25
  const marks: Mark[] = []
  const at = (i: number) => left + i * width
  if (style === 'line') {
    marks.push({
      type: 'path',
      points: [
        [at(0), top + bar],
        [at(divisions), top + bar],
      ],
      stroke: color,
      strokeWidth: 1,
    })
    for (let i = 0; i <= divisions; i++)
      marks.push({
        type: 'path',
        points: [
          [at(i), top],
          [at(i), top + bar],
        ],
        stroke: color,
        strokeWidth: 1,
      })
    for (let i = 1; i < subdivisions; i++)
      marks.push({
        type: 'path',
        points: [
          [at(i / subdivisions), top + bar / 2],
          [at(i / subdivisions), top + bar],
        ],
        stroke: color,
        strokeWidth: 0.75,
      })
  } else {
    const steps = [
      ...Array.from({ length: subdivisions }, (_, i) => i / subdivisions),
      ...Array.from({ length: divisions }, (_, i) => i + 1),
    ]
    steps.slice(0, -1).forEach((from, i) =>
      marks.push({
        type: 'rect',
        x: at(from),
        y: top,
        width: at(steps[i + 1]) - at(from),
        height: bar,
        fill: i % 2 ? '#ffffff' : color,
        stroke: color,
        strokeWidth: 0.75,
      }),
    )
  }
  for (let i = 0; i <= divisions; i++)
    marks.push({ type: 'text', x: at(i), y: size, text: label(i * division), size, color, align: 'center' })
  marks.push({
    type: 'text',
    x: at(divisions) + textWidth(label(divisions * division), size) / 2,
    y: size,
    text: ' ' + unit.short,
    size,
    color,
  })
  // Its width goes from the box's left side to the end of the unit.
  return { marks, division, width: box.width - room(division) + divisions * width }
}

/* ---- North arrow ---- */
export const NORTH_ARROWS = ['Arrow', 'Half arrow', 'Compass'] as const
export type NorthArrow = (typeof NORTH_ARROWS)[number]
/** An arrow in the middle of its box. `rotation` turns it clockwise, in degrees. */
export function northArrowMarks(
  { width, height }: Box,
  style: NorthArrow = 'Arrow',
  { rotation = 0, color = '#000000' } = {},
): Mark[] {
  // Drawn about the middle of a box of 100 by 100.
  const k = Math.min(width, height) / 100
  const turn = (rotation * Math.PI) / 180
  const at = (x: number, y: number): Point => [
    width / 2 + (x * Math.cos(turn) - y * Math.sin(turn)) * k,
    height / 2 + (x * Math.sin(turn) + y * Math.cos(turn)) * k,
  ]
  const area = (fill: string, ...points: [number, number][]): Mark => ({
    type: 'path',
    closed: true,
    points: points.map(([x, y]) => at(x, y)),
    fill,
    stroke: color,
    strokeWidth: 1.5 * k,
  })
  const letter = (y: number, size: number): Mark => {
    // The letter stays upright and is centred on its place.
    const [x, middle] = at(0, y)
    return {
      type: 'text',
      x,
      y: middle + size * k * 0.36,
      text: 'N',
      size: size * k,
      bold: true,
      color,
      align: 'center',
    }
  }
  if (style === 'Half arrow')
    return [area(color, [0, -18], [0, 34], [-20, 48]), area('#ffffff', [0, -18], [0, 34], [20, 48]), letter(-36, 28)]
  if (style === 'Compass') {
    const points = [0, 90, 180, 270].flatMap((angle) => {
      const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)]
      const spin = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c + 8]
      const tip = angle ? -32 : -40
      return [
        area(color, spin(0, 0), spin(0, tip), spin(-7, -7)),
        area('#ffffff', spin(0, 0), spin(0, tip), spin(7, -7)),
      ]
    })
    return [...points, letter(-42, 16)]
  }
  return [area(color, [0, -20], [22, 48], [0, 34], [-22, 48]), letter(-36, 28)]
}

/* ---- Legend ---- */
export interface LegendSymbol {
  shape: 'point' | 'line' | 'polygon'
  /** Null for none. */
  fill?: string | null
  opacity?: number
  outline?: string | null
  /** The outline's or the line's width, and a point's diameter, in points. */
  width?: number
  size?: number
  dash?: boolean
  /** Draws the symbol itself in its place, for a marker or a pattern of the host's own. */
  draw?: (box: Box) => readonly Mark[]
}
export interface LegendItem {
  /** Left out where the one class says enough. */
  name?: string
  classes: readonly {
    label: string
    symbol?: LegendSymbol
    /** A raster's colours, from low to high. */ ramp?: readonly string[]
  }[]
}
export interface LegendOptions {
  title?: string
  size?: number
  color?: string
}
const patch = { width: 24, gap: 6 }
export function symbolMarks(
  { width, height }: Box,
  { shape, fill, opacity, outline, width: line = 1, size = 6, dash, draw }: LegendSymbol,
): Mark[] {
  if (draw) return [...draw({ width, height })]
  const stroke = outline
    ? { stroke: outline, strokeWidth: line, ...(dash ? { dash: [4 * line, 2.5 * line] } : {}) }
    : {}
  const inside = fill ? { fill, opacity } : {}
  if (shape === 'point')
    return [{ type: 'circle', x: width / 2, y: height / 2, r: Math.min(size, height * 1.4) / 2, ...inside, ...stroke }]
  if (shape === 'line')
    return [
      {
        type: 'path',
        points: [
          [0, height / 2],
          [width, height / 2],
        ],
        ...stroke,
      },
    ]
  return [{ type: 'rect', x: 0, y: 0, width, height, ...inside, ...stroke }]
}
/** Lays the items out in columns as tall as the box, and makes the letters smaller until they fit. */
export function legendMarks(
  box: Box,
  items: readonly LegendItem[],
  { title, size = 10, color = '#000000' }: LegendOptions = {},
): { marks: Mark[]; size: number } {
  for (let now = size; ; now *= 0.92) {
    const laid = flow(box, items, title, now, color)
    if (laid.fits || now < 3) return { marks: laid.marks, size: now }
  }
}
function flow(box: Box, items: readonly LegendItem[], title: string | undefined, size: number, color: string) {
  const marks: Mark[] = []
  const k = size / 10
  const swatch = { width: patch.width * k, height: size }
  const lineHeight = size * 1.35
  let top = 0
  if (title) {
    const large = size * 1.4
    marks.push({ type: 'text', x: 0, y: large, text: title, size: large, bold: true, color })
    top = large * 1.5
  }
  let [x, y, column] = [0, top, title ? textWidth(title, size * 1.4, true) : 0]
  let wide = column
  let tall = top
  if (title) column = 0
  const next = (needed: number) => {
    if (y + needed <= box.height || y === top) return
    x += column + 14 * k
    y = top
    column = 0
  }
  const took = (width: number, height: number) => {
    column = Math.max(column, width)
    y += height
    wide = Math.max(wide, x + width)
    tall = Math.max(tall, y)
  }
  items.forEach((item, i) => {
    if (i && y > top) y += size * 0.45
    if (item.name) {
      // A name keeps its first class with it.
      next(lineHeight * 2)
      marks.push({ type: 'text', x, y: y + size, text: item.name, size, bold: true, color })
      took(textWidth(item.name, size, true), lineHeight)
    }
    for (const each of item.classes) {
      const height = each.ramp ? size * 5 : lineHeight
      next(height)
      const left = x
      if (each.ramp) {
        const step = (height - size * 0.4) / each.ramp.length
        const colours = [...each.ramp].reverse()
        colours.forEach((fill, at) =>
          marks.push({ type: 'rect', x: left, y: y + at * step, width: swatch.width * 0.6, height: step + 0.2, fill }),
        )
        const [low, high] = each.label.split('\n')
        const text = left + swatch.width * 0.6 + patch.gap * k
        marks.push(
          { type: 'text', x: text, y: y + size, text: high ?? '', size, color },
          { type: 'text', x: text, y: y + height - size * 0.5, text: low, size, color },
        )
        took(text - x + Math.max(textWidth(low, size), textWidth(high ?? '', size)), height)
        continue
      }
      if (each.symbol) marks.push(...placeMarks(symbolMarks(swatch, each.symbol), left, y + size * 0.12))
      const text = left + swatch.width + patch.gap * k
      marks.push({ type: 'text', x: text, y: y + size, text: each.label, size, color })
      took(text - x + textWidth(each.label, size), lineHeight)
    }
  })
  return { marks, fits: wide <= box.width + 0.01 && tall <= box.height + size * 0.4 }
}
/* ---- Text ---- */
export interface TextStyle {
  size?: number
  bold?: boolean
  color?: string
}
/** A part of a text in a style of its own, over the one of the whole. */
export type TextRun = TextStyle & { text: string }
export interface TextOptions extends TextStyle {
  /** `justify` fills every line of a paragraph but its last. */
  align?: 'left' | 'center' | 'right' | 'justify'
}
type Piece = Required<Pick<TextRun, 'text' | 'size'>> & TextStyle & { width: number }
type Word = { pieces: Piece[]; space: Piece; width: number }
const sameStyle = (a: TextStyle, b: TextStyle) => a.size === b.size && !a.bold === !b.bold && a.color === b.color
/** A text, or parts of it in styles of their own, wrapped to its box from the top. */
export function textMarks(
  box: Box,
  text: string | readonly TextRun[],
  { size = 12, bold, color, align = 'left' }: TextOptions = {},
): Mark[] {
  const runs = typeof text === 'string' ? [{ text }] : text
  const paragraphs: Word[][] = [[]]
  let open: Word | undefined
  for (const run of runs) {
    const style = { size: run.size ?? size, bold: run.bold ?? bold, color: run.color ?? color }
    const piece = (part: string): Piece => ({ ...style, text: part, width: textWidth(part, style.size, style.bold) })
    run.text.split(/\r?\n/).forEach((paragraph, line) => {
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
    const whole = parts.length === 1 && align !== 'justify'
    for (const part of parts) {
      if (!part.text.trim()) continue
      const at = !whole ? part.x : align === 'center' ? box.width / 2 : align === 'right' ? box.width : 0
      marks.push({ type: 'text', x: at, y: top + tall, text: part.text, size: part.size, bold: part.bold, color: part.color, align: whole ? align : 'left' }) // prettier-ignore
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
  return marks
}
