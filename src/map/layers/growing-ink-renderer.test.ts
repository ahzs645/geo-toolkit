import { describe, expect, it } from 'vitest'
import { createGrowingInkLayer, growingCover, growingLevel, parseInkColor } from './growing-ink-renderer.js'

describe('growing ink layer', () => {
  it('draws the level a zoom is growing into, and holds at the ends of its range', () => {
    expect(growingLevel(7.25, 2, 20)).toEqual({ level: 8, growth: 0.25 })
    // A whole zoom is the end of its own level, not the start of the next: the same picture.
    expect(growingLevel(7, 2, 20)).toEqual({ level: 7, growth: 1 })
    expect(growingLevel(0.5, 2, 20)).toEqual({ level: 2, growth: 0 })
    expect(growingLevel(21.5, 2, 20)).toEqual({ level: 20, growth: 1 })
  })

  it('covers the view, nearest its middle first, within its limit', () => {
    const cover = growingCover([0.4, 0.4, 0.6, 0.6], 4, 0)
    expect(cover).toHaveLength(16)
    expect(new Set(cover.map(({ x, y }) => `${x}/${y}`)).size).toBe(16)
    expect(cover.every(({ z, x, y }) => z === 4 && x >= 6 && x <= 9 && y >= 6 && y <= 9)).toBe(true)
    const near = growingCover([0, 0, 1, 1], 8, 0, 12)
    expect(near).toHaveLength(12)
    expect(near.every(({ x, y }) => Math.abs(x - 127.5) < 3 && Math.abs(y - 127.5) < 3)).toBe(true)
  })

  it('reads a hex colour', () => {
    expect(parseInkColor('#ff0080')).toEqual([1, 0, 128 / 255])
  })

  it('takes the view over whole when the zoom crosses into tiles made ahead, and fades in only on empty ground', async () => {
    let inks: number[] = []
    const gl = new Proxy({} as Record<string, unknown>, {
      get: (_target, name) => {
        if (name === 'getUniformLocation') return (_program: unknown, uniform: string) => uniform
        if (name === 'getShaderParameter' || name === 'getProgramParameter') return () => true
        if (name === 'getAttribLocation') return () => 0
        if (name === 'uniform4f')
          return (uniform: string, _r: number, _g: number, _b: number, a: number) => {
            if (uniform === 'u_color') inks.push(a)
          }
        return /^[A-Z_0-9]+$/.test(String(name)) ? 1 : () => ({})
      },
    })
    let zoom = 5.9
    const map = {
      getZoom: () => zoom,
      getBounds: () => ({ getWest: () => -124, getEast: () => -118, getNorth: () => 52, getSouth: () => 49 }),
      getCanvas: () => ({ width: 800, height: 600, clientWidth: 800, clientHeight: 600 }),
      triggerRepaint: () => undefined,
    }
    const layer = createGrowingInkLayer({
      id: 'ink',
      marks: 'strokes',
      color: '#204020',
      opacity: 1,
      sheet: null,
      minLevel: 2,
      maxLevel: 20,
      concurrency: 40,
      load: () => Promise.resolve({ data: new ArrayBuffer(256), count: 1 }),
    })
    const frame = () => {
      inks = []
      layer.render!(gl as never, { defaultProjectionData: { mainMatrix: new Float32Array(16) } } as never)
      return inks
    }
    layer.onAdd!(map as never, gl as never)
    expect(frame()).toEqual([])
    // The first tiles come in on empty ground, and more are made ahead of the zoom meanwhile.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(Math.min(...frame())).toBeLessThan(1)
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
      frame()
    }
    expect(new Set(frame())).toEqual(new Set([1]))
    for (const next of [6.1, 5.9, 4.9]) {
      zoom = next
      const first = frame()
      expect(first.length).toBeGreaterThan(0)
      expect(new Set(first)).toEqual(new Set([1]))
    }
  })
})
