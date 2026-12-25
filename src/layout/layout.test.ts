import { describe, expect, it } from 'vitest'
import {
  legendMarks,
  northArrowMarks,
  pagePdf,
  pagePoints,
  pageSvg,
  PAGE_SIZES,
  pdfCanWrite,
  placeMarks,
  scaleBarMarks,
  textMarks,
  textWidth,
  winAnsi,
  wrapText,
  type Mark,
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
    const [, length, stream] = /\/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(file.slice(offsets[3]))!
    expect(stream).toHaveLength(Number(length))
    // The rectangle's lower left corner, from the bottom of the page.
    expect(stream).toContain('72 670 100 50 re')
    expect(file).toContain('/ca 0.5')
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
