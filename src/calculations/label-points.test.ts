import { describe, expect, it } from 'vitest'
import { interiorPoint, longestAxis, roomAround } from './label-points.js'

const polygon = (...coordinates: number[][][]): GeoJSON.Polygon => ({ type: 'Polygon', coordinates })
const box = (left: number, low: number, right: number, high: number) => [
  [left, low],
  [right, low],
  [right, high],
  [left, high],
  [left, low],
]

describe('label points', () => {
  it('finds the middle of a plain shape and stays inside a bent one', () => {
    const [x, y] = interiorPoint(polygon(box(0, 0, 10, 10)))!
    expect(x).toBeCloseTo(5, 1)
    expect(y).toBeCloseTo(5, 1)
    // An L: its centroid is near the notch, its roomiest place is in the corner block.
    const bent = [
      [0, 0],
      [10, 0],
      [10, 2],
      [2, 2],
      [2, 10],
      [0, 10],
      [0, 0],
    ]
    const [bx, by] = interiorPoint(polygon(bent))!
    expect(bx < 2 || by < 2).toBe(true)
    expect(Math.min(bx, by)).toBeGreaterThan(0.9)
  })

  it('keeps out of holes, and names the largest part of a multipolygon', () => {
    const [x, y] = interiorPoint(polygon(box(0, 0, 10, 10), box(3, 3, 7, 7)))!
    expect(x > 3 && x < 7 && y > 3 && y < 7).toBe(false)
    const [far] = interiorPoint({ type: 'MultiPolygon', coordinates: [[box(0, 0, 1, 1)], [box(100, 0, 110, 10)]] })!
    expect(far).toBeCloseTo(105, 0)
    expect(interiorPoint({ type: 'MultiPolygon', coordinates: [] })).toBeNull()
  })

  it('reads the way a polygon lies', () => {
    expect(longestAxis(polygon(box(0, 0, 10, 2)))).toBeCloseTo(0)
    expect(Math.abs(longestAxis(polygon(box(0, 0, 2, 10))))).toBeCloseTo(90)
    const turned = box(0, 0, 10, 2).map(([x, y]) => {
      const a = (30 * Math.PI) / 180
      return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]
    })
    expect(longestAxis(polygon(turned))).toBeCloseTo(30)
  })

  it('measures the room for a label along and across an angle', () => {
    const shape = polygon(box(0, 0, 10, 4), box(8, 1, 9, 3))
    expect(roomAround(shape, [4, 2])).toEqual({ along: 8, across: 4 })
    expect(roomAround(shape, [4, 2], 90).along).toBeCloseTo(4)
    // At 45 degrees the top is 2 up, so 2√2 away.
    expect(roomAround(shape, [4, 2], 45).along).toBeCloseTo(4 * Math.SQRT2)
  })
})
