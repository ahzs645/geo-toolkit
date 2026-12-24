import { describe, expect, it } from 'vitest'
import { growingCover, growingLevel, parseInkColor } from './growing-ink-renderer.js'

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
})
