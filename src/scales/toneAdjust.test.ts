import { describe, expect, it } from 'vitest'
import { toneAdjuster } from './toneAdjust'

describe('toneAdjuster', () => {
  it('has nothing to do without a change', () => expect(toneAdjuster({ brightness: 0 })).toBeNull())
  it('moves brightness, turns contrast round the middle and takes colour away', () => {
    expect(toneAdjuster({ brightness: 100 })!(0x102030)).toBe(0xffffff)
    expect(toneAdjuster({ brightness: 20 })!(0x000000)).toBe(0x333333)
    expect(toneAdjuster({ contrast: -100 })!(0x00ff40)).toBe(0x808080)
    expect(toneAdjuster({ contrast: 50 })!(0x20e080)).toBe(0x00ff81)
    expect(toneAdjuster({ saturation: -100 })!(0xff0000)).toBe(0x4c4c4c)
    expect(toneAdjuster({ saturation: 100 })!(0x808080)).toBe(0x808080)
  })
})
