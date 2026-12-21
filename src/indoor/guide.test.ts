import { describe, expect, it } from 'vitest'
import { renderIndoorGuide, type IndoorGuide } from './index.js'

const sheet: IndoorGuide = {
  width: 700,
  height: 400,
  title: ['Buildings & halls'],
  heading: [10, 50],
  eyebrow: 'City',
  credit: 'Spring',
  numberSize: 20,
  paths: [{ id: 'wing', role: 'block', d: 'M0 0L30 0L30 20Z' }],
  entries: [
    { id: 'wing', kind: 'building', code: 'W', lines: ['West wing'], point: [12, 14], row: [15, 90] },
    { id: 'entry', kind: 'place', code: '1', lines: ['Arts & science', 'Welcome'], point: [20, 20], row: [80, 90] },
  ],
  captions: [],
  symbols: [{ kind: 'entry', point: [100, 50], size: 12 }],
  legend: [{ kind: 'entry', point: [10, 350], text: 'Entry' }],
}
describe('schematic venue guide', () => {
  it('keeps print sheets independent of a browser, tile server or room database', () => {
    const svg = renderIndoorGuide(sheet)
    expect(svg).toContain('width="700pt" height="400pt"')
    expect(svg).toContain('Buildings &amp; halls')
    expect(svg).toContain('Arts &amp; science')
    expect(svg).toContain('>Entry</text>')
    expect(svg).not.toContain('tabindex')
  })
  it('selects a building across all its geometry and crops without moving its symbols', () => {
    const svg = renderIndoorGuide(sheet, { interactive: true, selected: 'wing', frame: [1, 2, 200, 100] })
    expect(svg).toContain('viewBox="1 2 200 100"')
    expect(svg).toContain('aria-pressed="true"')
    expect(svg.match(/data-guide-id="wing"/g)).toHaveLength(2)
    expect(svg).toContain('cx="20" cy="20"')
    expect(svg).not.toContain('>Welcome</text>')
  })
  it('turns geometry and keeps labels upright on narrow screens', () => {
    const svg = renderIndoorGuide(sheet, { portrait: true, frame: [0, 0, 100, 50] })
    expect(svg).toContain('viewBox="0 600 50 100"')
    expect(svg).toContain('cx="20" cy="680"')
    expect(svg).toContain('rotate(-90)')
  })
  it('escapes source labels and rejects duplicate identities, invalid geometry and markup in paths', () => {
    expect(renderIndoorGuide({ ...sheet, title: ['</text><script>'] })).not.toContain('<script>')
    expect(() => renderIndoorGuide({ ...sheet, entries: [...sheet.entries, sheet.entries[0]] })).toThrow()
    expect(() => renderIndoorGuide({ ...sheet, paths: [{ role: 'road', d: 'M0 1" onload="test' }] })).toThrow()
    expect(() => renderIndoorGuide({ ...sheet, paths: [{ role: 'block', d: 'M0 1', id: 'missing' }] })).toThrow()
    expect(() => renderIndoorGuide(sheet, { frame: [0, 0, 1, NaN] })).toThrow()
  })
})
