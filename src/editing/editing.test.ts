import { describe, expect, it } from 'vitest'
import {
  applyEdit,
  bufferLines,
  buildFaces,
  checkCoverage,
  clip,
  dissolve,
  editVertex,
  explode,
  finishSketch,
  geometryHandles,
  insertVertex,
  invalidSurface,
  planarArea,
  redoEdit,
  removeVertex,
  snapCoordinate,
  splitSurface,
  startHistory,
  subtract,
  undoEdit,
} from './index.js'
const rect = (x: number, y: number, w: number, h: number) =>
  finishSketch(
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    'Polygon',
  )
const outer = rect(0, 0, 500, 200)
const line = finishSketch(
  [
    [-10, 100],
    [510, 100],
    [510, 100],
  ],
  'LineString',
)
describe('planar editing', () => {
  it('detects equal-area mistakes, spill and shared edges independently', () => {
    const access = clip(outer, bufferLines([line, line], 25))!
    const rest = subtract(outer, access)!
    expect(planarArea(access)).toBe(25000)
    expect(explode(rest)).toHaveLength(2)
    const check = (geometry: typeof access) =>
      checkCoverage(
        [
          { id: 'a', geometry: rest },
          { id: 'b', geometry },
        ],
        outer,
      )
    expect(check(access)).toEqual([])
    expect(check(rect(0, 85, 500, 50)).map((i) => [i.kind, i.area])).toEqual([
      ['overlap', 5000],
      ['gap', 5000],
    ])
    expect(check(rect(-10, 75, 510, 50))).toMatchObject([{ kind: 'spill', area: 500 }])
    expect(clip(outer, rect(500, 0, 10, 10))).toBeNull()
    expect(subtract(outer, outer)).toBeNull()
  })
  it('nodes crossing lines, excludes holes and conserves area across split and merge', () => {
    const hole = rect(10, 30, 20, 15)
    const source = subtract(outer, hole)!
    const parts = splitSurface(source, [
      line,
      finishSketch(
        [
          [250, -1],
          [250, 202],
        ],
        'LineString',
      ),
    ])
    expect(parts).toHaveLength(4)
    expect(planarArea(dissolve(parts))).toBe(99700)
    expect(clip(hole, dissolve(parts))).toBeNull()
    expect(buildFaces([{ type: 'MultiLineString', coordinates: outer.coordinates }])).toHaveLength(1)
    expect(() =>
      splitSurface(outer, [
        finishSketch(
          [
            [2, 2],
            [5, 7],
          ],
          'LineString',
        ),
      ]),
    ).toThrow(/does not split/)
  })
  it('reports the intersection point, rejects non-finite and collapsed inputs', () => {
    const crossing = finishSketch(
      [
        [0, 0],
        [8, 8],
        [8, 0],
        [0, 8],
      ],
      'Polygon',
    )
    expect(invalidSurface(crossing)?.location?.coordinates).toEqual([4, 4])
    expect(checkCoverage([{ id: 'a', geometry: crossing }])[0].kind).toEqual('invalid')
    expect(() => bufferLines([line], Infinity)).toThrow()
    expect(() => bufferLines([], 5)).toThrow()
    expect(() =>
      finishSketch(
        [
          [1, 1],
          [1, 1],
        ],
        'LineString',
      ),
    ).toThrow()
    expect(() => dissolve([])).toThrow()
  })
  it('edits paired closing vertices and snaps in screen space', () => {
    const { vertices, edges } = geometryHandles(outer)
    const addr = vertices[0].address
    expect(() => editVertex(outer, addr, [1400000, 550000])).toThrow()
    const projected = editVertex(outer, addr, [1400000, 550000], 'planar')
    expect(geometryHandles(projected).vertices[0].point).toEqual([1400000, 550000])
    expect(snapCoordinate([1, 1], [outer], ([x, y]) => ({ x, y }))).toEqual([0, 0])
    const g = editVertex(rect(0, 0, 1, 1), addr, [-1, 0])
    expect(g.type === 'Polygon' && g.coordinates[0][4]).toEqual([-1, 0])
    expect(removeVertex(insertVertex(outer, edges[0].after), vertices[1].address)).toEqual(outer)
  })
  it('restores a whole transaction and clears the redo stack on branching', () => {
    const a = startHistory([outer])
    const b = applyEdit(a, [rect(2, 2, 2, 2)])
    expect(redoEdit(undoEdit(b))).toEqual(b)
    expect(applyEdit(undoEdit(b), []).future).toEqual([])
  })
})
