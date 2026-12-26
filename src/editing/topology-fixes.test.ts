import type { Geometry, Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { planarArea, type Path, type Surface } from './geometry'
import { fixesFor, fixTopology, simplifyLine, type FixInput, type TopologyFix } from './topology-fixes'
import { checkTopology, type TopologyRuleType } from './topology-rules'

const box = (w: number, s: number, e: number, n: number): Geometry => ({
  type: 'Polygon',
  coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]], // prettier-ignore
})
const line = (...coordinates: Position[]): Geometry => ({ type: 'LineString', coordinates })
const area = (g?: Geometry | null) => (g ? planarArea(g as Surface) : g)
/** Checks one rule, fixes its first error, and checks again: what the fix gave, and how many errors are left. */
function fix(
  rule: TopologyRuleType,
  name: TopologyFix,
  own: Geometry[],
  other: Geometry[] = [],
  more: Partial<FixInput> = {},
  at = 0,
) {
  const all = [...own, ...other]
  const places = { from: own.map((_, i) => i), to: other.map((_, i) => own.length + i) }
  const error = checkTopology(all, [{ type: rule, ...places }], 0.001)[at]
  expect(fixesFor(rule, error.geometry)).toContain(name)
  const [from, to] = [error.from, error.to]
  const others = (other.length ? other : own).filter((g) => g !== all[from!])
  const done = fixTopology(
    name,
    { rule, error: error.geometry, from: all[from!], to: all[to!], others, ...more },
    0.001,
  )
  const next: { own: Geometry[]; other: Geometry[] } = { own: [], other: [] }
  all.forEach((g, i) => {
    const now = i === from && done.from !== undefined ? done.from : i === to && done.to !== undefined ? done.to : g
    if (now) next[i < own.length ? 'own' : 'other'].push(now)
  })
  for (const { geometry, in: where } of done.add ?? []) next[where].push(geometry)
  const again = [...next.own, ...next.other]
  const left = checkTopology(again, [{ type: rule, from: next.own.map((_, i) => i), to: next.other.map((_, i) => next.own.length + i) }], 0.001) // prettier-ignore
  return { ...done, left: left.length }
}

describe('areas', () => {
  const pair = [box(0, 0, 4, 4), box(3, 2, 7, 6)]
  it('takes an overlap from one polygon, or gives it to a new one', () => {
    const kept = fix('noOverlapArea', 'removeOverlap', pair)
    expect([area(kept.from), area(kept.to), kept.left]).toEqual([undefined, 14, 0])
    expect(area(fix('noOverlapArea', 'removeOverlap', pair, [], { keep: 'to' }).from)).toBe(14)
    const made = fix('noOverlapArea', 'create', pair)
    expect([area(made.from), area(made.to), area(made.add![0].geometry), made.left]).toEqual([14, 14, 2, 0])
    const one = fix('noOverlapArea', 'merge', pair, [], { keep: 'to' })
    expect([one.from, area(one.to), one.left]).toEqual([null, 30, 0])
    // A polygon that is wholly in the other goes.
    expect(fix('noOverlapArea', 'removeOverlap', [box(0, 0, 4, 4), box(1, 1, 2, 2)]).to).toBeNull()
  })
  it('fills a gap', () => {
    const ring = [box(0, 0, 2, 1), box(2, 0, 3, 2), box(1, 2, 3, 3), box(0, 1, 1, 3)]
    // The outline of them all, 12 long, and the gap, 4 long.
    const errors = checkTopology(ring, [{ type: 'noGaps', from: [0, 1, 2, 3] }], 0.001)
    const gap = errors.findIndex((e) => (e.geometry as { coordinates: Position[] }).coordinates.length < 8)
    const made = fix('noGaps', 'create', ring, [], {}, gap)
    expect([area(made.add![0].geometry), made.left]).toEqual([1, 1])
    expect(area(fix('noGaps', 'merge', ring, [], { from: ring[0] }, gap).from)).toBe(3)
  })
  it('cuts off or covers what sticks out', () => {
    const zones = [box(0, 0, 4, 4)]
    const cut = fix('areaCoveredByClass', 'removeOverlap', [box(3, 1, 6, 2)], zones)
    expect([area(cut.from), cut.left]).toEqual([1, 0])
    const made = fix('areaCoveredByClass', 'create', [box(3, 1, 6, 2)], zones)
    expect([area(made.add![0].geometry), made.add![0].in, made.left]).toEqual([2, 'other', 0])
    expect(fix('boundaryOnLine', 'create', [box(0, 0, 4, 4)], [line([0, 0], [4, 0])]).left).toBe(0)
    expect(fix('containsPoint', 'create', [box(0, 0, 4, 4)]).add![0].geometry).toEqual({ type: 'Point', coordinates: [2, 2] }) // prettier-ignore
  })
})

describe('lines', () => {
  it('closes, cuts and moves loose ends', () => {
    const wall = line([10, -5], [10, 5])
    expect(fix('noDangles', 'extend', [line([0, 0], [8, 0]), wall], [], {}, 1).from).toEqual(line([0, 0], [10, 0]))
    expect(() => fix('noDangles', 'extend', [line([0, 0], [8, 0]), wall], [], { distance: 1 }, 1)).toThrow('within the distance') // prettier-ignore
    expect(fix('noDangles', 'trim', [line([0, 0], [11, 0], [11, 1]), wall], [], { distance: 3 }, 1).from).toEqual(line([0, 0], [10, 0])) // prettier-ignore
    expect(() => fix('noDangles', 'trim', [line([0, 0], [11, 0], [11, 1]), wall], [], { distance: 1.5 }, 1)).toThrow()
    // An end in reach comes before a nearer edge.
    expect(fix('noDangles', 'snap', [line([0, 4], [9, 4]), wall], [], { distance: 2 }, 1).from).toEqual(line([0, 4], [10, 5])) // prettier-ignore
    expect(fix('noDangles', 'snap', [line([0, 0], [9, 0]), wall], [], { distance: 2 }, 1).from).toEqual(line([0, 0], [10, 0])) // prettier-ignore
    expect(fix('pointOnPoint', 'snap', [{ type: 'Point', coordinates: [1, 1] }], [{ type: 'Point', coordinates: [1, 3] }]).from).toEqual({ type: 'Point', coordinates: [1, 3] }) // prettier-ignore
  })
  it('splits lines that cross and joins those that meet', () => {
    const cross = fix('noIntersect', 'split', [line([0, 0], [10, 0]), line([4, -2], [4, 1])])
    expect([cross.from, cross.to]).toEqual([line([4, 0], [10, 0]), line([4, -2], [4, 0])])
    expect(cross.add!.map(({ like }) => like)).toEqual(['from', 'to'])
    expect(cross.left).toBe(0)
    const joined = fix('noPseudoNodes', 'mergeLargest', [line([0, 0], [4, 0]), line([4, 0], [9, 0])])
    expect([joined.from, joined.to]).toEqual([null, line([0, 0], [4, 0], [9, 0])])
    const shared = [line([0, 0], [10, 0]), line([4, 3], [4, 0], [6, 0], [6, 3])]
    expect(fix('noOverlapLine', 'removeOverlap', shared).to).toEqual({ type: 'MultiLineString', coordinates: [[[4, 3], [4, 0]], [[6, 0], [6, 3]]] }) // prettier-ignore
  })
  it('takes out where a line runs back over itself, and cuts it where it crosses itself', () => {
    // As in ArcGIS Pro's tutorial: out to 10, back to 8 and on. One line is left, as long as the way there.
    const back = fix('noSelfOverlap', 'simplify', [line([0, 0], [10, 0], [8, 0], [20, 0])])
    expect([back.from, back.left]).toEqual([line([0, 0], [8, 0], [10, 0], [20, 0]), 0])
    // A spur that is walked out and back.
    const spur = fix('noSelfOverlap', 'simplify', [line([0, 0], [5, 0], [5, 3], [5, 0], [9, 0])])
    expect([(spur.from as { coordinates: unknown[] }).coordinates.length, spur.left]).toEqual([3, 0])
    const loop = fix('noSelfIntersect', 'simplify', [line([0, 0], [4, 0], [4, 4], [2, 4], [2, -2])])
    expect([loop.from!.type, loop.left]).toEqual(['MultiLineString', 0])
    // Nothing to do.
    expect(simplifyLine(line([0, 0], [4, 0], [4, 4], [0, 0]) as Path, 0.001)).toEqual(line([0, 0], [4, 0], [4, 4], [0, 0])) // prettier-ignore
  })
  it('removes and explodes', () => {
    expect(fix('lineInside', 'remove', [line([0, 0], [9, 0])], [box(0, -1, 4, 4)]).from).toBeNull()
    const parts: Geometry = { type: 'MultiLineString', coordinates: [[[0, 0], [1, 0]], [[2, 0], [3, 0]]] } // prettier-ignore
    const one = fix('singlePart', 'explode', [parts])
    expect([one.from, one.add![0].geometry, one.left]).toEqual([line([0, 0], [1, 0]), line([2, 0], [3, 0]), 0])
    expect(fixesFor(null, line([0, 0], [0, 0]))).toEqual(['remove'])
  })
})
