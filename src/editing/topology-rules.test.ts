import type { Geometry, Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { planarArea, type Surface } from './geometry'
import { checkTopology, topologyRules, type TopologyRuleType } from './topology-rules'

const box = (w: number, s: number, e: number, n: number): Geometry => ({
  type: 'Polygon',
  coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]], // prettier-ignore
})
const line = (...coordinates: Position[]): Geometry => ({ type: 'LineString', coordinates })
const dot = (x: number, y: number): Geometry => ({ type: 'Point', coordinates: [x, y] })
/** Checks one rule, and gives each error as its numbers: a length, an area or a place, and the features it names. */
function check(type: TopologyRuleType, from: Geometry[], to?: Geometry[]) {
  const all = [...from, ...(to ?? [])]
  const errors = checkTopology(
    all,
    [{ type, from: from.map((_, i) => i), ...(to && { to: to.map((_, i) => i + from.length) }) }],
    0.001,
  )
  return errors.map(({ geometry: g, from: a, to: b, rule }) => {
    expect(rule).toBe(0)
    const size =
      g.type === 'Point'
        ? g.coordinates
        : g.type === 'LineString'
          ? g.coordinates.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - g.coordinates[i][0], p[1] - g.coordinates[i][1]), 0) // prettier-ignore
          : g.type === 'MultiLineString'
            ? 'parts'
            : planarArea(g as Surface)
    return [typeof size === 'number' ? Math.round(size * 1e6) / 1e6 : size, a, b]
  })
}

describe('areas', () => {
  it('Must Not Overlap finds each area that two polygons share', () => {
    // 4 x 4 and 4 x 4, a corner of 1 x 2 in common; the third only touches.
    expect(check('noOverlapArea', [box(0, 0, 4, 4), box(3, 2, 7, 6), box(4, 0, 6, 2)])).toEqual([[2, 0, 1]])
    // The same polygon twice, and one inside another.
    expect(check('noOverlapArea', [box(0, 0, 2, 2), box(0, 0, 2, 2)])).toEqual([[4, 0, 1]])
    expect(check('noOverlapArea', [box(0, 0, 4, 4), box(1, 1, 2, 2)])).toEqual([[1, 0, 1]])
    // Two that share a side whose corners are in one of them only, off by less than the tolerance.
    expect(check('noOverlapArea', [box(0, 0, 4, 4), box(3.9995, 1, 6, 3)])).toEqual([])
    // A strip that reaches over the other: two areas.
    const comb: Geometry = { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 1], [1, 1], [1, 3], [5, 3], [5, 4], [0, 4], [0, 0]]] } // prettier-ignore
    expect(check('noOverlapArea', [comb, box(3, 0, 4, 4)])).toEqual([
      [1, 0, 1],
      [1, 0, 1],
    ])
  })
  it('Must Not Have Gaps finds the outer edge, and the void in the middle', () => {
    // Four rectangles round a void of 1 x 1.
    const ring = [box(0, 0, 2, 1), box(2, 0, 3, 2), box(1, 2, 3, 3), box(0, 1, 1, 3)]
    expect(check('noGaps', ring).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [4, undefined, undefined],
      [12, undefined, undefined],
    ])
    // Overlapping polygons leave no void where the one covers the edge of the other.
    expect(check('noGaps', [box(0, 0, 4, 4), box(2, 0, 6, 4)])).toEqual([[20, undefined, undefined]])
    const holed: Geometry = { type: 'Polygon', coordinates: [[[0, 0], [9, 0], [9, 9], [0, 9], [0, 0]], [[3, 3], [3, 5], [5, 5], [5, 3], [3, 3]]] } // prettier-ignore
    expect(check('noGaps', [holed]).map(([length]) => length)).toEqual([36, 8])
    expect(check('noGaps', [holed, box(3, 3, 5, 5)]).map(([length]) => length)).toEqual([36])
  })
  it('compares two layers', () => {
    const zones = [box(0, 0, 4, 4), box(4, 0, 8, 4)]
    // Two wide of the zones, one high.
    expect(check('areaCoveredByClass', [box(6, 1, 10, 2)], zones)).toEqual([[2, 0, undefined]])
    // Over the line between the zones: they cover it together, neither of them alone.
    expect(check('areaCoveredByClass', [box(3, 1, 5, 2)], zones)).toEqual([])
    expect(check('areaCoveredBy', [box(3, 1, 5, 2), box(0, 0, 4, 4), box(1, 1, 2, 2)], zones)).toEqual([[2, 0, undefined]]) // prettier-ignore
    expect(check('noOverlapWithArea', [box(3, 1, 5, 2)], zones)).toEqual([
      [1, 0, 1],
      [1, 0, 2],
    ])
    // The first reaches 1 x 4 past the second, and the second 2 x 4 past the first.
    expect(check('coverEachOther', [box(0, 0, 5, 4)], [box(1, 0, 7, 4)])).toEqual([
      [4, 0, undefined],
      [8, 1, undefined],
    ])
  })
  it('compares outlines with lines and other outlines', () => {
    // A line along two sides of a 4 x 4 square leaves the other two.
    expect(check('boundaryOnLine', [box(0, 0, 4, 4)], [line([0, 0], [4, 0], [4, 4])])).toEqual([[8, 0, undefined]])
    // Without corners of its own where the square has them.
    expect(check('boundaryOnLine', [box(0, 0, 4, 4)], [line([-1, 0], [9, 0])])).toEqual([[12, 0, undefined]])
    expect(check('boundaryOnBoundary', [box(0, 0, 4, 4)], [box(0, 0, 2, 4), box(2, 0, 4, 4)])).toEqual([])
    expect(check('boundaryOnBoundary', [box(0, 0, 2, 4)], [box(0, 0, 4, 4)])).toEqual([[4, 0, undefined]])
  })
  it('counts the points in areas', () => {
    const areas = [box(0, 0, 2, 2), box(2, 0, 4, 2), box(4, 0, 6, 2)]
    // One inside the first, two inside the second, and one on the edge of the third, which does not count.
    const points = [dot(1, 1), dot(3, 1), dot(3, 0.5), dot(6, 1)]
    expect(check('containsPoint', areas, points)).toEqual([[4, 2, undefined]])
    expect(check('containsOnePoint', areas, points)).toEqual([
      [4, 1, undefined],
      [4, 2, undefined],
      [[6, 1], undefined, 6],
    ])
    expect(check('pointInside', points, areas)).toEqual([[[6, 1], 3, undefined]])
    expect(check('pointOnBoundary', points, areas).map(([, from]) => from)).toEqual([0, 1, 2])
  })
})

describe('lines', () => {
  it('finds the ends that touch nothing, and those where two lines meet end to end', () => {
    const lines = [
      line([0, 0], [4, 0]),
      line([4, 0], [8, 0]),
      line([2, 0], [2, 3]),
      line([5, 5], [6, 5], [6, 6], [5, 5]),
    ]
    // The third starts on the middle of the first, which has no corner there. The closed one touches itself.
    expect(check('noDangles', lines)).toEqual([
      [[0, 0], 0, undefined],
      [[8, 0], 1, undefined],
      [[2, 3], 2, undefined],
    ])
    expect(check('noPseudoNodes', lines)).toEqual([[[4, 0], 0, 1]])
    // With a third line there it is a junction.
    expect(check('noPseudoNodes', [...lines, line([4, 0], [4, -3])])).toEqual([])
  })
  it('finds what lines share and where they cross', () => {
    const lines = [line([0, 0], [10, 0]), line([4, -2], [4, 2]), line([6, 0], [8, 0], [8, 3]), line([10, 0], [10, 5])]
    expect(check('noOverlapLine', lines)).toEqual([[2, 0, 2]])
    expect(check('noIntersect', lines)).toEqual([
      [2, 0, 2],
      [[4, 0], 0, 1],
    ])
    // An end on the middle of another line is wrong only for the stricter rule.
    const tee = [line([0, 0], [10, 0]), line([5, 0], [5, 4])]
    expect(check('noIntersect', tee)).toEqual([])
    expect(check('noTouchInterior', tee)).toEqual([[[5, 0], 0, 1]])
    expect(check('noIntersectWith', [lines[0]], [lines[1]])).toEqual([[[4, 0], 0, 1]])
    expect(check('noTouchInteriorWith', [tee[0]], [tee[1]])).toEqual([[[5, 0], 0, 1]])
    expect(check('noOverlapWithLine', [lines[0]], [lines[2]])).toEqual([[2, 0, 1]])
  })
  it('finds lines that run back over themselves or cross themselves', () => {
    // Out to 10, back to 8, and on to 20.
    const back = line([0, 0], [10, 0], [8, 0], [20, 0])
    expect(check('noSelfOverlap', [back])).toEqual([[2, 0, undefined]])
    expect(check('noSelfIntersect', [back])).toEqual([[2, 0, undefined]])
    const loop = line([0, 0], [4, 0], [4, 4], [2, 4], [2, -2])
    expect(check('noSelfOverlap', [loop])).toEqual([])
    expect(check('noSelfIntersect', [loop])).toEqual([[[2, 0], 0, undefined]])
    // Lines can touch themselves: a corner on an earlier corner, and an end on the middle.
    expect(check('noSelfIntersect', [line([0, 0], [2, 2], [4, 0], [4, 4], [2, 2], [0, 4])])).toEqual([])
    expect(check('noSelfIntersect', [line([0, 0], [4, 0], [4, 4], [2, 4], [2, 0])])).toEqual([])
  })
  it('compares lines with other layers', () => {
    const roads = [line([0, 0], [5, 0]), line([5, 0], [10, 0])]
    expect(check('lineCoveredByClass', [line([2, 0], [8, 0], [8, 3])], roads)).toEqual([[3, 0, undefined]])
    expect(check('lineOnBoundary', [line([0, 0], [4, 0], [4, 4], [9, 9])], [box(0, 0, 4, 4)])).toEqual([[7.071068, 0, undefined]]) // prettier-ignore
    // From inside one area through the next, and 2 beyond it; the last runs along an edge.
    const areas = [box(0, 0, 4, 4), box(4, 0, 8, 4)]
    expect(check('lineInside', [line([1, 1], [10, 1]), line([0, 4], [8, 4])], areas)).toEqual([[2, 0, undefined]])
    expect(check('endpointOnPoint', roads, [dot(0, 0), dot(5, 0)])).toEqual([[[10, 0], 1, undefined]])
    expect(check('pointOnLine', [dot(3, 0), dot(3, 1)], roads)).toEqual([[[3, 1], 1, undefined]])
    expect(check('pointOnEndpoint', [dot(3, 0), dot(5, 0)], roads)).toEqual([[[3, 0], 0, undefined]])
    const parts: Geometry = { type: 'MultiLineString', coordinates: [[[0, 0], [1, 0]], [[2, 0], [3, 0]]] } // prettier-ignore
    expect(check('singlePart', [roads[0], parts])).toEqual([['parts', 1, undefined]])
  })
})

it('compares points with points', () => {
  expect(check('disjointPoints', [dot(1, 1), dot(2, 2), dot(1, 1.0005)])).toEqual([[[1, 1], 0, 2]])
  expect(check('pointOnPoint', [dot(1, 1), dot(2, 2)], [dot(1, 1)])).toEqual([[[2, 2], 1, undefined]])
})

it('reports what is smaller than the tolerance once, under the rule that every topology has', () => {
  const speck = line([0, 0], [0.0004, 0])
  expect(checkTopology([speck, line([0, 0], [5, 0])], [{ type: 'noDangles', from: [0, 1] }], 0.001)).toEqual([
    { rule: -1, geometry: speck, from: 0 },
    { rule: 0, geometry: dot(0, 0), from: 1 },
    { rule: 0, geometry: dot(5, 0), from: 1 },
  ])
})

it('names every rule as Add Rule To Topology lists it', () => {
  const labels = Object.values(topologyRules).map((rule) => rule.label)
  expect(new Set(labels).size).toBe(31)
  expect(labels).toContain('Must Be Properly Inside (Point-Area)')
  expect(labels).toContain('Boundary Must Be Covered By (Area-Line)')
})

it('checks a coverage of thousands of parcels in seconds', () => {
  const parcels: Geometry[] = []
  for (let i = 0; i < 70; i++) for (let j = 0; j < 70; j++) parcels.push(box(i * 20, j * 30, i * 20 + 20, j * 30 + 30))
  // One is moved 1 to the east: over its neighbour there, and away from the other.
  parcels[35 * 70 + 35] = box(701, 1050, 721, 1080)
  const errors = checkTopology(parcels, [{ type: 'noOverlapArea', from: parcels.map((_, i) => i) }, { type: 'noGaps', from: parcels.map((_, i) => i) }], 0.001) // prettier-ignore
  expect(errors.map((e) => [e.rule, e.geometry.type])).toEqual([
    [0, 'Polygon'],
    [1, 'LineString'],
    [1, 'LineString'],
  ])
}, 30_000)
