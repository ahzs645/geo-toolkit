import { describe, expect, it } from 'vitest'
import { placeTexts } from './place-texts.js'
import { boxAround, boxRing } from './text-box.js'

const size = { width: 40, height: 10 }
describe('placeTexts', () => {
  it('takes the next side of a point when the best one is taken', () => {
    const anchors = ['bottom-left', 'top-left'] as const
    const [a, b, c] = placeTexts([
      { ...size, at: [0, 0], anchors, clear: 2 },
      { ...size, at: [5, 0], anchors, clear: 2 },
      { ...size, at: [10, 0], anchors, clear: 2 },
    ])
    expect(a!.placed && b!.placed).toBe(true)
    expect(a!.box.center[1]).toBeGreaterThan(0)
    expect(b!.box.center[1]).toBeLessThan(0)
    expect(a!.align).toBe('left')
    // No side is left for the third, which keeps its first choice.
    expect(c).toMatchObject({ placed: false })
    expect(c!.box.center[1]).toBeGreaterThan(0)
  })
  it('runs along a straight line from left to right', () => {
    const [text] = placeTexts([{ ...size, line: [[100, 100], [0, 0]], over: 5 }]) // prettier-ignore
    expect(text!.placed).toBe(true)
    expect(text!.path).toBeUndefined()
    expect(text!.box.angle).toBeCloseTo(45)
    expect(text!.box.center[1] - text!.box.center[0]).toBeCloseTo(5 * Math.SQRT2)
  })
  it('bends with a line, and is turned down by a sharp corner or a short line', () => {
    const arc = Array.from({ length: 19 }, (_, i) => {
      const at = Math.PI - (i * Math.PI) / 18
      return [50 * Math.cos(at), 50 * Math.sin(at)]
    })
    const [bent, sharp, short] = placeTexts([
      { ...size, line: arc },
      { ...size, line: [[200, 0], [225, 0], [225, -25]] },
      { ...size, line: [[300, 0], [320, 0]] },
    ]) // prettier-ignore
    expect(bent!.placed).toBe(true)
    expect(bent!.path!.length).toBeGreaterThan(3)
    expect(bent!.path![0][0]).toBeLessThan(bent!.path!.at(-1)![0])
    expect(sharp!.placed).toBe(false)
    expect(short!.placed).toBe(false)
  })
  it('stays quick with many labels', () => {
    const texts = Array.from({ length: 20000 }, (_, i) => ({ ...size, at: [(i % 200) * 30, Math.floor(i / 200) * 30], anchors: ['center'] as const })) // prettier-ignore
    const start = performance.now()
    const placed = placeTexts(texts).filter((t) => t!.placed).length
    expect(placed).toBeGreaterThan(9000)
    expect(performance.now() - start).toBeLessThan(3000)
  })
})
describe('boxAround', () => {
  it('gives a turned box back from its corners', () => {
    const box = { center: [3, 4], width: 10, height: 2, angle: 30 }
    const found = boxAround(boxRing(box), 30)
    expect(found.center[0]).toBeCloseTo(3)
    expect(found.center[1]).toBeCloseTo(4)
    expect(found.width).toBeCloseTo(10)
    expect(found.height).toBeCloseTo(2)
  })
})
