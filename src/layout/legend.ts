import { color as parsed } from 'd3'
import { samplePalette } from '../scales/paletteScale.js'
import { placeMarks, type Mark } from './marks.js'
import type { Box } from './surrounds.js'
import { lineMarks, lineLength, type TextStyle } from './text-marks.js'

const rampSteps = 48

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
/** The kinds of text in a legend: its title, the names of layers, the headings of their classes and the labels. */
export type LegendText = 'title' | 'name' | 'heading' | 'label'
export type LegendTexts = Partial<Record<LegendText, TextStyle>>
export interface LegendItem {
  /** Left out where the one class says enough. */
  name?: string
  /** Under the name: what the classes are of. */
  heading?: string
  classes: readonly {
    label: string
    symbol?: LegendSymbol
    /** A raster's colours, from low to high; a few are blended into a smooth ramp. */ ramp?: readonly string[]
  }[]
  /** Text of its own, over that of the legend. */
  texts?: LegendTexts
  /** Of a patch, in points. */
  patch?: Partial<Box>
  /** The label comes before the patch. */
  labelFirst?: boolean
  /** Its classes stay under each other. */
  together?: boolean
  /** It starts a column, where the columns are made by hand. */
  newColumn?: boolean
}
/**
 * What gives where the items do not fit the box: `columns-size` makes more columns and then smaller letters, `size` only
 * smaller letters, `columns` only more columns, `frame` the box itself, and with `manual` a column starts at the items
 * that say so.
 */
export type LegendFitting = 'columns-size' | 'size' | 'columns' | 'frame' | 'manual'
export interface LegendOptions {
  title?: string
  /** The size and the colour of all text that says none of its own; the title is larger by 1.4. */
  size?: number
  color?: string
  texts?: LegendTexts
  fitting?: LegendFitting
  /** The smallest the letters get. */
  least?: number
  /** Of `size` and `frame`. */
  columns?: number
  /** Labels wider than this go on in another line. */
  wrap?: number
}
export interface LegendLaid {
  marks: Mark[]
  /** Of the text that says none of its own, as it was made to fit. */
  size: number
  /** Whether there was room for everything. What had none is left out. */
  fits: boolean
  /** What it takes, or would. */
  box: Box
}
const patchWidth = 24
const patchGap = 6
const rowOf = 1.35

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
  if (shape === 'line') return [{ type: 'path', points: [[0, height / 2], [width, height / 2]], ...stroke }] // prettier-ignore
  return [{ type: 'rect', x: 0, y: 0, width, height, ...inside, ...stroke }]
}

/** Lays the items out in its box, and fits them to it as `fitting` says. */
export function legendMarks(box: Box, items: readonly LegendItem[], options: LegendOptions = {}): LegendLaid {
  const { size = 10, fitting = 'columns-size', least = 3 } = options
  const smaller = fitting === 'columns-size' || fitting === 'size'
  for (let now = size; ; now = Math.max(least, now * 0.92)) {
    const laid = flow(box, items, options, now / size)
    if (laid.fits || !smaller || now <= least) return { ...laid, size: now }
  }
}

/** A part of a column: a name, a heading or a class. */
interface Block {
  width: number
  height: number
  /** Above it, but at the top of a column. */
  gap: number
  /** It stays with the one after it. */
  tied?: boolean
  newColumn?: boolean
  draw: (x: number, y: number) => Mark[]
}
/** Breaks a label at spaces where it is wider than there is room. */
function wrapped(text: string, style: TextStyle, width: number | undefined): string[] {
  return text.split('\n').flatMap((paragraph) => {
    if (!width) return [paragraph]
    const lines: string[] = []
    for (const word of paragraph.split(' ')) {
      const longer = lines.length ? `${lines.at(-1)} ${word}` : word
      if (lines.length && lineLength(longer, style) <= width) lines[lines.length - 1] = longer
      else lines.push(word)
    }
    return lines
  })
}
function blocksOf(item: LegendItem, { size = 10, color = '#000000', texts, wrap }: LegendOptions, k: number): Block[] {
  const styleOf = (kind: LegendText): TextStyle & { size: number } => {
    const style: TextStyle = { size, color, bold: kind === 'name', ...texts?.[kind], ...item.texts?.[kind] }
    return { ...style, size: (style.size ?? size) * k }
  }
  const label = styleOf('label')
  const swatch = { width: (item.patch?.width ?? (patchWidth * (label.size / k)) / 10) * k, height: (item.patch?.height ?? label.size / k) * k } // prettier-ignore
  const gap = (patchGap * label.size) / 10
  const head = (text: string, kind: 'name' | 'heading'): Block => {
    const style = styleOf(kind)
    return { width: lineLength(text, style), height: style.size * rowOf, gap: 0, tied: true, draw: (x, y) => lineMarks(text, { x, y: y + style.size }, style) } // prettier-ignore
  }
  const labels = item.classes.map((each) => (each.ramp ? [] : wrapped(each.label, label, wrap && wrap * k)))
  const longest = Math.max(0, ...labels.flat().map((line) => lineLength(line, label)))
  const classes = item.classes.map((each, i): Block => {
    if (each.ramp) {
      const height = label.size * 5
      const colours = (each.ramp.length < rampSteps ? samplePalette({ colors: each.ramp }, rampSteps).map((mixed) => parsed(mixed)!.formatHex()) : [...each.ramp]).reverse() // prettier-ignore
      const step = (height - label.size * 0.4) / colours.length
      const [low, high = ''] = each.label.split('\n')
      const text = swatch.width * 0.6 + gap
      return {
        width: text + Math.max(lineLength(low, label), lineLength(high, label)), height, gap: 0,
        draw: (x, y) => [
          ...colours.map((fill, at): Mark => ({ type: 'rect', x, y: y + at * step, width: swatch.width * 0.6, height: step + 0.2, fill })),
          ...lineMarks(high, { x: x + text, y: y + label.size }, label), ...lineMarks(low, { x: x + text, y: y + height - label.size * 0.5 }, label),
        ],
      } // prettier-ignore
    }
    const lines = labels[i]
    const written = (lines.length * rowOf - (rowOf - 1)) * label.size
    const tall = Math.max(written, each.symbol ? swatch.height : 0)
    const wide = Math.max(0, ...lines.map((line) => lineLength(line, label)))
    const [patchAt, textAt] = item.labelFirst ? [longest + gap, 0] : [0, swatch.width + gap]
    return {
      width: item.labelFirst ? patchAt + swatch.width : lines.some(Boolean) ? textAt + wide : swatch.width,
      height: tall + label.size * (rowOf - 1), gap: 0,
      draw: (x, y) => [
        ...(each.symbol ? placeMarks(symbolMarks(swatch, each.symbol), x + patchAt, y + label.size * 0.12 + (tall - swatch.height) / 2) : []),
        ...lines.flatMap((line, at) => (line ? lineMarks(line, { x: x + textAt, y: y + (tall - written) / 2 + label.size * (1 + at * rowOf) }, label) : [])),
      ],
    } // prettier-ignore
  })
  if (item.together) classes.slice(0, -1).forEach((block) => (block.tied = true))
  const all = [...(item.name ? [head(item.name, 'name')] : []), ...(item.heading ? [head(item.heading, 'heading')] : []), ...classes] // prettier-ignore
  if (all[0]) Object.assign(all[0], { gap: label.size * 0.45, newColumn: item.newColumn })
  if (all.length) delete all[all.length - 1].tied
  return all
}
function flow(box: Box, items: readonly LegendItem[], options: LegendOptions, k: number): Omit<LegendLaid, 'size'> {
  const { title, size = 10, color = '#000000', texts, fitting = 'columns-size', columns = 1 } = options
  const marks: Mark[] = []
  let [top, wide] = [0, 0]
  if (title) {
    const style = { size: size * 1.4, bold: true, color, ...texts?.title }
    const large = { ...style, size: style.size * k }
    marks.push(...lineMarks(title, { x: 0, y: large.size }, large))
    top = large.size * 1.5
    wide = lineLength(title, large)
  }
  const blocks = items.flatMap((item) => blocksOf(item, options, k))
  // What stays together goes to a column as one.
  const groups: Block[][] = []
  blocks.forEach((block, i) => (i && blocks[i - 1].tied ? groups[groups.length - 1].push(block) : groups.push([block])))
  const highOf = (group: Block[]) => group.reduce((sum, b, i) => sum + b.height + (i ? b.gap : 0), 0)
  const slack = size * k * 0.4
  const into = (height: number, most: number) => {
    const made: Block[][] = []
    let y = Infinity
    for (const group of groups) {
      const starts = fitting === 'manual' ? !!group[0].newColumn || !made.length : y + group[0].gap + highOf(group) > height + 0.01 && made.length < most // prettier-ignore
      if (starts || !made.length) {
        made.push([])
        y = 0
      } else y += group[0].gap
      made[made.length - 1].push(...group)
      y += highOf(group)
    }
    return made
  }
  let laid: Block[][]
  if (fitting === 'frame') {
    // The lowest box in which that many columns hold everything.
    const total = highOf(groups.flat())
    let [low, high] = [Math.max(0, ...groups.map(highOf)), total]
    laid = into(high, Infinity)
    for (let i = 0; i < 24 && high - low > 0.05; i++) {
      const middle = (low + high) / 2
      const tried = into(middle, Infinity)
      if (tried.length <= Math.max(1, columns)) [high, laid] = [middle, tried]
      else low = middle
    }
    const first = into(low, Infinity)
    if (first.length <= Math.max(1, columns)) laid = first
  } else laid = into(box.height - top, fitting === 'size' ? Math.max(1, columns) : Infinity)
  let [x, tall, fits] = [0, top, true]
  const room = fitting !== 'frame'
  for (const column of laid) {
    const width = Math.max(0, ...column.map((b) => b.width))
    if (x + width > box.width + 0.01) fits = false
    let y = top
    column.forEach((block, i) => {
      if (i) y += block.gap
      const inside = !room || (x + width <= box.width + 0.01 && y + block.height <= box.height + slack)
      if (y + block.height > box.height + slack) fits = false
      if (inside) marks.push(...block.draw(x, y))
      y += block.height
    })
    tall = Math.max(tall, y)
    wide = Math.max(wide, x + width)
    x += width + (14 * size * k) / 10
  }
  if (room && wide > box.width + 0.01) fits = false
  return { marks, fits: fits || !room, box: { width: wide, height: tall } }
}
