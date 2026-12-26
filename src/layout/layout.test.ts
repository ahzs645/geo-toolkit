import { describe, expect, it } from 'vitest'
import {
  legendMarks,
  northArrowMarks,
  pagePdf,
  pagesPdf,
  pagePoints,
  pageSvg,
  PAGE_SIZES,
  pdfCanWrite,
  svgMark,
  placeMarks,
  scaleBarMarks,
  textMarks,
  textWidth,
  winAnsi,
  wrapText,
  type Box,
  type Mark,
  type ScaleNumbers,
} from './index'

const read = (bytes: Uint8Array) => String.fromCharCode(...bytes)
const letter = PAGE_SIZES.find((s) => s.name === 'Letter')!

describe('pages', () => {
  it('turns a size on its side, in points', () => {
    expect(pagePoints(letter, true)).toEqual({ width: 792, height: 612 })
    const a4 = pagePoints(PAGE_SIZES.find((s) => s.name === 'A4')!)
    expect([a4.width, a4.height].map(Math.round)).toEqual([595, 842])
  })
})

describe('text', () => {
  it('has the widths of Helvetica', () => {
    expect(textWidth('Hello', 10)).toBeCloseTo((722 + 556 + 222 + 222 + 556) / 100)
    expect(textWidth('é', 10)).toBe(textWidth('e', 10))
  })
  it('wraps at spaces and keeps line ends', () => {
    const lines = wrapText('one two three\nfour', textWidth('one two', 10), 10)
    expect(lines).toEqual(['one two', 'three', 'four'])
    expect(wrapText('unbreakable', 5, 10)).toEqual(['unbreakable'])
  })
  it('knows which letters the fonts of a PDF have', () => {
    expect(winAnsi('é–’')).toEqual([0xe9, 0x96, 0x92])
    expect(winAnsi('Dzawadaʔenux̱w')).toBeNull()
  })
})

describe('text on a page', () => {
  type Text = Extract<Mark, { type: 'text' }>
  const lines = (...args: Parameters<typeof textMarks>) => textMarks(...args) as Text[]
  const box = { width: 100, height: 100 }
  it('writes parts in styles of their own, one after the other', () => {
    const [bold, rest, next] = lines(box, [{ text: 'This map', bold: true }, { text: ' was\nmade' }], { size: 10 })
    expect([bold.text, bold.bold, bold.x]).toEqual(['This map', true, 0])
    expect(rest).toMatchObject({ text: ' was', x: textWidth('This map', 10, true), y: 10 })
    expect(next).toMatchObject({ text: 'made', x: 0, y: 22 })
    // A word in two styles is not broken, and a larger part makes room for itself.
    const [small, middle, large] = lines({ width: 40, height: 50 }, [{ text: 'aa bb' }, { text: 'cc', size: 20 }], {
      size: 10,
    })
    expect([small.text, small.y, middle.text, middle.y, large.text, large.y]).toEqual(['aa', 10, 'bb', 32, 'cc', 32])
  })
  it('keeps one text for a line in one style, whichever side it stands on', () => {
    expect(lines(box, 'a  b', { align: 'right' })).toMatchObject([{ text: 'a  b', x: 100, align: 'right' }])
    const [a, b] = lines(box, [{ text: 'a' }, { text: 'b', bold: true }], { align: 'center' })
    expect(a.x + (b.x + textWidth('b', 12, true))).toBeCloseTo(100)
  })
  it('justifies every line but the last of a paragraph', () => {
    const words = lines(box, 'one two three four five six', { size: 12, align: 'justify' })
    const first = words.filter((w) => w.y === 12)
    expect(first.at(-1)!.x + textWidth(first.at(-1)!.text, 12)).toBeCloseTo(100)
    expect(words.at(-1)).toMatchObject({ text: 'four five six'.slice(-words.at(-1)!.text.length), x: 0 })
  })
})

describe('scale bar', () => {
  it('takes the widest round division that fits, and is as long as its label says', () => {
    for (const [scale, units, metres] of [
      [50_000, 'Kilometers', 1000],
      [24_000, 'Feet', 0.3048],
      [1_000_000, 'Miles', 1609.344],
    ] as const) {
      const { marks, division } = scaleBarMarks(
        { width: 200, height: 40 },
        { scale, units, divisions: 2, style: 'line' },
      )
      const line = marks[0] as Extract<Mark, { type: 'path' }>
      const long = line.points[1][0] - line.points[0][0]
      expect(((long / 72) * 0.0254 * scale) / metres).toBeCloseTo(division * 2, 6)
      expect(long).toBeGreaterThan(70)
      const ends = marks.flatMap((m) =>
        m.type === 'text' ? [m.x + textWidth(m.text, m.size) / (m.align === 'center' ? 2 : 1)] : [],
      )
      expect(Math.max(...ends)).toBeLessThanOrEqual(200)
    }
  })
  it('is as long as the division asked for', () => {
    // Four times half a kilometre at 1:36,000 is 2000 / 36000 metres of paper.
    const { marks, division, width } = scaleBarMarks({ width: 20, height: 30 }, { scale: 36_000, units: 'Kilometers', divisions: 4, subdivisions: 1, division: 0.5, style: 'alternating' }) // prettier-ignore
    const bars = marks.flatMap((m) => (m.type === 'rect' ? [m] : []))
    expect([division, bars.length]).toEqual([0.5, 4])
    expect(bars.reduce((sum, m) => sum + m.width, 0)).toBeCloseTo((2000 / 36_000 / 0.0254) * 72, 6)
    expect(marks.flatMap((m) => (m.type === 'text' ? [m.text] : []))).toEqual(['0', '0.5', '1', '1.5', '2', ' km'])
    expect(width).toBeGreaterThan((2000 / 36_000 / 0.0254) * 72)
    const words = (numbers: ScaleNumbers) =>
      scaleBarMarks({ width: 200, height: 30 }, { scale: 36_000, divisions: 2, subdivisions: 4, division: 1, label: 'Kilometers', numbers }).marks.flatMap((m) => (m.type === 'text' ? [m.text] : [])) // prettier-ignore
    expect(words('none')).toEqual([' Kilometers'])
    expect(words('ends')).toEqual(['0', '2', ' Kilometers'])
    expect(words('midpoint')).toEqual(['0', '1', '2', '0.5', ' Kilometers'])
    expect(words('subdivisions')).toEqual(['0', '1', '2', '0.25', '0.5', '0.75', ' Kilometers'])
  })
  it('is empty where nothing fits', () => {
    expect(scaleBarMarks({ width: 10, height: 10 }, { scale: 1000 }).marks).toEqual([])
  })
})

describe('legend', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({
    name: 'Layer ' + i,
    classes: [1, 2, 3].map((c) => ({
      label: 'Class ' + c,
      symbol: { shape: 'polygon' as const, fill: '#336699', outline: '#000000' },
    })),
  }))
  const right = (marks: Mark[]) =>
    Math.max(...marks.map((m) => (m.type === 'text' ? m.x + textWidth(m.text, m.size, m.bold) : 0)))
  it('goes on in the next column, then gets smaller, and stays in its box', () => {
    const wide = legendMarks({ width: 400, height: 150 }, items, { title: 'Legend' })
    expect(wide.size).toBe(10)
    expect(new Set(wide.marks.flatMap((m) => (m.type === 'text' && m.bold ? [m.x] : []))).size).toBeGreaterThan(1)
    const small = legendMarks({ width: 120, height: 150 }, items, { title: 'Legend' })
    expect(small.size).toBeLessThan(10)
    expect(right(small.marks)).toBeLessThanOrEqual(120.01)
  })
})

describe('files', () => {
  const page = pagePoints(letter)
  const marks: Mark[] = [
    { type: 'rect', x: 72, y: 72, width: 100, height: 50, fill: '#ff0000', opacity: 0.5, stroke: '#000000' },
    { type: 'text', x: 72, y: 60, text: 'A & (b) <c>', size: 12 },
    {
      type: 'image',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      jpeg: new Uint8Array([255, 216, 255, 217]),
      pixelWidth: 1,
      pixelHeight: 1,
    },
    ...northArrowMarks({ width: 50, height: 50 }),
    { type: 'circle', x: 9, y: 9, r: 3, fill: '#00ff00' },
  ]
  it('writes an SVG with its text escaped', () => {
    expect(pageSvg(page, marks)).toContain('A &amp; (b) &lt;c&gt;')
  })
  it('writes a PDF whose table of objects is right', () => {
    const file = read(pagePdf(page, marks, { title: 'Carte été' }))
    const start = Number(/startxref\n(\d+)/.exec(file)![1])
    expect(file.slice(start, start + 4)).toBe('xref')
    const offsets = [...file.slice(start).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]))
    offsets.forEach((offset, i) => expect(file.slice(offset, offset + 9)).toContain(`${i + 1} 0 obj`))
    const [, length, stream] = /\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(
      file.slice(file.indexOf('<< /Length')),
    )!
    expect(stream).toHaveLength(Number(length))
    // The rectangle's lower left corner, from the bottom of the page.
    expect(stream).toContain('72 670 100 50 re')
    expect(file).toContain('/ca 0.5')
  })
  it('writes several pages, with a picture they share only once', () => {
    const small = { width: 100, height: 50 }
    const file = read(
      pagesPdf([
        { page, marks },
        { page: small, marks },
        { page, marks: marks.slice(0, 2) },
      ]),
    )
    expect(file).toContain('/Count 3')
    expect(file.match(/\/Type \/Page /g)).toHaveLength(3)
    expect(file).toContain('/MediaBox [0 0 100 50]')
    expect(file.match(/\/Subtype \/Image/g)).toHaveLength(1)
    const kids = /\/Kids \[([^\]]*)\]/.exec(file)![1].match(/\d+(?= 0 R)/g)!
    for (const id of kids) expect(file).toContain(`\n${id} 0 obj\n<< /Type /Page /Parent 2 0 R`)
    expect(() => pagesPdf([])).toThrow(RangeError)
  })
  it('cuts a picture to a shape and turns a text, in both files', () => {
    const clip = [[0, 0], [10, 0], [0, 10]] as const // prettier-ignore
    const picture = marks.find((m) => m.type === 'image')!
    const cut: Mark[] = [
      { ...picture, clip },
      { type: 'text', x: 20, y: 30, text: 'Up', size: 10, turn: -90 },
    ]
    const svg = pageSvg(page, placeMarks(cut, 5, 5))
    expect(svg).toContain('<path d="M5 5L15 5L5 15Z"/></clipPath>')
    expect(svg).toContain('rotate(-90 25 35)')
    const file = read(pagePdf(page, cut))
    expect(file).toContain('0 792 m 10 792 l 0 782 l h W n')
    // Reading upwards: along y, from the same place.
    expect(file).toContain('0 1 -1 0 20 762 Tm')
  })
  it('cuts holes out of a path, in both files', () => {
    const ring = (from: number, to: number) =>
      [
        [from, from],
        [to, from],
        [to, to],
        [from, to],
      ] as const
    const path: Mark = { type: 'path', points: ring(0, 10), holes: [ring(4, 6)], closed: true, fill: '#ff0000' }
    expect(svgMark(path)).toBe('<path d="M0 0L10 0L10 10L0 10ZM4 4L6 4L6 6L4 6Z" fill-rule="evenodd" fill="#ff0000"/>')
    expect(read(pagePdf(page, placeMarks([path], 10, 0)))).toContain('h f*'.replace(' ', '\n'))
  })
  it('lets the host draw a legend symbol', () => {
    const draw = ({ height }: Box): Mark[] => [{ type: 'circle', x: 1, y: height, r: 1 }]
    const { marks } = legendMarks({ width: 200, height: 100 }, [
      { classes: [{ label: 'Camp', symbol: { shape: 'point', draw } }] },
    ])
    expect(marks[0]).toMatchObject({ type: 'circle', x: 1, r: 1 })
  })
  it('blends a ramp of two colours from high at the top to low', () => {
    const { marks } = legendMarks({ width: 200, height: 100 }, [
      { classes: [{ label: '0\n21', ramp: ['#000000', '#ffffff'] }] },
    ])
    const fills = marks.flatMap((mark) => (mark.type === 'rect' ? [mark.fill] : []))
    expect(fills).toHaveLength(48)
    expect([fills[0], fills[47]]).toEqual(['#ffffff', '#000000'])
    expect(fills[24]).toBe('#7d7d7d')
    expect(() => pagePdf(page, marks)).not.toThrow()
  })
  it('says when a page needs letters it cannot write', () => {
    const text = textMarks({ width: 100, height: 20 }, 'ʔ')
    expect(pdfCanWrite(text)).toBe(false)
    expect(() => pagePdf(page, text)).toThrow(/fonts of a PDF/)
  })
  it('moves and scales marks', () => {
    expect(
      placeMarks([{ type: 'rect', x: 1, y: 1, width: 2, height: 2, stroke: '#000000', strokeWidth: 1 }], 10, 20, 2),
    ).toEqual([{ type: 'rect', x: 12, y: 22, width: 4, height: 4, stroke: '#000000', strokeWidth: 2 }])
  })
})
