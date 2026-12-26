import { afterEach, describe, expect, it } from 'vitest'
import {
  casedText, fittedText, fontFamily, legendMarks, lineMarks, measureTextWith, pageSvg, pagesPdf, pdfCanWrite, scaleBarMarks,
  tableMarks, textExtent, textMarks, textWidth, type LegendItem, type Mark,
} from './index.js' // prettier-ignore

const texts = (marks: readonly Mark[]) => marks.flatMap((m) => (m.type === 'text' ? [m] : []))
const box = { width: 200, height: 100 }

describe('text styles', () => {
  afterEach(() => measureTextWith(undefined))

  it('knows the widths of the three built-in fonts and those that are as wide', () => {
    expect(textWidth('Aa', 10, { font: 'Times New Roman' })).toBeCloseTo(11.66)
    expect(textWidth('Aa', 10, { font: 'Liberation Serif', bold: true })).toBeCloseTo(12.22)
    expect(textWidth('iiii', 10, { font: 'Courier New' })).toBeCloseTo(24)
    expect(textWidth('Aa', 10, { font: 'Arial' })).toBe(textWidth('Aa', 10))
  })
  it('asks the host for the others', () => {
    measureTextWith((text, size, { font }) => (font === 'Georgia' ? text.length * size : undefined))
    expect(textWidth('abc', 10, { font: 'Georgia' })).toBe(30)
    expect(textWidth('abc', 10, { font: 'Unknown' })).toBe(textWidth('abc', 10))
    expect(fontFamily('Georgia')).toBe('"Georgia", sans-serif')
    expect(fontFamily('Bad"name')).not.toContain('Bad"')
  })
  it('writes in upper and lower case and in small capitals', () => {
    expect(casedText('Parks', 'upper')).toEqual([{ text: 'PARKS', share: 1 }])
    const [first, rest] = texts(lineMarks('Parks', { x: 100, y: 10, align: 'center' }, { size: 10, textCase: 'small' }))
    expect([first.text, rest.text, rest.size]).toEqual(['P', 'ARKS', 8])
    expect(rest.x - first.x).toBeCloseTo(textWidth('P', 10))
    expect(texts(textMarks(box, 'Two Words', { textCase: 'upper' }))[0].text).toBe('TWO WORDS')
  })
  it('puts text at the middle and the bottom of its box', () => {
    const at = (vertical: 'top' | 'center' | 'bottom') => texts(textMarks(box, 'Title', { size: 10, vertical }))[0].y
    expect([at('top'), at('center'), at('bottom')]).toEqual([10, 54, 98])
  })
  it('makes text smaller until it fits', () => {
    const long = 'A long text that does not fit its small box at all at this size'
    const { size, runs, fits } = fittedText({ width: 80, height: 30 }, long, { size: 20 })
    expect(fits).toBe(true)
    expect(size).toBeLessThan(12)
    expect(textExtent(runs, { size }, 80).height).toBeLessThanOrEqual(30.01)
    expect(fittedText(box, 'Short', { size: 20 }).size).toBe(20)
  })
  it('draws the style in SVG and PDF', async () => {
    const mark: Mark = { type: 'text', x: 10, y: 20, text: 'Title', size: 12, font: 'Times New Roman', italic: true, underline: true, strike: true } // prettier-ignore
    const svg = pageSvg(box, [mark])
    expect(svg).toContain('font-style="italic"')
    expect(svg).toContain('text-decoration="underline line-through"')
    expect(svg).toContain('Times New Roman')
    const pdf = new TextDecoder('latin1').decode(await pagesPdf([{ page: box, marks: [mark] }]))
    expect(pdf).toContain('/BaseFont /Times-Italic')
    expect(pdfCanWrite([mark])).toBe(true)
    expect(pdfCanWrite([{ ...mark, font: 'Georgia' }])).toBe(false)
  })
  it('styles the text of a table and a scale bar', () => {
    const table = tableMarks(box, [{ heading: 'Name' }], [['Oak']], { text: { italic: true }, headingText: { bold: false, underline: true } }) // prettier-ignore
    expect(texts(table.marks)).toMatchObject([{ text: 'Name', underline: true, bold: false }, { text: 'Oak', italic: true }]) // prettier-ignore
    const bar = texts(scaleBarMarks(box, { scale: 50_000, text: { font: 'Courier New', color: '#ff0000' } }).marks)
    expect(bar.every((m) => m.font === 'Courier New' && m.color === '#ff0000')).toBe(true)
  })
})

describe('legends', () => {
  const classes = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Class ${i + 1}`, symbol: { shape: 'polygon' as const, fill: '#336699' } })) // prettier-ignore
  const items: LegendItem[] = [{ name: 'Parks', classes: classes(6) }, { name: 'Roads', heading: 'Type', classes: classes(6) }] // prettier-ignore
  const columnsOf = (marks: readonly Mark[]) => new Set(marks.flatMap((m) => (m.type === 'rect' ? [Math.round(m.x)] : []))).size // prettier-ignore

  it('makes more columns, then smaller letters', () => {
    const laid = legendMarks({ width: 90, height: 60 }, items)
    expect(laid.fits).toBe(true)
    expect(laid.size).toBeLessThan(10)
    expect(columnsOf(laid.marks)).toBeGreaterThan(1)
  })
  it('makes only the letters smaller, down to the least', () => {
    const laid = legendMarks({ width: 200, height: 90 }, items, { fitting: 'size' })
    expect([laid.fits, columnsOf(laid.marks)]).toEqual([true, 1])
    const least = legendMarks({ width: 200, height: 40 }, items, { fitting: 'size', least: 6 })
    expect([least.fits, least.size]).toEqual([false, 6])
  })
  it('makes only columns and leaves out what has no room', () => {
    const laid = legendMarks({ width: 90, height: 60 }, items, { fitting: 'columns' })
    expect([laid.fits, laid.size]).toEqual([false, 10])
    expect(Math.max(...texts(laid.marks).map((m) => m.x))).toBeLessThan(90)
  })
  it('makes the box as large as it takes', () => {
    const one = legendMarks({ width: 10, height: 10 }, items, { fitting: 'frame' })
    const two = legendMarks({ width: 10, height: 10 }, items, { fitting: 'frame', columns: 2 })
    expect([one.fits, columnsOf(one.marks), columnsOf(two.marks)]).toEqual([true, 1, 2])
    expect(two.box.height).toBeLessThan(one.box.height * 0.65)
    expect(two.box.width).toBeGreaterThan(one.box.width * 1.5)
  })
  it('starts columns by hand', () => {
    const laid = legendMarks({ width: 400, height: 400 }, [items[0], { ...items[1], newColumn: true }], { fitting: 'manual' }) // prettier-ignore
    expect(columnsOf(laid.marks)).toBe(2)
  })
  it('styles each kind of text, breaks long labels and puts labels first', () => {
    const item: LegendItem = { name: 'Parks', heading: 'Kind', classes: [{ label: 'A rather long label of a class', symbol: { shape: 'line', outline: '#000000' } }], texts: { heading: { italic: true } }, patch: { width: 40, height: 5 } } // prettier-ignore
    const options = { texts: { name: { size: 14, bold: false }, label: { color: '#ff0000' } }, wrap: 60 }
    const all = texts(legendMarks({ width: 300, height: 300 }, [item], options).marks)
    expect(all[0]).toMatchObject({ text: 'Parks', size: 14, bold: false })
    expect(all[1]).toMatchObject({ text: 'Kind', italic: true })
    expect(all.slice(2).length).toBeGreaterThan(1)
    expect(all.slice(2).every((m) => m.color === '#ff0000' && m.x === 46)).toBe(true)
    const first = texts(legendMarks({ width: 300, height: 300 }, [{ ...item, labelFirst: true }]).marks)
    expect(first.at(-1)!.x).toBe(0)
  })
})
