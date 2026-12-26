import { describe, expect, it } from 'vitest'
import { lineData, mostSeries, pieData, splitBars, type LineChart, type PieChart } from './series-chart.js'
import { lineLayout, pieLayout, type LineLook } from './series-chart-layout.js'

const rows = (list: Record<string, unknown>[]) =>
  list.map((values, i) => ({ id: String(i + 1), values: values as Record<string, string | number | null> }))
const line: LineChart = {
  x: 'when',
  temporal: true,
  aggregation: 'sum',
  fields: ['n'],
  interval: null,
  align: 'start',
  trim: false,
}
const visits = rows([
  { when: '1997-01-01', town: 'A', n: 1 }, { when: '1998-01-01', town: 'A', n: 2 }, { when: '2000-01-01', town: 'A', n: 4 },
  { when: '1997-01-01', town: 'B', n: 10 }, { when: '1998-06-01', town: 'B', n: null }, { when: null, town: 'B', n: 7 },
]) // prettier-ignore

describe('lineData', () => {
  it('puts dates together by an interval, with a place for a gap', () => {
    const data = lineData({ ...line, interval: { value: 1, unit: 'Years' } }, visits)
    expect(data.groups.map((g) => [g.label, g.values[0]])).toEqual([['1997', 11], ['1998', 2], ['1999', null], ['2000', 4]]) // prettier-ignore
    expect(data).toMatchObject({ uncategorised: 1, empty: 1, records: 6 })
    // The last year reaches past the data.
    expect(lineData({ ...line, interval: { value: 1, unit: 'Years' }, trim: true }, visits).groups.at(-1)!.label).toBe(
      '1999',
    )
  })
  it('gives each value of the split a line with its own records', () => {
    const data = lineData({ ...line, split: 'town', interval: { value: 1, unit: 'Years' } }, visits)
    expect(data.series).toEqual(['A', 'B'])
    expect(data.groups.map((g) => g.values)).toEqual([[1, 10], [2, null], [null, null], [4, null]]) // prettier-ignore
    expect(data.cells[0]).toEqual([['1'], ['4']])
  })
  it('counts back from the last time', () => {
    const data = lineData({ ...line, align: 'end', interval: { value: 1, unit: 'Years' } }, visits)
    // (1999, 2000], (1998, 1999], (1997, 1998], (1996, 1997]
    expect(data.groups.map((g) => [g.label, g.values[0]])).toEqual([['1997', 11], ['1998', 2], ['1999', null], ['2000', 4]]) // prettier-ignore
  })
  it('finds an interval that suits the times, and refuses one with too many places', () => {
    expect(lineData(line, visits).interval).toEqual({ value: 1, unit: 'Months' })
    const data = lineData({ ...line, interval: { value: 1, unit: 'Seconds' } }, visits)
    expect(data.crowded).toBe(true)
    expect(data.groups.length).toBeLessThan(80)
  })
  it('keeps numbers in order, each once or record by record', () => {
    const far = rows([{ km: 3, n: 1 }, { km: 1, n: 5 }, { km: 3, n: 3 }]) // prettier-ignore
    const numbers = { ...line, x: 'km', temporal: false }
    expect(lineData({ ...numbers, aggregation: 'mean' }, far).groups.map((g) => [g.label, g.values[0]])).toEqual([['1', 5], ['3', 2]]) // prettier-ignore
    expect(lineData({ ...numbers, aggregation: 'none' }, far).groups).toHaveLength(3)
    expect(lineData({ ...numbers, aggregation: 'count', fields: [] }, far).groups.map((g) => g.values[0])).toEqual([
      1, 2,
    ])
  })
  it('stops at the most series, and says how many are left out', () => {
    const many = rows(
      Array.from({ length: 60 }, (_, i) => ({ when: '2001', town: 'T' + String(i).padStart(2, '0'), n: 1 })),
    )
    expect(lineData({ ...line, split: 'town' }, many)).toMatchObject({ lost: 60 - mostSeries })
  })
})
it('splits bars side by side', () => {
  const chart = { type: 'bar', category: 'town', aggregation: 'count', fields: [], bins: null, nulls: false, sort: 'x-asc', interval: null, minimum: null, maximum: null } as const // prettier-ignore
  const data = splitBars(chart, 'kind', rows([{ town: 'A', kind: 'x' }, { town: 'A', kind: 'y' }, { town: 'A', kind: 'x' }, { town: 'B', kind: 'y' }])) // prettier-ignore
  expect(data.series).toEqual(['x', 'y'])
  expect(data.groups.map((g) => g.values)).toEqual([[2, 1], [null, 1]]) // prettier-ignore
  expect(data.cells).toEqual([[['1', '3'], ['2']], [[], ['4']]]) // prettier-ignore
})
describe('pieData', () => {
  const pie: PieChart = { category: 'kind', fields: [], nulls: false, threshold: 0, sort: 'value-ccw' }
  const kinds = rows([...'aaaaaabbbc'].map((kind, i) => ({ kind, n: i, m: 1 })))
  it('gives each value its share, the largest first', () => {
    expect(pieData(pie, kinds).slices.map((s) => [s.label, s.value, s.share])).toEqual([['a', 6, 0.6], ['b', 3, 0.3], ['c', 1, 0.1]]) // prettier-ignore
    expect(pieData({ ...pie, fields: ['n'] }, kinds).slices.map((s) => [s.label, s.value])).toEqual([['b', 21], ['a', 15], ['c', 9]]) // prettier-ignore
    expect(pieData({ ...pie, category: '', fields: ['n', 'm'] }, kinds).slices.map((s) => [s.label, s.value])).toEqual([['n', 45], ['m', 10]]) // prettier-ignore
  })
  it('puts small slices together, but not one alone', () => {
    expect(pieData({ ...pie, threshold: 20 }, kinds).slices.map((s) => s.label)).toEqual(['a', 'b', 'c'])
    expect(pieData({ ...pie, threshold: 35 }, kinds).slices.map((s) => [s.label, s.share, s.of])).toEqual([['a', 0.6, undefined], ['Other', 0.4, ['b', 'c']]]) // prettier-ignore
  })
  it('keeps the whole when there are more values than bars', () => {
    const data = pieData(pie, rows(Array.from({ length: 130 }, (_, i) => ({ kind: 'k' + i }))))
    expect(data.whole).toBe(130)
    expect(data.slices.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1)
    expect(data.slices.flatMap(({ ids }) => ids)).toHaveLength(130)
  })
  it('leaves out sums that are not above 0', () => {
    expect(pieData({ ...pie, fields: ['n'] }, rows([{ kind: 'a', n: -2 }, { kind: 'b', n: 2 }]))).toMatchObject({ whole: 2, negative: 1 }) // prettier-ignore
  })
})
describe('layouts', () => {
  const look: LineLook = {
    text: String,
    minimum: null,
    maximum: null,
    interval: null,
    empty: 'connect',
    hidden: new Set(),
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
  }
  const measure = (text: string) => text.length * 6
  const data = lineData({ ...line, interval: { value: 1, unit: 'Years' } }, visits)
  const strokes = (empty: LineLook['empty']) =>
    lineLayout(data, { ...look, empty }, 400, 200, measure).lines[0].path.match(/M/g)!.length
  it('joins, breaks or drops a line where there are no records', () => {
    expect([strokes('connect'), strokes('break'), strokes('zero')]).toEqual([1, 2, 1])
    expect(lineLayout(data, { ...look, empty: 'zero' }, 400, 200, measure).lines[0].points).toHaveLength(4)
  })
  it('names whole years, and leaves hidden lines out of the scale', () => {
    const { xTicks, plot } = lineLayout(data, look, 400, 200, measure)
    expect(xTicks.map(({ text }) => text)).toEqual(['1997', '1998', '1999', '2000'])
    expect(xTicks[0].at).toBeCloseTo(plot.x)
    const split = lineData({ ...line, split: 'town', interval: { value: 1, unit: 'Years' } }, visits)
    const top = (hidden: number[]) =>
      Number(lineLayout(split, { ...look, hidden: new Set(hidden) }, 400, 200, measure).yTicks.at(-1)!.text)
    expect([top([]), top([1])]).toEqual([10, 4])
  })
  it('draws slices from the top, counterclockwise first', () => {
    const slices = [{ key: 'a', label: 'a', ids: [], value: 1, share: 0.25 }, { key: 'b', label: 'b', ids: [], value: 3, share: 0.75 }] // prettier-ignore
    const [a, b] = pieLayout(slices, { x: 100, y: 100 }, 50)
    expect([a.right, b.right]).toEqual([false, true])
    expect(pieLayout(slices, { x: 100, y: 100 }, 50, { clockwise: true })[0].right).toBe(true)
    expect(pieLayout([{ ...slices[0], share: 1 }], { x: 0, y: 0 }, 50)[0].path).toContain(' 1 0 ')
  })
})
