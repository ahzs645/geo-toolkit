import type { Geometry, LineString, Polygon } from 'geojson'
import { describe, expect, it } from 'vitest'
import { hasHeights, mergeGeometries, pastEnds, setHeight, splitSurface, withHeights, withoutHeights } from './index.js'

/** A roof that rises from 0 in the west to 10 in the east. */
const roof: Polygon = { type: 'Polygon', coordinates: [[[0, 0, 0], [10, 0, 10], [10, 10, 10], [0, 10, 0], [0, 0, 0]]] } // prettier-ignore

describe('heights of edited shapes', () => {
  it('gives a cut the height of the edge it meets, and its own bends the height that is set', () => {
    const cut: LineString = { type: 'LineString', coordinates: [[4, -1], [4, 5], [6, 5], [6, 11]] } // prettier-ignore
    const pieces = splitSurface(roof, [pastEnds(cut)]).map((piece) => withHeights(piece, [roof], 100))
    expect(pieces).toHaveLength(2)
    const heights = new Map(pieces.flatMap((p) => p.coordinates[0]).map(([x, y, z]) => [`${x} ${y}`, z]))
    expect(heights.get('0 0')).toBe(0)
    expect(heights.get('10 10')).toBe(10)
    expect(heights.get('4 0')).toBeCloseTo(4, 9)
    expect(heights.get('6 10')).toBeCloseTo(6, 9)
    expect(heights.get('4 5')).toBe(100)
    expect(heights.get('6 5')).toBe(100)
  })
  it('keeps the heights of merged areas at their corners', () => {
    const beside: Polygon = { type: 'Polygon', coordinates: [[[10, 0, 10], [20, 0, 3], [20, 10, 3], [10, 10, 10], [10, 0, 10]]] } // prettier-ignore
    const one = withHeights(mergeGeometries([roof, beside]), [roof, beside]) as Polygon
    const heights = new Map(one.coordinates[0].map(([x, y, z]) => [`${x} ${y}`, z]))
    expect([heights.get('0 0'), heights.get('20 0'), heights.get('20 10')]).toEqual([0, 3, 3])
  })
  it('leaves heights that are there, and a shape that has them all as it is', () => {
    expect(withHeights(roof, [], 5)).toBe(roof)
    const half: LineString = { type: 'LineString', coordinates: [[0, 0, 7], [50, 50]] } // prettier-ignore
    expect(withHeights(half, [roof], 5).coordinates).toEqual([[0, 0, 7], [50, 50, 5]]) // prettier-ignore
  })
  it('finds an edge within the rounding of large coordinates', () => {
    const road: LineString = { type: 'LineString', coordinates: [[1_200_000, 500_000, 0], [1_200_300, 500_100, 30]] } // prettier-ignore
    const third = { type: 'Point' as const, coordinates: [1_200_100, 500_000 + 100 / 3] }
    expect(withHeights(third, [road], -1).coordinates[2]).toBeCloseTo(10, 6)
    expect(withHeights({ type: 'Point', coordinates: [1_200_100, 500_034] }, [road], -1).coordinates[2]).toBe(-1)
  })
  it('sets the height of a corner, with both ends of a ring, or of all of them', () => {
    const next = setHeight(roof, 4, { collections: [], coordinates: [0, 0] })
    expect(next.coordinates[0].map((p) => p[2])).toEqual([4, 10, 10, 0, 4])
    expect(roof.coordinates[0][0][2]).toBe(0)
    const nested: Geometry = { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, roof] }
    expect(setHeight(nested, 9, { collections: [0], coordinates: [] })).toMatchObject({ geometries: [{ coordinates: [1, 2, 9] }, roof] }) // prettier-ignore
    expect(setHeight(withoutHeights(roof), 2).coordinates[0].every((p) => p[2] === 2)).toBe(true)
    expect(() => setHeight(roof, NaN)).toThrow('Enter a number.')
    expect(() => setHeight(roof, 1, { collections: [], coordinates: [3, 0] })).toThrow('no longer available')
  })
  it('tells flat shapes from others', () => {
    expect([hasHeights(roof), hasHeights(withoutHeights(roof)), hasHeights(null)]).toEqual([true, false, false])
  })
})
