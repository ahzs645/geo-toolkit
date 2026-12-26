import type { Mark, Page, Point, Ring } from './marks.js'
import { standardFont, textWidth, winAnsi, type LetterStyle } from './text.js'

const n = (value: number) => String(Math.round(value * 1000) / 1000)
const rgb = (color: string) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1]
  if (!hex) throw new RangeError(`Colours on a page are #rrggbb, not ${color}`)
  return [0, 2, 4].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ')
}
/** Bézier handles of a quarter circle. */
const curve = 0.5522847498

const faces = {
  Helvetica: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  Times: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  Courier: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
}
/** Which of the fonts built into every reader a text is in. */
const faceOf = ({ font, bold, italic }: LetterStyle) =>
  faces[standardFont(font) ?? 'Helvetica'][(italic ? 2 : 0) + (bold ? 1 : 0)]
/**
 * Whether the built-in fonts have every letter: Helvetica, Times and Courier, and those that are as wide. Where they
 * have not, write the page as one picture.
 */
export const pdfCanWrite = (marks: readonly Mark[]) =>
  marks.every((mark) => mark.type !== 'text' || (winAnsi(mark.text) !== null && standardFont(mark.font) !== null))

export interface PdfOptions {
  title?: string
  background?: string | null
}
export interface PdfPage {
  page: Page
  marks: readonly Mark[]
}
/** A one-page PDF with real lines and letters. Images go in as the JPEG files they are. */
export const pagePdf = (page: Page, marks: readonly Mark[], options: PdfOptions = {}): Uint8Array =>
  pagesPdf([{ page, marks }], options)

/** A PDF of several pages, each with its own size. What they show alike, such as one picture, is in it once. */
export function pagesPdf(pages: readonly PdfPage[], { title, background = '#ffffff' }: PdfOptions = {}): Uint8Array {
  if (!pages.length) throw new RangeError('A PDF has at least one page')
  if (!pages.every(({ marks }) => pdfCanWrite(marks)))
    throw new RangeError('A letter on this page is not in the fonts of a PDF')
  const objects: (string | Uint8Array)[][] = []
  const add = (...body: (string | Uint8Array)[]) => objects.push(body)
  const alphas = new Map<string, number>()
  const pictures = new Map<Uint8Array, number>()
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('') // The list of pages, once their numbers are known.
  const fonts = new Map<string, number>()
  const face = (name: string) => {
    if (!fonts.has(name))
      fonts.set(name, add(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`))
    return `/F${fonts.get(name)}`
  }
  face('Helvetica')
  face('Helvetica-Bold')
  add(
    `<< /Producer (geo-toolkit)${
      title === undefined
        ? ''
        : ` /Title <FEFF${[...title]
            .flatMap((c) => (c.length > 1 ? [c.charCodeAt(0), c.charCodeAt(1)] : [c.charCodeAt(0)]))
            .map((c) => c.toString(16).padStart(4, '0'))
            .join('')}>`
    } >>`,
  )
  const kids = pages.map(({ page, marks }) => {
    const { content, images } = pageContent(page, marks, background, add, alphas, pictures, face)
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    return add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(page.width)} ${n(page.height)}] /Contents ${stream} 0 R /Resources << /Font << ${[...fonts.values()].map((id) => `/F${id} ${id} 0 R`).join(' ')} >>` +
        (images.size ? ` /XObject << ${[...images].map((id) => `/I${id} ${id} 0 R`).join(' ')} >>` : '') +
        (alphas.size ? ` /ExtGState << ${[...alphas.values()].map((id) => `/A${id} ${id} 0 R`).join(' ')} >>` : '') +
        ' >> >>',
    )
  })
  objects[1] = [`<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(' ')}] /Count ${kids.length} >>`]
  return written(objects)
}
/** What draws a page, and the pictures it uses. */
function pageContent(
  { width, height }: Page,
  marks: readonly Mark[],
  background: string | null,
  add: (...body: (string | Uint8Array)[]) => number,
  alphas: Map<string, number>,
  pictures: Map<Uint8Array, number>,
  face: (name: string) => string,
) {
  const images = new Set<number>()
  const content: string[] = []
  const y = (value: number) => height - value

  /** `ca` is how strong a fill is, `CA` a line. */
  const alpha = (value: number, of: 'ca' | 'CA' = 'ca') => {
    const key = `/${of} ${n(value)}`
    if (!alphas.has(key)) alphas.set(key, add(`<< /Type /ExtGState ${key} >>`))
    return `/A${alphas.get(key)} gs`
  }
  const clip = (ring?: Ring) => (ring ? [line(ring, true) + ' W n'] : [])
  const shape = (path: string, mark: Extract<Mark, { type: 'rect' | 'path' | 'circle' }>) => {
    const stroke = mark.stroke && (mark.strokeWidth ?? 1) > 0
    if (!mark.fill && !stroke) return
    content.push(
      'q',
      ...clip('clip' in mark ? mark.clip : undefined),
      ...(mark.fill
        ? [rgb(mark.fill) + ' rg', ...(mark.opacity !== undefined && mark.opacity < 1 ? [alpha(mark.opacity)] : [])]
        : []),
      ...(stroke
        ? [
            rgb(mark.stroke!) + ' RG',
            n(mark.strokeWidth ?? 1) + ' w',
            ...(mark.dash?.length ? [`[${mark.dash.map(n).join(' ')}] 0 d`] : []),
            ...(mark.cap && mark.cap !== 'butt' ? [(mark.cap === 'round' ? 1 : 2) + ' J'] : []),
            ...(mark.join && mark.join !== 'miter' ? [(mark.join === 'round' ? 1 : 2) + ' j'] : []),
            ...(mark.strokeOpacity !== undefined && mark.strokeOpacity < 1 ? [alpha(mark.strokeOpacity, 'CA')] : []),
          ]
        : []),
      path,
      (mark.fill ? (stroke ? 'B' : 'f') : 'S') + (mark.fill && 'holes' in mark && mark.holes ? '*' : ''),
      'Q',
    )
  }
  const line = (points: readonly Point[], closed?: boolean) =>
    points.map(([px, py], i) => `${n(px)} ${n(y(py))} ${i ? 'l' : 'm'}`).join(' ') + (closed ? ' h' : '')
  if (background)
    shape(`0 0 ${n(width)} ${n(height)} re`, { type: 'rect', x: 0, y: 0, width, height, fill: background })
  for (const mark of marks) {
    if (mark.type === 'rect')
      shape(`${n(mark.x)} ${n(y(mark.y + mark.height))} ${n(mark.width)} ${n(mark.height)} re`, mark)
    else if (mark.type === 'path')
      shape([mark.points, ...(mark.holes ?? [])].map((each) => line(each, mark.closed)).join(' '), mark)
    else if (mark.type === 'circle') {
      const { x: cx, r } = mark
      const cy = y(mark.y)
      const k = r * curve
      const to = (...v: number[]) => v.map(n).join(' ') + ' c'
      shape(
        [
          `${n(cx + r)} ${n(cy)} m`,
          to(cx + r, cy + k, cx + k, cy + r, cx, cy + r),
          to(cx - k, cy + r, cx - r, cy + k, cx - r, cy),
          to(cx - r, cy - k, cx - k, cy - r, cx, cy - r),
          to(cx + k, cy - r, cx + r, cy - k, cx + r, cy),
          'h',
        ].join(' '),
        mark,
      )
    } else if (mark.type === 'text') {
      const ruled = mark.underline || mark.strike
      const wide = ruled || (mark.align && mark.align !== 'left') ? textWidth(mark.text, mark.size, mark) : 0
      const back = mark.align === 'center' ? wide / 2 : mark.align === 'right' ? wide : 0
      // The turn is clockwise on the page, whose y goes down, and a PDF's goes up.
      const angle = (-(mark.turn ?? 0) * Math.PI) / 180
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
      const start = `${n(mark.x - back * cos)} ${n(y(mark.y) - back * sin)}`
      const letters = winAnsi(mark.text)!
        .map((c) => c.toString(16).padStart(2, '0'))
        .join('')
      content.push(
        'BT',
        rgb(mark.color ?? '#000000') + ' rg',
        `${face(faceOf(mark))} ${n(mark.size)} Tf`,
        mark.turn ? `${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${start} Tm` : start + ' Td',
        `<${letters}> Tj`,
        'ET',
      )
      // The lines go along the text, however it is turned.
      for (const up of [...(mark.underline ? [-0.1] : []), ...(mark.strike ? [0.28] : [])]) {
        const [px, py] = [mark.x - back * cos - up * mark.size * sin, y(mark.y) - back * sin + up * mark.size * cos]
        content.push(
          'q',
          rgb(mark.color ?? '#000000') + ' RG',
          n(mark.size * 0.05) + ' w',
          `${n(px)} ${n(py)} m ${n(px + wide * cos)} ${n(py + wide * sin)} l S`,
          'Q',
        )
      }
    } else {
      let id = pictures.get(mark.jpeg)
      if (!id) {
        id = add(
          `<< /Type /XObject /Subtype /Image /Width ${mark.pixelWidth} /Height ${mark.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${mark.jpeg.length} >>\nstream\n`,
          mark.jpeg,
          '\nendstream',
        )
        pictures.set(mark.jpeg, id)
      }
      images.add(id)
      content.push(
        'q',
        ...clip(mark.clip),
        `${n(mark.width)} 0 0 ${n(mark.height)} ${n(mark.x)} ${n(y(mark.y + mark.height))} cm`,
        `/I${id} Do`,
        'Q',
      )
    }
  }
  return { content: content.join('\n'), images }
}
/** The file of numbered objects, with the list of where each starts. */
function written(objects: readonly (string | Uint8Array)[][]) {
  const text = new TextEncoder()
  const parts: Uint8Array[] = []
  let length = 0
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? text.encode(part) : part
    parts.push(bytes)
    length += bytes.length
  }
  write('%PDF-1.4\n')
  write(new Uint8Array([37, 226, 227, 207, 211, 10]))
  const offsets = objects.map((body, i) => {
    const offset = length
    write(`${i + 1} 0 obj\n`)
    body.forEach(write)
    write('\nendobj\n')
    return offset
  })
  const start = length
  write(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
      offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('') +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${start}\n%%EOF\n`,
  )
  const file = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    file.set(part, at)
    at += part.length
  }
  return file
}
