import { describe, expect, it } from 'vitest'
import { pagePdf } from './pdf.js'
import { svgMark } from './marks.js'
import { effectSums, hatchMarks, markerMarks, symbolLayerMarks, symbolTile, type SymbolLayer } from './symbol-layers.js'

const box = { width: 24, height: 12 }
const paths = (marks: ReturnType<typeof symbolLayerMarks>) => marks.filter((mark) => mark.type === 'path')

describe('symbols of several layers', () => {
  it('draws the last layer first and leaves out those that are off', () => {
    const layers: SymbolLayer[] = [
      { kind: 'stroke', color: '#ffffff', width: 2, cap: 'round' },
      { kind: 'stroke', color: '#00ff00', width: 9, off: true },
      { kind: 'stroke', color: '#000000', width: 3, dash: [4, 2], opacity: 0.5 },
    ]
    const marks = paths(symbolLayerMarks(box, 'line', layers))
    expect(marks.map((m) => m.stroke)).toEqual(['#000000', '#ffffff'])
    expect(marks[0]).toMatchObject({ dash: [4, 2], strokeOpacity: 0.5, points: [[0, 6], [24, 6]] }) // prettier-ignore
    expect(svgMark(marks[1])).toContain('stroke-linecap="round"')
    expect(svgMark(marks[0])).toContain('stroke-opacity="0.5"')
    const pdf = new TextDecoder('latin1').decode(pagePdf(box, marks))
    expect(pdf).toContain('/CA 0.5')
    expect(pdf).toContain('1 J')
  })
  it('leaves a band of a fill for a donut, and moves a line for an offset', () => {
    const [fill] = paths(symbolLayerMarks({ width: 60, height: 60 }, 'polygon', [{ kind: 'fill', color: '#828282', effects: [{ type: 'donut', width: 6 }] }])) // prettier-ignore
    expect(fill.holes).toEqual([[[6, 6], [54, 6], [54, 54], [6, 54]]]) // prettier-ignore
    const [line] = paths(symbolLayerMarks(box, 'line', [{ kind: 'stroke', color: '#828282', width: 1, effects: [{ type: 'offset', offset: 2 }] }])) // prettier-ignore
    expect(line.points).toEqual([[0, 4], [24, 4]]) // prettier-ignore
    expect(effectSums([{ type: 'buffer', size: 3 }, { type: 'offset', offset: -1 }, { type: 'move', x: 1, y: 2 }])).toEqual({ grow: 2, x: 1, y: 2 }) // prettier-ignore
  })
  it('keeps hatch lines at their distance, cut at the box', () => {
    const layer = { kind: 'hatch' as const, color: '#000000', width: 1, angle: 0, separation: 4 }
    const lines = paths(hatchMarks({ ...layer, offset: 2 }, box))
    expect(lines.map((m) => m.points[0][1])).toEqual([2, 6, 10])
    for (const mark of paths(hatchMarks({ ...layer, angle: 45 }, box)))
      for (const [x, y] of mark.points) {
        expect(Math.min(x, y, 24 - x, 12 - y)).toBeCloseTo(0)
      }
  })
  it('makes a tile that meets itself: the same lines go on in the next one', () => {
    for (const angle of [0, 30, 45, 90, 117]) {
      const layer = { kind: 'hatch' as const, color: '#000000', width: 1, angle, separation: 5 }
      const tile = symbolTile(layer)!
      // How far each line is from the origin, across the hatching: whole separations apart, for a step of a tile too.
      const across = [Math.sin((angle * Math.PI) / 180), Math.cos((angle * Math.PI) / 180)]
      const places = paths(tile.marks).map(({ points: [[x, y]] }) => x * across[0] + y * across[1])
      for (const place of places) {
        const apart = (place - places[0]) / 5
        expect(Math.abs(apart - Math.round(apart))).toBeLessThan(1e-9)
      }
      const straight = angle % 90 === 0
      for (const step of [tile.width * across[0], tile.height * across[1]])
        if (!straight || Math.abs(step) > 1e-9) expect(Math.abs(step / 5 - Math.round(step / 5))).toBeLessThan(1e-9)
    }
  })
  it('turns a marker clockwise and moves it upwards', () => {
    const layer = { kind: 'marker' as const, shape: 'arrow', size: 10, fill: '#000000', outline: null, width: 0, rotation: 90, dy: 3 } // prettier-ignore
    const [down] = paths(markerMarks(layer))
    expect(down.points[0].map((n) => Math.round(n))).toEqual([0, 2])
    // Along a line that goes down, what was above lies to the right.
    const [left] = paths(markerMarks(layer, undefined, 90))
    expect(left.points[0].map((n) => Math.round(n))).toEqual([-2, 0])
  })
  it('fills an area with markers in rows, or strewn, the same each time', () => {
    const marker = { kind: 'marker' as const, shape: 'circle', size: 2, fill: '#000000', outline: null, width: 0 }
    const rows: SymbolLayer = { ...marker, placement: { at: 'fill', stepX: 6, stepY: 6 } }
    expect(paths(symbolLayerMarks(box, 'polygon', [rows]))).toHaveLength(8)
    const strewn = { ...marker, placement: { at: 'fill' as const, stepX: 6, stepY: 6, random: true } }
    expect(symbolTile(strewn)).toEqual(symbolTile(strewn))
    expect(symbolTile(strewn)).toMatchObject({ width: 24, height: 24 })
  })
})
