import { describe, expect, it } from 'vitest'
import type { GroundWindow } from './dem-grid.js'
import { groundAtOrBelow, groundHeightRange } from './water-level.js'

function ground(width: number, height: number, at: (col: number, row: number) => number, cell = 2): GroundWindow {
  const elevations = new Float32Array(width * height)
  for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) elevations[r * width + c] = at(c, r)
  return {
    width,
    height,
    elevations,
    cellSizeMeters: cell,
    center: [0, 0],
    bounds: [-1, -1, 1, 1],
    centerCell: [(width - 1) / 2, (height - 1) / 2],
    demZoom: null,
  }
}

/** Two bowls, 10 m and 6 m deep, with a saddle at 105 m between them, in ground at 110 m. */
const bowl = (c: number, r: number, at: number, floor: number) => floor + Math.hypot(c - at, r - 50) ** 2 / 40
const bowls = ground(161, 101, (c, r) => Math.min(110, bowl(c, r, 50, 100), bowl(c, r, 110, 104)))

describe('groundAtOrBelow', () => {
  it('covers a bowl’s circle, as deep as the level is above its floor', () => {
    const level = groundAtOrBelow(bowls, 103)
    // Radius where r²/40 = 3 m.
    const area = Math.PI * 120 * bowls.cellSizeMeters ** 2
    expect(Math.abs(level.areaSquareMeters - area) / area).toBeLessThan(0.03)
    expect(level.deepestMeters).toBeCloseTo(3, 5)
    expect(level.deepestCell).toEqual([50, 50])
    expect(level.shareCovered).toBeCloseTo(level.cells / (161 * 101), 10)
    expect([level.reachesEdge, level.pointCovered]).toEqual([false, null])
  })

  it('takes both bowls, or only the one the point is in', () => {
    const all = groundAtOrBelow(bowls, 107)
    const deep = groundAtOrBelow(bowls, 107, { connectedTo: { cell: [50, 50] } })
    const shallow = groundAtOrBelow(bowls, 107, { connectedTo: { cell: [110, 50] } })
    expect(deep.cells + shallow.cells).toBe(all.cells)
    expect(deep.deepestMeters).toBeCloseTo(7, 5)
    expect(shallow.deepestMeters).toBeCloseTo(3, 5)
    expect(shallow.deepestCell).toEqual([110, 50])
  })

  it('covers nothing from a point that stands above the level or off the window', () => {
    for (const cell of [
      [80, 5],
      [-4, 5],
      [50, 101],
    ] as const) {
      const none = groundAtOrBelow(bowls, 103, { connectedTo: { cell } })
      expect([none.pointCovered, none.cells, none.deepestMeters, none.deepestCell]).toEqual([false, 0, 0, null])
    }
  })

  it('takes the point as longitude and latitude too', () => {
    const w = { ...bowls, bounds: [-1, -1, 1, 1] as const, centerCell: [80, 50] as const }
    const same = groundAtOrBelow(w, 109.9, { connectedTo: { lngLat: [-1 + (2 * 50.5) / 161, 0] } })
    expect(same.pointCovered).toBe(true)
    expect(same.mask[50 * 161 + 50]).toBe(1)
  })

  it('does not join hollows that meet only at a corner', () => {
    const w = ground(4, 4, (c, r) => ((c === 1 && r === 1) || (c === 2 && r === 2) ? 1 : 5))
    expect(groundAtOrBelow(w, 2).cells).toBe(2)
    expect(groundAtOrBelow(w, 2, { connectedTo: { cell: [1, 1] } }).cells).toBe(1)
  })

  it('leaves gaps out of the share, never covers them, and says when it meets one or the edge', () => {
    const w = ground(10, 10, (c) => (c >= 5 ? NaN : c))
    const low = groundAtOrBelow(w, 1)
    expect(low.shareCovered).toBeCloseTo(0.4, 10)
    expect(low.reachesEdge).toBe(true)
    const pond = ground(9, 9, (c, r) => (c === 4 && r === 4 ? 1 : c === 5 && r === 4 ? NaN : 9))
    expect(groundAtOrBelow(pond, 2)).toMatchObject({ cells: 1, reachesEdge: true })
    expect(
      groundAtOrBelow(
        ground(3, 3, () => NaN),
        2,
      ),
    ).toMatchObject({ cells: 0, shareCovered: 0 })
    expect(() => groundAtOrBelow(w, NaN)).toThrow()
  })

  it('counts ground exactly at the level', () => {
    expect(
      groundAtOrBelow(
        ground(5, 5, () => 7),
        7,
      ).shareCovered,
    ).toBe(1)
    expect(
      groundAtOrBelow(
        ground(5, 5, () => 7),
        6.99,
      ).cells,
    ).toBe(0)
  })
})

it('groundHeightRange gives the ends of a slider', () => {
  const { minMeters, maxMeters } = groundHeightRange(bowls.elevations)!
  expect([minMeters, maxMeters]).toEqual([100, 110])
  expect(groundHeightRange([NaN, 4, 2])).toEqual({ minMeters: 2, maxMeters: 4 })
  expect(groundHeightRange([NaN])).toBeNull()
})
