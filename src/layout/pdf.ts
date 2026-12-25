import type { Mark, Page, Point } from './marks.js'
import { textWidth, winAnsi } from './text.js'

const n = (value: number) => String(Math.round(value * 1000) / 1000)
const rgb = (color: string) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1]
  if (!hex) throw new RangeError(`Colours on a page are #rrggbb, not ${color}`)
  return [0, 2, 4].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ')
}
/** Bézier handles of a quarter circle. */
const curve = 0.5522847498

/** Whether the built-in fonts have every letter. Where they have not, write the page as one picture. */
export const pdfCanWrite = (marks: readonly Mark[]) =>
  marks.every((mark) => mark.type !== 'text' || winAnsi(mark.text) !== null)

export interface PdfOptions {
  title?: string
  background?: string | null
}
/** A one-page PDF with real lines and letters. Images go in as the JPEG files they are. */
export function pagePdf(
  { width, height }: Page,
  marks: readonly Mark[],
  { title, background = '#ffffff' }: PdfOptions = {},
): Uint8Array {
  if (!pdfCanWrite(marks)) throw new RangeError('A letter on this page is not in the fonts of a PDF')
  const objects: (string | Uint8Array)[][] = []
  const add = (...body: (string | Uint8Array)[]) => objects.push(body)
  const images: string[] = []
  const alphas = new Map<string, number>()
  const content: string[] = []
  const y = (value: number) => height - value
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  add('') // The page, once its resources are known.
  add('') // Its content.
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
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

  const alpha = (value: number) => {
    const key = n(value)
    if (!alphas.has(key)) alphas.set(key, add(`<< /Type /ExtGState /ca ${key} >>`))
    return `/A${alphas.get(key)} gs`
  }
  const shape = (path: string, mark: Extract<Mark, { type: 'rect' | 'path' | 'circle' }>) => {
    const stroke = mark.stroke && (mark.strokeWidth ?? 1) > 0
    if (!mark.fill && !stroke) return
    content.push(
      'q',
      ...(mark.fill
        ? [rgb(mark.fill) + ' rg', ...(mark.opacity !== undefined && mark.opacity < 1 ? [alpha(mark.opacity)] : [])]
        : []),
      ...(stroke
        ? [
            rgb(mark.stroke!) + ' RG',
            n(mark.strokeWidth ?? 1) + ' w',
            ...(mark.dash?.length ? [`[${mark.dash.map(n).join(' ')}] 0 d`] : []),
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
      const wide = mark.align && mark.align !== 'left' ? textWidth(mark.text, mark.size, mark.bold) : 0
      const x = mark.x - (mark.align === 'center' ? wide / 2 : wide)
      const letters = winAnsi(mark.text)!
        .map((c) => c.toString(16).padStart(2, '0'))
        .join('')
      content.push(
        'BT',
        rgb(mark.color ?? '#000000') + ' rg',
        `/${mark.bold ? 'F2' : 'F1'} ${n(mark.size)} Tf`,
        `${n(x)} ${n(y(mark.y))} Td`,
        `<${letters}> Tj`,
        'ET',
      )
    } else {
      const id = add(
        `<< /Type /XObject /Subtype /Image /Width ${mark.pixelWidth} /Height ${mark.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${mark.jpeg.length} >>\nstream\n`,
        mark.jpeg,
        '\nendstream',
      )
      images.push(`/I${id} ${id} 0 R`)
      content.push(
        'q',
        `${n(mark.width)} 0 0 ${n(mark.height)} ${n(mark.x)} ${n(y(mark.y + mark.height))} cm`,
        `/I${id} Do`,
        'Q',
      )
    }
  }
  const stream = content.join('\n')
  objects[3] = [`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`]
  objects[2] = [
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(width)} ${n(height)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >>` +
      (images.length ? ` /XObject << ${images.join(' ')} >>` : '') +
      (alphas.size ? ` /ExtGState << ${[...alphas.values()].map((id) => `/A${id} ${id} 0 R`).join(' ')} >>` : '') +
      ' >> >>',
  ]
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
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${start}\n%%EOF\n`,
  )
  const file = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    file.set(part, at)
    at += part.length
  }
  return file
}
