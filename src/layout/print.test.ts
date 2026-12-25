import { describe, expect, it } from 'vitest'
import { PAGE_SIZES, pagePoints } from './page.js'
import { printHtml, printSheets } from './print.js'

const named = (name: string, landscape = false) => pagePoints(PAGE_SIZES.find((s) => s.name === name)!, landscape)

describe('printing a page', () => {
  it('takes one sheet of its own size, unscaled', () => {
    for (const size of PAGE_SIZES)
      for (const landscape of [true, false])
        for (const tiling of ['actual', 'fit', 'tile'] as const) {
          const page = pagePoints(size, landscape)
          expect(printSheets(page, page, tiling)).toEqual({ scale: 1, columns: 1, rows: 1, sheets: [{ x: 0, y: 0 }] })
        }
  })

  it('goes on other paper at its own size, made to fit, or over several sheets', () => {
    const [plan, letter, tabloid] = [named('ANSI D', true), named('Letter', true), named('Tabloid')]
    expect(printSheets(letter, tabloid)).toMatchObject({ scale: 1, sheets: [{ x: 0, y: (1224 - 612) / 2 }] })
    expect(printSheets(plan, letter).sheets).toEqual([{ x: 0, y: 0 }])
    const { scale, sheets } = printSheets(plan, letter, 'fit')
    expect(scale).toBeCloseTo(11 / 34, 10)
    expect(sheets[0].x).toBeCloseTo(0, 10)
    expect(sheets[0].y).toBeCloseTo((612 - 1584 * scale) / 2, 10)
    const tiles = printSheets(plan, letter, 'tile')
    expect([tiles.columns, tiles.rows, tiles.sheets.length]).toEqual([4, 3, 12])
    expect(tiles.sheets[5]).toEqual({ x: -792, y: -612 })
    // One direction too large leaves the other in the middle.
    expect(printSheets({ width: 1500, height: 400 }, letter, 'tile').sheets).toEqual([
      { x: 0, y: 106 },
      { x: -792, y: 106 },
    ])
  })

  it('writes a document whose paper has the size, with the marks once', () => {
    const html = printHtml(named('Letter', true), [{ type: 'text', x: 9, y: 20, size: 12, text: 'a < b' }], {
      title: 'Fire & water',
      paper: named('A5'),
      tiling: 'tile',
    })
    expect(html).toContain('@page{size:419.528pt 595.276pt;margin:0}')
    expect(html).toContain('<title>Fire &amp; water</title>')
    expect(html.match(/a &lt; b/g)).toHaveLength(1)
    expect(html.match(/<use /g)).toHaveLength(3)
  })
})
