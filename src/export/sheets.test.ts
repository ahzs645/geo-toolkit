import { describe, expect, it } from 'vitest'
import { fitSheetDrawing, paperSizeMm, printSheetHtml } from './index.js'

describe('physical drawing sheets', () => {
  const a3 = paperSizeMm('A3', 'landscape')
  const drawing = { widthM: 36, heightM: 12 }

  it('includes standard ISO and North American paper in either orientation', () => {
    expect(a3).toEqual({ widthMm: 420, heightMm: 297 })
    expect(paperSizeMm('A4', 'portrait')).toEqual({ widthMm: 210, heightMm: 297 })
    expect(paperSizeMm('Letter', 'landscape')).toEqual({ widthMm: 279.4, heightMm: 215.9 })
    expect(() => paperSizeMm('constructor' as 'A3', 'landscape')).toThrow()
  })

  it('applies one scale on both axes and centres the drawing in the supplied frame', () => {
    expect(fitSheetDrawing(drawing, a3, 100)).toEqual({
      fits: true,
      widthMm: 360,
      heightMm: 120,
      topMm: 88.5,
      leftMm: 30,
      mmPerMetre: 10,
      scaleBar: { widthMm: 50, metres: 5, label: '5 m' },
    })
    const fit = fitSheetDrawing(drawing, a3, 200, 48)
    expect(fit.widthMm).toBe(180)
    expect(fit.heightMm).toBe(60)
    expect(fit.scaleBar).toEqual({ widthMm: 25, metres: 5, label: '5 m' })
  })

  it('never shrinks an oversized drawing or cuts off a valid exact fit', () => {
    expect(fitSheetDrawing(drawing, a3, 50)).toMatchObject({ fits: false, widthMm: 720, heightMm: 240 })
    expect(fitSheetDrawing(drawing, { widthMm: 360, heightMm: 119 }, 100).fits).toBe(false)
    expect(fitSheetDrawing(drawing, { widthMm: 360, heightMm: 120 }, 100).fits).toBe(true)
  })

  it('isolates SVG pages and escapes document titles', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>A &amp; B</text></svg>'
    const html = printSheetHtml('A & B</title><div>', a3, [svg, svg])
    expect(html).toContain('<title>A &amp; B&lt;/title&gt;&lt;div&gt;</title>')
    expect(html).toContain('@page{size:420mm 297mm;margin:0}')
    expect(html).toContain("default-src 'none'")
    expect(html).toContain('img+img{break-before:page}')
    expect(html).not.toContain('<svg')
    const pages = [...html.matchAll(/src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/g)]
    expect(pages.map((match) => decodeURIComponent(match[1]))).toEqual([svg, svg])
  })

  it('rejects invalid dimensions, ratios and empty documents', () => {
    for (const n of [0, -1, Infinity, NaN, Number.MIN_VALUE]) {
      expect(() => fitSheetDrawing(drawing, a3, n)).toThrow()
    }
    expect(() => fitSheetDrawing(drawing, a3, 100, 0)).toThrow()
    expect(() => fitSheetDrawing({ widthM: 0, heightM: 3 }, a3, 100)).toThrow()
    expect(() => printSheetHtml('test', { ...a3, heightMm: NaN }, ['<svg/>'])).toThrow()
    expect(() => printSheetHtml('test', a3, [])).toThrow()
    expect(() => printSheetHtml('test', a3, [''])).toThrow()
  })
})
