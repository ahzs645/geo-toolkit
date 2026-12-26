import type { Mark } from './marks.js'
import type { Box } from './surrounds.js'
import { lineMarks, lineLength, type TextStyle } from './text-marks.js'

export interface TableField {
  heading: string
  align?: 'left' | 'center' | 'right'
}
export interface TableOptions {
  size?: number
  color?: string
  headingSize?: number
  headingColor?: string
  headingAlign?: 'left' | 'center' | 'right'
  headingFill?: string
  /** Of the rows and of the headings, but for their size and colour. */
  text?: TextStyle
  headingText?: TextStyle
  /** The colours of the rows, in turn. Null is none. */
  fills?: readonly (string | null)[]
  /** Under the headings and round each column of the frame. */
  line?: string
  lineWidth?: number
  /** Between columns of the frame, when the rows go on beside themselves. */
  gap?: number
}
export interface TableLaid {
  marks: Mark[]
  /** How many of the rows and of the fields there was room for. */
  rows: number
  fields: number
}
/**
 * A table in its box: as wide as it while the rows fit under each other, and otherwise in several columns, each with
 * the headings. A field for which there is no width is left out, the last first.
 */
export function tableMarks(
  box: Box,
  fields: readonly TableField[],
  rows: readonly (readonly string[])[],
  {
    size = 8,
    color = '#000000',
    headingSize = size,
    headingColor = color,
    headingAlign,
    headingFill,
    text,
    headingText,
    fills = [],
    line,
    lineWidth = 0.5,
    gap = 10,
  }: TableOptions = {},
): TableLaid {
  const letters: TextStyle = { ...text, size, color }
  const headings: TextStyle = { bold: true, ...headingText, size: headingSize, color: headingColor }
  const pad = size * 0.5
  const tall = size * 1.5
  const head = headingSize * 1.7
  const widths = fields.map(({ heading }, i) =>
    rows.reduce((wide, row) => Math.max(wide, lineLength(row[i] ?? '', letters)), lineLength(heading, headings)) + pad * 2,
  ) // prettier-ignore
  let shown = 0
  let natural = 0
  while (shown < fields.length && natural + widths[shown] <= box.width + 0.01) natural += widths[shown++]
  const depth = Math.max(0, Math.floor((box.height - head) / tall + 1e-6))
  if (!shown || head > box.height) return { marks: [], rows: 0, fields: shown }
  const wanted = Math.max(1, Math.ceil(rows.length / Math.max(1, depth)))
  const columns = Math.max(1, Math.min(wanted, Math.floor((box.width + gap) / (natural + gap) + 1e-6)))
  // Columns of the frame share its width, as fields do that of a column.
  const width = columns === 1 && wanted > 1 ? box.width : (box.width - gap * (columns - 1)) / columns
  const grow = width / natural
  const marks: Mark[] = []
  const put = (text: string, x: number, wide: number, y: number, align: TableField['align'], style: TextStyle) => {
    if (text) marks.push(...lineMarks(text, { x: align === 'center' ? x + wide / 2 : align === 'right' ? x + wide - pad : x + pad, y, align: align ?? 'left' }, style)) // prettier-ignore
  }
  for (let column = 0; column < columns; column++) {
    const left = column * (width + gap)
    const some = rows.slice(column * depth, (column + 1) * depth)
    if (headingFill) marks.push({ type: 'rect', x: left, y: 0, width, height: head, fill: headingFill })
    some.forEach((_, i) => {
      const fill = fills.length ? fills[i % fills.length] : null
      if (fill) marks.push({ type: 'rect', x: left, y: head + i * tall, width, height: tall, fill })
    })
    let x = left
    for (let i = 0; i < shown; i++) {
      const wide = widths[i] * grow
      put(fields[i].heading, x, wide, head * 0.5 + headingSize * 0.36, headingAlign ?? fields[i].align, headings) // prettier-ignore
      some.forEach((row, at) => put(row[i] ?? '', x, wide, head + at * tall + tall / 2 + size * 0.36, fields[i].align, letters)) // prettier-ignore
      x += wide
    }
    if (line)
      marks.push(
        { type: 'path', points: [[left, head], [left + width, head]], stroke: line, strokeWidth: lineWidth },
        { type: 'rect', x: left, y: 0, width, height: head + some.length * tall, stroke: line, strokeWidth: lineWidth },
      ) // prettier-ignore
  }
  return { marks, rows: Math.min(rows.length, columns * depth), fields: shown }
}
