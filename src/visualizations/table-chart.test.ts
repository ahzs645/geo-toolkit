import { expect, it } from 'vitest'
import type { TableRow, Value } from '../calculations/table-rows.js'
import { layoutOf, leastSize, type TableChartLook } from './table-chart-layout.js'
import { aggregate, chartData, cut, formatNumber, mostGroups, plain, scaleOf, shareOf } from './table-chart.js'

const plainChart: TableChartLook = {
  type: 'bar',
  category: '',
  aggregation: 'none',
  fields: [],
  bins: null,
  nulls: false,
  sort: 'x-asc',
  interval: null,
  minimum: null,
  maximum: null,
  labels: false,
  labelLimit: 11,
  orientation: 'auto',
  format: { category: 'none', decimals: 2, thousands: false },
  rotated: false,
  titles: { chart: 'Stands', x: 'KIND', y: 'HA' },
}
const rows = (...values: Record<string, Value>[]): TableRow[] =>
  values.map((v, i) => ({ id: String(i + 1), values: v }))
/** Two kinds and a record without one; an empty and a negative number. */
const stands = rows(
  { KIND: 'pine', HA: 1.1, NET: -4 },
  { KIND: 'Spruce', HA: 2.5, NET: 3 },
  { KIND: 'pine', HA: 2.2, NET: 6 },
  { KIND: null, HA: 10, NET: 1 },
  { KIND: 'Spruce', HA: null, NET: 2 },
  { KIND: 'pine', HA: 3.3, NET: 1 },
)
const chart = (change: Partial<TableChartLook> = {}): TableChartLook => ({
  ...plainChart,
  category: 'KIND',
  aggregation: 'count',
  ...change,
})
const bars = (c: TableChartLook, from = stands) => chartData(c, from).groups.map((g) => [g.label, ...g.values])

it('Bars are counted, summed, averaged and ranged', () => {
  expect(bars(chart())).toEqual([
    ['pine', 3],
    ['Spruce', 2],
  ])
  // 1.1 + 2.2 + 3.3 is 6.6, without the 6.6000000000000005 of plain addition.
  expect(bars(chart({ aggregation: 'sum', fields: ['HA', 'NET'] }))).toEqual([
    ['pine', 6.6, 3],
    ['Spruce', 2.5, 5],
  ])
  expect(bars(chart({ aggregation: 'mean', fields: ['HA', 'NET'] }))).toEqual([
    ['pine', 2.2, 1],
    ['Spruce', 2.5, 2.5],
  ])
  expect(bars(chart({ aggregation: 'min', fields: ['NET'] }))).toEqual([
    ['pine', -4],
    ['Spruce', 2],
  ])
  expect(bars(chart({ aggregation: 'max', fields: ['NET'] }))).toEqual([
    ['pine', 6],
    ['Spruce', 3],
  ])
  expect(bars(chart({ aggregation: 'none', fields: ['NET'] }))).toEqual([
    ['pine', -4],
    ['pine', 6],
    ['pine', 1],
    ['Spruce', 3],
    ['Spruce', 2],
  ])
  expect([aggregate('sum', [null]), aggregate('mean', []), aggregate('count', [])]).toEqual([null, null, 0])
})

it('Empty categories and values are left out and counted, or given a bar', () => {
  const sum = chart({ aggregation: 'sum', fields: ['HA'] })
  expect(chartData(sum, stands)).toMatchObject({ records: 6, uncategorised: 1, empty: 1, total: 2 })
  expect(bars({ ...sum, nulls: true })).toEqual([
    ['<Null>', 10],
    ['pine', 6.6],
    ['Spruce', 2.5],
  ])
  expect(bars(sum, rows({ KIND: 'a', HA: null }, { KIND: '', HA: 0 }))).toEqual([
    ['(blank)', 0],
    ['a', null],
  ])
})

it('Bars are sorted by name or by value, numbers as numbers', () => {
  const by = (sort: TableChartLook['sort']) =>
    bars(chart({ aggregation: 'sum', fields: ['NET'], sort, nulls: true })).map(([name]) => name)
  expect(by('x-desc').slice(0, 2)).toEqual(['Spruce', 'pine'])
  expect(by('y-asc')).toEqual(['<Null>', 'pine', 'Spruce'])
  expect(by('y-desc')).toEqual(['Spruce', 'pine', '<Null>'])
  expect(bars(chart({ category: 'N' }), rows({ N: 10 }, { N: 9 }, { N: 100 })).map(([name]) => name)).toEqual([
    '9',
    '10',
    '100',
  ])
})

it('Only so many categories are drawn, and the rest are counted', () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ id: String(i), values: { KIND: i } }))
  const data = chartData(chart(), many)
  expect([data.total, data.groups.length, data.groups.at(-1)!.label]).toEqual([250, mostGroups, '99'])
})

it('A histogram puts every number in one bin, the highest in the last', () => {
  const values = rows(...[0, 1, 2, 2.5, 5, 7.5, 9, 10, null].map((HA) => ({ HA })))
  const c: TableChartLook = { ...plainChart, type: 'histogram', aggregation: 'count', fields: ['HA'], bins: 4 }
  const data = chartData(c, values)
  expect(data.groups.map((g) => [g.label, g.values[0]])).toEqual([
    ['0 – 2.5', 3],
    ['2.5 – 5', 1],
    ['5 – 7.5', 1],
    ['7.5 – 10', 3],
  ])
  expect(data.empty).toBe(1)
  expect(chartData(c, rows({ HA: 4 }, { HA: 4 })).groups.map((g) => [g.label, g.values[0]])).toEqual([['4', 2]])
  // Edges of thirds and tenths don't lose or double a record.
  const tenths = rows(...Array.from({ length: 11 }, (_, i) => ({ HA: i / 10 })))
  expect(chartData({ ...c, bins: 10 }, tenths).groups.map((g) => g.values[0])).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 2])
})

it('Selected records are shown as their share of a bar', () => {
  const byId = new Map(stands.map((row) => [row.id, row]))
  const pine = (c: TableChartLook, field: string, ...ids: string[]) =>
    shareOf(c, chartData(c, stands).groups[0], field, byId, new Set(ids))
  expect(pine(chart(), '', '1', '3')).toBe(2)
  expect(pine(chart(), '', '2')).toBeNull()
  expect(pine(chart(), '', '1', '3', '6')).toBe('all')
  expect(pine(chart({ aggregation: 'sum', fields: ['HA'] }), 'HA', '1', '3')).toBe(3.3)
  // -4 of -4 + 6 + 1 is no part of a bar of 3, and a mean has no parts at all.
  expect(pine(chart({ aggregation: 'sum', fields: ['NET'] }), 'NET', '1')).toBe('some')
  expect(pine(chart({ aggregation: 'mean', fields: ['HA'] }), 'HA', '1')).toBe('some')
})

it('The value axis has round steps, keeps 0 and takes the bounds and interval asked for', () => {
  const sum = chart({ aggregation: 'sum', fields: ['NET'] })
  const of = (change: Partial<TableChartLook>, ...values: number[]) => {
    const c = { ...sum, ...change }
    return scaleOf(c, chartData(c, rows(...values.map((NET, i) => ({ KIND: i, NET })))), 5)
  }
  expect(of({}, 0.3, 97)).toMatchObject({ from: 0, to: 97, ticks: [0, 20, 40, 60, 80] })
  expect(of({}, -7, 12)).toMatchObject({ from: -7, to: 12, ticks: [-5, 0, 5, 10] })
  expect(of({}, -7, -2)).toMatchObject({ from: -7, to: 0 })
  expect(of({}, 0, 0)).toMatchObject({ from: 0, to: 1 })
  expect(of({ minimum: -10, maximum: 30, interval: 15 }, 12)).toMatchObject({
    from: -10,
    to: 30,
    ticks: [0, 15, 30],
    crowded: false,
  })
  expect(of({ interval: 0.001 }, 12).crowded).toBe(true)
  // A count has no halves.
  expect(scaleOf(chart(), chartData(chart(), stands), 20).ticks).toEqual([0, 1, 2, 3])
})

it('Numbers and names are written as asked', () => {
  const format = (category: TableChartLook['format']['category'], decimals = 2, thousands = false) => ({
    category,
    decimals,
    thousands,
  })
  expect([72.482181234, 5, 0.000012345, -0.0000001 * 0].map(plain)).toEqual(['72.48218', '5', '0.0000123', '0'])
  expect(formatNumber(1234567.891, format('numeric'))).toBe('1234567.89')
  expect(formatNumber(-1234567.891, format('numeric', 1, true))).toBe('-1,234,567.9')
  expect(formatNumber(123.4567, format('numeric', 4, true))).toBe('123.4567')
  expect(formatNumber(1234, format('scientific', 1))).toBe('1.2e+3')
  expect(formatNumber(null, format('none'))).toBe('<Null>')
  expect([cut('Lodgepole pine', 11), cut('pine', 11)]).toEqual(['Lodgepole p…', 'pine'])
})

it('Bars, names and labels stay inside the drawing', () => {
  const measure = (text: string, size: number) => text.length * size * 0.6
  const names = rows(
    ...Array.from({ length: 40 }, (_, i) => ({
      KIND: 'A very long name of a forest type ' + i,
      HA: (i - 10) * 1000.12345,
      NET: i,
    })),
  )
  for (const rotated of [false, true])
    for (const orientation of ['auto', 'horizontal', 'diagonal', 'vertical'] as const)
      for (const fields of [['HA'], ['HA', 'NET']]) {
        const c = chart({ aggregation: 'sum', fields, labels: true, labelLimit: 60, rotated, orientation })
        const data = chartData(c, names)
        const least = leastSize(c, data)
        const [width, height] = [Math.max(700, least.width), Math.max(260, least.height)]
        const l = layoutOf(c, data, width, height, measure)
        expect(l.bars).toHaveLength(40 * fields.length)
        for (const { box, label } of l.bars) {
          expect(box.x).toBeGreaterThanOrEqual(l.plot.x - 0.01)
          expect(box.x + box.width).toBeLessThanOrEqual(l.plot.x + l.plot.width + 0.01)
          expect(box.y).toBeGreaterThanOrEqual(l.plot.y - 0.01)
          expect(box.y + box.height).toBeLessThanOrEqual(l.plot.y + l.plot.height + 0.01)
          if (label) expect(label.x > 0 && label.x < width && label.y > 0 && label.y < height).toBe(true)
        }
        expect(l.plot.height).toBeGreaterThan(60)
        const zero = rotated ? l.zero - l.plot.x : l.plot.y + l.plot.height - l.zero
        expect(zero / (rotated ? l.plot.width : l.plot.height)).toBeCloseTo(10 / 39, 3)
      }
})
