import { describe, expect, it } from 'vitest'
import { planarArea } from '../editing/geometry.js'
import cases from './geometry.cases.json'
import { gather, geometry } from './geometry.js'

type Any = { type: string; coordinates?: never; geometries?: Any[] }
const flat = (g: Any): Any[] => (g.type === 'GeometryCollection' ? g.geometries!.flatMap(flat) : [g])
const points = (c: unknown): number[][] => (typeof (c as number[])[0] === 'number' ? [c as number[]] : (c as unknown[]).flatMap(points)) // prettier-ignore
function measured(text: string | null) {
  if (!text) return { area: 0, length: 0, box: null }
  const all = flat(JSON.parse(text) as Any).filter((g) => (g.coordinates as unknown as unknown[]).length)
  if (!all.length) return { area: 0, length: 0, box: null }
  let [area, length] = [0, 0]
  const runs = (g: Any) =>
    g.type.endsWith('Point') ? [] : ({ LineString: [g.coordinates], Polygon: g.coordinates, MultiLineString: g.coordinates, MultiPolygon: (g.coordinates as never[] | undefined)?.flat() }[g.type] as unknown as number[][][]) // prettier-ignore
  for (const g of all) {
    if (g.type.endsWith('Polygon')) area += planarArea(g as never)
    for (const run of runs(g))
      for (let i = 1; i < run.length; i++) length += Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1])
  }
  const at = all.flatMap((g) => points(g.coordinates))
  const [x, y] = [at.map((p) => p[0]), at.map((p) => p[1])]
  return { area, length, box: [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)] }
}
const ask = (op: string, a: unknown, b: unknown = null, ...more: unknown[]) =>
  geometry(op, JSON.stringify(a), b ? JSON.stringify(b) : null, ...more)
const box = (x0: number, y0: number, x1: number, y1: number) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] }) // prettier-ignore

describe('geometry for QgsGeometry', () => {
  // geometry.cases.json holds what GEOS 3.14.1 answered for random shapes made here.
  it.each(cases as [string, unknown, unknown, unknown[], unknown][])(
    '%s answers as GEOS does',
    (op, a, b, more, want) => {
      const got = ask(op, a, b, ...more)
      if (typeof want === 'number') return expect(got).toBeCloseTo(want, 6)
      if (!want || typeof want !== 'object') return expect(got).toBe(want)
      const [is, as] = [measured(got as string | null), want as ReturnType<typeof measured>]
      const near = Math.max(1e-5, as.area * 4e-3 * Number(op === 'buffer'))
      expect(Math.abs(is.area - as.area)).toBeLessThan(near)
      expect(Math.abs(is.length - as.length)).toBeLessThan(Math.max(1e-4, as.length * 2e-2 * Number(op === 'buffer')))
      if (as.box) as.box.forEach((v, i) => expect(is.box![i]).toBeCloseTo(v, op === 'buffer' ? -1 : 5))
    },
  )

  it('cuts a polygon only where a line goes right through it', () => {
    const pieces = (line: number[][]) => JSON.parse(ask('split', box(0, 0, 10, 10), { type: 'LineString', coordinates: line }) as string).geometries // prettier-ignore
    expect(pieces([[4, -1], [4, 11]]).map(planarArea).sort()).toEqual([40, 60]) // prettier-ignore
    expect(pieces([[4, -1], [4, 5]])).toHaveLength(1) // prettier-ignore
  })

  it('divides a shape without losing any of it, and says what is wrong with one', () => {
    const round = JSON.parse(ask('buffer', { type: 'Point', coordinates: [0, 0] }, null, 100, 64, 1, 1, 2) as string)
    const parts = JSON.parse(ask('subdivide', round, null, 40) as string)
    expect(parts.coordinates.length).toBeGreaterThan(6)
    expect(Math.max(...parts.coordinates.map((p: number[][][]) => p[0].length))).toBeLessThanOrEqual(40)
    expect(planarArea(parts)).toBeCloseTo(planarArea(round), 6)
    const bow = { type: 'Polygon', coordinates: [[[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]]] } // prettier-ignore
    expect(JSON.parse(ask('why', bow) as string)).toEqual([['Self-intersection', 5, 5]])
    expect(planarArea(JSON.parse(ask('makeValid', bow) as string))).toBeCloseTo(50, 9)
  })

  it('takes collections of different kinds, and names what it does not have', () => {
    const mixed = { type: 'GeometryCollection', geometries: [box(0, 0, 4, 4), { type: 'Point', coordinates: [9, 9] }] }
    expect(ask('intersects', mixed, { type: 'Point', coordinates: [9, 9] })).toBe(true)
    expect(ask('disjoint', mixed, box(5, 5, 6, 6))).toBe(true)
    expect(measured(ask('intersection', mixed, box(2, 2, 10, 10)) as string).area).toBe(4)
    expect(() => ask('touches', mixed, box(4, 0, 6, 6))).toThrow(/collection/)
    expect(() => ask('twist', mixed)).toThrow('The geometry engine has no "twist"')
    expect(gather([box(0, 0, 1, 1), box(2, 0, 3, 1)] as never).type).toBe('MultiPolygon')
  })
})
