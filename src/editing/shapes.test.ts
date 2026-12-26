import { describe, expect, it } from 'vitest'
import type { LineString, Polygon } from 'geojson'
import {
  boxOfGeometries, centreOf, circleSketch, completePolygon, ellipseSketch, findSnap, mergeGeometries, moveGeometry, planarArea, rectangleSketch,
  reshapeGeometry, rotateGeometry, scaleGeometry, splitPath, splitSurface, stretchBy, stretchGeometry, pastEnds, containsPoint, type Coordinate, type Surface,
} from './index.js' // prettier-ignore

const line = (...coordinates: Coordinate[]): LineString => ({ type: 'LineString', coordinates })
const box = (x: number, y: number, w: number, h = w): Polygon => ({
  type: 'Polygon',
  coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]], // prettier-ignore
})
const area = (g: unknown) => planarArea(g as Surface)
const screen = ([x, y]: Coordinate) => ({ x: x * 10, y: -y * 10 })

describe('reshape', () => {
  it('adds what the sketch closes outside an area and keeps the larger piece of one it cuts', () => {
    expect(area(reshapeGeometry(box(0, 0, 10), line([10, 2], [13, 2], [13, 8], [10, 8])))).toBeCloseTo(118)
    expect(area(reshapeGeometry(box(0, 0, 10), line([3, -1], [3, 11])))).toBeCloseTo(70)
    // Out on one side, in on the next.
    expect(area(reshapeGeometry(box(0, 0, 10), line([2, 10], [2, 12], [4, 12], [4, 9], [6, 9], [6, 10])))).toBeCloseTo(
      102,
    )
  })
  it('leaves holes and other parts alone', () => {
    const holed: Polygon = { type: 'Polygon', coordinates: [box(0, 0, 10).coordinates[0], box(4, 4, 2).coordinates[0]] }
    expect(area(reshapeGeometry(holed, line([10, 2], [12, 2], [12, 3], [10, 3])))).toBeCloseTo(98)
    const two = { type: 'MultiPolygon' as const, coordinates: [box(0, 0, 10).coordinates, box(20, 0, 5).coordinates] }
    expect(area(reshapeGeometry(two, line([3, -1], [3, 11])))).toBeCloseTo(95)
  })
  it('gives a line the course of the sketch, whichever way it was drawn', () => {
    const course = [[0, 0], [2, 0], [2, 3], [6, 3], [6, 0], [10, 0]] // prettier-ignore
    expect(reshapeGeometry(line([0, 0], [10, 0]), line([2, -1], [2, 3], [6, 3], [6, -1])).coordinates).toEqual(course)
    expect(reshapeGeometry(line([0, 0], [10, 0]), line([6, -1], [6, 3], [2, 3], [2, -1])).coordinates).toEqual(course)
  })
  it('asks for two crossings', () => {
    expect(() => reshapeGeometry(box(0, 0, 10), line([5, 5], [5, 15]))).toThrow('at least twice')
    expect(() => reshapeGeometry(line([0, 0], [10, 0]), line([5, -1], [5, 1]))).toThrow('at least twice')
  })
})
describe('split and complete', () => {
  it('cuts a line where the sketch meets it', () => {
    expect(splitPath(line([0, 0], [10, 0], [10, 10]), line([4, -1], [4, 5], [12, 5])).map((p) => p.coordinates)).toEqual([
      [[0, 0], [4, 0]],
      [[4, 0], [10, 0], [10, 5]],
      [[10, 5], [10, 10]],
    ]) // prettier-ignore
    expect(() => splitPath(line([0, 0], [10, 0]), line([0, -1], [0, 1]))).toThrow('does not cut')
  })
  it('fills between a sketch and its neighbours without overlap or gap', () => {
    const corner = [box(0, 0, 10), box(10, 0, 4, 4)]
    const made = completePolygon(line([10, 9], [14, 9], [14, 4]), corner)
    expect(area(made)).toBeCloseTo(20)
    expect(JSON.stringify(made)).toContain('[10,4]')
    expect(() => completePolygon(line([20, 20], [30, 30]), corner)).toThrow('closes no area')
  })
  it('does not fill a gap that was there already', () => {
    const ring = [box(0, 0, 9, 3), box(0, 6, 9, 3), box(0, 3, 3), box(6, 3, 3)]
    expect(area(completePolygon(line([9, 1], [12, 1], [12, 5], [9, 5]), ring))).toBeCloseTo(12)
    expect(area(completePolygon(line([3, 4], [6, 4]), ring))).toBeCloseTo(9)
  })
})
describe('sketches that end on an edge', () => {
  // An edge at an angle, so that no point along it can be written exactly.
  const slope: Polygon = { type: 'Polygon', coordinates: [[[1e6, 1e6], [1e6 + 97.3, 1e6 + 31.7], [1e6 + 60, 1e6 + 120], [1e6, 1e6]]] } // prettier-ignore
  const on = (t: number) => findSnap([1e6 + 97.3 * t, 1e6 + 31.7 * t], [slope], screen, { kinds: ['edge'] })!.point
  it('meet it', () => {
    const [a, b] = [on(0.317), on(0.713)]
    const sketch = line(a, [a[0] + 10, a[1] - 30], [b[0] + 10, b[1] - 30], b)
    const made = area(completePolygon(sketch, [slope]))
    expect(made).toBeGreaterThan(900)
    expect(area(reshapeGeometry(slope, sketch)) - area(slope)).toBeCloseTo(made, 3)
    expect(splitSurface(slope, [pastEnds(line(a, [1e6 + 60, 1e6 + 120]))])).toHaveLength(2)
  })
})
describe('merge', () => {
  it('dissolves areas, runs lines on and gathers points', () => {
    expect(area(mergeGeometries([box(0, 0, 5), box(5, 0, 5)]))).toBeCloseTo(50)
    expect(mergeGeometries([line([0, 0], [1, 0]), line([5, 0], [2, 0]), line([2, 0], [1, 0])])).toEqual(
      line([0, 0], [1, 0], [2, 0], [5, 0]),
    )
    expect(mergeGeometries([line([0, 0], [1, 0]), line([3, 0], [4, 0])]).type).toBe('MultiLineString')
    expect(() => mergeGeometries([box(0, 0, 1), line([0, 0], [1, 0])])).toThrow('one kind')
  })
})
describe('move, turn, grow and construct', () => {
  it('keeps heights and turns counter-clockwise', () => {
    expect(moveGeometry({ type: 'Point', coordinates: [1, 2, 9] }, 3, 4)).toEqual({
      type: 'Point',
      coordinates: [4, 6, 9],
    })
    const turned = rotateGeometry(line([1, 0], [2, 0]), 90, [0, 0]).coordinates
    expect(turned[1][0]).toBeCloseTo(0)
    expect(turned[1][1]).toBeCloseTo(2)
    expect(centreOf([box(0, 0, 4), box(6, 0, 4)])).toEqual([5, 2])
    expect(area(scaleGeometry(box(0, 0, 2), 3, [0, 0]))).toBeCloseTo(36)
    expect(() => scaleGeometry(box(0, 0, 2), 0, [0, 0])).toThrow()
  })
  it('makes rectangles from a side and circles from a centre', () => {
    expect(rectangleSketch([0, 0], [4, 0], [9, 3])).toEqual([[0, 0], [4, 0], [4, 3], [0, 3]]) // prettier-ignore
    const circle = circleSketch([0, 0], [10, 0])
    expect(area({ type: 'Polygon', coordinates: [[...circle, circle[0]]] })).toBeCloseTo(Math.PI * 100, -1)
  })
})
describe('a box dragged by its handles', () => {
  const shape = box(2, 2, 4, 2)
  const all = boxOfGeometries([shape])
  const drag = (handle: Parameters<typeof stretchBy>[1], to: Coordinate, keep?: boolean) => {
    const { factors, about } = stretchBy(all, handle, to, keep)
    return boxOfGeometries([stretchGeometry(shape, factors, about)])
  }
  it('moves the side or corner that is held and leaves the opposite one', () => {
    expect(all).toEqual([2, 2, 6, 4])
    expect(drag('e', [10, 99])).toEqual([2, 2, 10, 4])
    expect(drag('nw', [0, 6])).toEqual([0, 2, 6, 6])
  })
  it('keeps the shape when asked, and mirrors past the other side', () => {
    expect(drag('ne', [10, 4], true)).toEqual([2, 2, 10, 6])
    expect(drag('e', [0, 0])).toEqual([0, 2, 2, 4])
  })
  it('makes an ellipse in a box', () => {
    const ring = ellipseSketch([0, 0], [10, 4])
    expect(area({ type: 'Polygon', coordinates: [[...ring, ring[0]]] })).toBeCloseTo(Math.PI * 10, 0)
    expect(() => ellipseSketch([0, 0], [0, 4])).toThrow()
  })
})
it('knows what is inside an area', () => {
  expect(
    [
      [1, 1],
      [11, 1],
    ].map((p) => containsPoint(box(0, 0, 10), p as Coordinate)),
  ).toEqual([true, false])
})
describe('snapping', () => {
  const square = box(0, 0, 10)
  it('prefers a corner in reach to the edge beside it', () => {
    expect(findSnap([9.5, 0.3], [square], screen)).toEqual({ point: [10, 0], kind: 'vertex', from: 0 })
    expect(findSnap([5, 0.3], [square], screen)).toEqual({ point: [5, 0], kind: 'edge', from: 0 })
    expect(findSnap([5, 3], [square], screen)).toBeNull()
  })
  it('finds ends, points and crossings, and only the kinds that are on', () => {
    const cross = [line([0, 0], [10, 10]), line([0, 10], [10, 0])]
    expect(findSnap([5.2, 5.1], cross, screen)?.kind).toBe('intersection')
    expect(findSnap([10, 0], cross, screen)?.from).toBe(1)
    expect(findSnap([5.2, 5.1], cross, screen, { kinds: ['edge'] })?.kind).toBe('edge')
    expect(findSnap([0.2, 0], cross, screen)).toEqual({ point: [0, 0], kind: 'endpoint', from: 0 })
    expect(findSnap([0.2, 0], [{ type: 'Point', coordinates: [0, 0] }], screen, { kinds: ['vertex'] })).toBeNull()
  })
})
