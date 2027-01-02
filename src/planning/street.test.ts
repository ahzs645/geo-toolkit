import { describe, expect, it } from 'vitest'
import { findStreetSlot, fitStreetBands, layoutStreetBands, moveStreetDivider, streetClearance } from './street.js'

describe('a street cross-section', () => {
  it('measures from the left and preserves the overrun without rescaling', () => {
    expect(layoutStreetBands([{ width: 4 }, { width: 6 }], 8)).toEqual({
      width: 10,
      remaining: -2,
      positions: [
        { start: 0, center: 2, end: 4, offset: -3 },
        { start: 4, center: 7, end: 10, offset: 2 },
      ],
    })
    expect(layoutStreetBands([{ width: 0.1 }, { width: 0.2 }], 0.3).remaining).toBe(0)
  })

  it('keeps locked widths and redistributes leftover width beyond a limit', () => {
    const lanes = [
      { width: 4, locked: true },
      { width: 4, maxWidth: 5 },
      { width: 2, minWidth: 2 },
    ]
    expect(fitStreetBands(lanes, 15).widths).toEqual([4, 5, 6])
    expect(fitStreetBands(lanes, 8).widths).toEqual([4, 2, 2])
    expect(lanes.map((band) => band.width)).toEqual([4, 4, 2])
  })

  it('reports impossibility and handles empty sections or zero-width bands', () => {
    const bands = [
      { width: 2, minWidth: 2, maxWidth: 4 },
      { width: 1, locked: true },
    ]
    expect(fitStreetBands(bands, 2)).toEqual({ widths: [2, 1], remaining: -1, fits: false })
    expect(fitStreetBands(bands, 6)).toEqual({ widths: [4, 1], remaining: 1, fits: false })
    expect(fitStreetBands([], 5)).toEqual({ widths: [], remaining: 5, fits: false })
    expect(fitStreetBands([{ width: 0 }, { width: 0 }], 5).widths).toEqual([2.5, 2.5])
    expect(fitStreetBands([{ width: 0 }, { width: 2, maxWidth: 3 }], 6).widths).toEqual([3, 3])
  })

  it('apportions whole units without losing width at rounding boundaries', () => {
    const bands = Array.from({ length: 3 }, () => ({ width: 2, minWidth: 1, maxWidth: 4 }))
    expect(fitStreetBands(bands, 5, 0.5)).toEqual({ widths: [2, 1.5, 1.5], remaining: 0, fits: true })
    const fitted = fitStreetBands([...bands, { width: 0.3, locked: true }], 10, 0.01)
    expect(fitted.widths.map((w) => w.toFixed(2))).toEqual(['3.24', '3.23', '3.23', '0.30'])
    expect(fitted.fits).toBe(true)
  })

  it('preserves the budget for zero and very narrow unquantized targets', () => {
    const bands = [2, 5, 7, 55, 3, 0.3].map((width) => ({ width }))
    const fit = fitStreetBands(bands, 0)
    expect(fit.fits).toBe(true)
    expect(fit.widths).toEqual(bands.map(() => 0))
    expect(fitStreetBands(bands, 1e-12).fits).toBe(true)
  })

  it('keeps fractional limits exact so fitted and resized widths can be reused', () => {
    const band = { width: 0.2, maxWidth: 0.3 }
    const fit = fitStreetBands([band], 0.3, 0.1)
    expect(fit.widths[0]).toBe(0.3)
    expect(fitStreetBands([{ ...band, width: fit.widths[0] }], 0.3, 0.1)).toEqual(fit)
    const pair = [{ width: 0.4 }, { width: 0.5, minWidth: 0.1 }]
    const moved = moveStreetDivider(pair, 0, 1)
    expect(moved[1]).toBe(0.1)
  })

  it('constrains a divider by both sides and never redistributes to other bands', () => {
    const bands = [
      { width: 2, minWidth: 1 },
      { width: 3, minWidth: 2 },
      { width: 3, locked: true },
    ]
    expect(moveStreetDivider(bands, 0, 2)).toEqual([3, 2, 3])
    expect(moveStreetDivider(bands, 0, -5)).toEqual([1, 4, 3])
    expect(moveStreetDivider(bands, 1, 1)).toEqual([2, 3, 3])
  })

  it('rejects impossible constraints, invalid measurements and off-grid requests', () => {
    expect(() => fitStreetBands([{ width: 2, minWidth: 3 }], 4)).toThrow()
    expect(() => fitStreetBands([{ width: 2 }], Infinity)).toThrow()
    expect(() => fitStreetBands([{ width: 2 }], 1, 0)).toThrow()
    expect(() => fitStreetBands([{ width: 2 }], 1.1, 0.5)).toThrow()
    expect(() => layoutStreetBands([{ width: NaN }])).toThrow()
    expect(() => layoutStreetBands([{ width: -1 }])).toThrow()
    expect(() => moveStreetDivider([{ width: 3 }], 0, 1)).toThrow()
  })
})

describe('horizontal reservations', () => {
  it('accounts for overlapping and clipped buffers in any order', () => {
    const occupied = [
      { center: 9, radius: 1 },
      { center: 2, radius: 2 },
      { center: 0, radius: 3 },
    ]
    expect(findStreetSlot(10, 2, occupied)).toBe(6)
    expect(findStreetSlot(10, 2.1, occupied)).toBeNull()
    expect(streetClearance(10, { center: 6, radius: 2 }, occupied)).toBe(0)
    expect(streetClearance(10, { center: 6, radius: 2.5 }, occupied)).toBe(-0.5)
    expect(streetClearance(10, { center: -1, radius: 0.5 }, [])).toBe(-1.5)
  })
  it('prefers the leftmost equally large gap and handles reservations outside the section', () => {
    expect(findStreetSlot(12, 1, [{ center: 6, radius: 1 }])).toBe(2.5)
    expect(findStreetSlot(12, 1, [{ center: 16, radius: 1 }])).toBe(6)
    expect(findStreetSlot(12, 1, [])).toBe(6)
    expect(() => findStreetSlot(10, -1, [])).toThrow()
    expect(() => streetClearance(10, { center: NaN, radius: 1 }, [])).toThrow()
  })
})
