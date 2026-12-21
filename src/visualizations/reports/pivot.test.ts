import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PivotEditor } from './PivotEditor.js'
import { pivotReport, validatePivotSpec, pivotLimits, type PivotSpec, type PivotAggregation } from './pivot.js'
import { placeField } from './pivotEdit.js'
import type { ReportField, ReportRow } from './types.js'

const fields: ReportField[] = [
  { key: 'region', label: 'Region', type: 'string' },
  { key: 'year', label: 'Year', type: 'number', additive: false },
  { key: 'member', label: 'Member', type: 'boolean' },
  { key: 'cost', label: 'Cost', type: 'number', additive: true },
  { key: 'rate', label: 'Rate', type: 'number', additive: false },
]
const spec: PivotSpec = { rows: ['year'], columns: ['region'], measure: 'cost', aggregation: 'sum' }
const data: ReportRow[] = [
  { year: 2, region: 'B', member: true, cost: 0 },
  { year: 10, region: 'B', member: false, cost: null },
  { year: 2, region: 'A', member: true, cost: 30 },
  { year: 2, region: 'A', member: true, cost: 60 },
]
const simple = (aggregation: PivotAggregation, values: (number | null)[]) =>
  pivotReport(
    values.map((cost) => ({ cost })),
    fields,
    { ...spec, aggregation, rows: [], columns: [] },
  ).cells[0][0]

describe('pivot reports', () => {
  it('keeps observed zero, missing measurements, and unobserved combinations distinct', () => {
    const result = pivotReport(data, fields, spec)
    expect(result.rows.map((item) => item.label)).toEqual(['2', '10'])
    expect(result.columns.map((item) => item.label)).toEqual(['A', 'B'])
    expect(result.cells).toEqual([
      [
        { value: 90, indices: [2, 3] },
        { value: 0, indices: [0] },
      ],
      [
        { value: null, indices: [] },
        { value: null, indices: [1] },
      ],
    ])
    expect(pivotReport([], fields, spec)).toEqual({ rows: [], columns: [], cells: [] })
  })
  it('counts present values, including false and numeric zero', () => {
    const report = pivotReport(data, fields, { ...spec, measure: 'member', aggregation: 'count' })
    expect(report.cells[1][1].value).toBe(1)
    expect(simple('count', [null, null, 0]).value).toBe(1)
    expect(simple('count', [null]).value).toBe(0)
    expect(simple('sum', [null]).value).toBeNull()
  })
  it('allows a single observation per cell only', () => {
    expect(simple('single', [0]).value).toBe(0)
    expect(() => simple('single', [0, null])).toThrow(/multiple records/)
    expect(() => simple('single', [12, 12])).toThrow(/multiple records/)
  })
  it('computes all statistics on present values without changing source order', () => {
    const values = [8, null, 4, 2, 3]
    const results: Partial<Record<PivotAggregation, number>> = {
      mean: 4.25,
      min: 2,
      max: 8,
      median: 3.5,
      count: 4,
      sum: 17,
      variance: 20.75 / 3,
      stddev: Math.sqrt(20.75 / 3),
    }
    for (const [key, expected] of Object.entries(results)) {
      const cell = simple(key as PivotAggregation, values)
      expect(cell.value).toBeCloseTo(expected)
      expect(cell.indices).toEqual([0, 1, 2, 3, 4])
    }
    expect(simple('median', [10, null, 3, 5]).value).toBe(5)
    expect(simple('stddev', [8, null]).value).toBeNull()
    expect(simple('variance', [1e10, 1e10 + 2]).value).toBe(2)
    expect(() => simple('sum', [Number.MAX_VALUE, Number.MAX_VALUE])).toThrow(/numeric range/)
  })
  it('recomputes crossed nested subtotals from original rows, including unequal-sized groups', () => {
    const pivot = pivotReport([...data, { year: 2, region: 'A', member: false, cost: 0 }], fields, {
      rows: ['year', 'member'],
      columns: ['region', 'cost'],
      measure: 'cost',
      aggregation: 'mean',
      subtotals: true,
    })
    expect(pivot.rows.map((axis) => axis.label)).toEqual([
      '2 / false',
      '2 / true',
      '2 · subtotal',
      '10 / false',
      '10 · subtotal',
    ])
    expect(pivot.columns.map((axis) => axis.label)).toEqual([
      'A / 0',
      'A / 30',
      'A / 60',
      'A · subtotal',
      'B / 0',
      'B / (Missing)',
      'B · subtotal',
    ])
    expect(pivot.cells[2][3]).toEqual({ value: 30, indices: [2, 3, 4] })
    expect(pivot.rows[2]).toMatchObject({ values: [2], subtotal: true })
    expect(pivot.cells[4][6]).toEqual({ value: null, indices: [1] })
  })
  it('keeps groups distinct when a string contains a separator or a missing-value label', () => {
    const result = pivotReport(
      [
        { a: 'A / B', b: 'C' },
        { a: 'A', b: 'B / C' },
        { a: null, b: 'C' },
        { a: '(Missing)', b: 'C' },
      ],
      ['a', 'b'].map((key) => ({ key, label: key, type: 'string' })),
      { rows: ['a', 'b'], columns: [], measure: 'b', aggregation: 'count' },
    )
    expect(result.rows).toHaveLength(4)
    expect(new Set(result.rows.map((entry) => entry.label)).size).toBe(4)
    expect(result.cells.map(([cell]) => cell.value)).toEqual([1, 1, 1, 1])
  })
  it('rejects unavailable fields, unsafe aggregation and invalid record types', () => {
    const invalid = [
      null,
      {},
      { ...spec, measure: 'missing' },
      { ...spec, measure: 'rate' },
      { ...spec, measure: 'member' },
      { ...spec, columns: ['year'] },
      { ...spec, rows: ['absent'] },
      { ...spec, rows: 'year' },
      { ...spec, subtotals: 'yes' },
      { ...spec, aggregation: 'toString' },
      { ...spec, aggregation: 'single', subtotals: true },
    ]
    for (const bad of invalid) expect(() => validatePivotSpec(fields, bad)).toThrow()
    expect(() => validatePivotSpec([...fields, fields[0]], spec)).toThrow(/unique/)
    expect(() => pivotReport([{ cost: Infinity }], fields, spec)).toThrow(/Cost/)
    expect(() => pivotReport([{ cost: '0' }], fields, spec)).toThrow(/Cost/)
    expect(() => pivotReport([{ region: 2 }], fields, spec)).toThrow(/Region/)
  })
  it('limits pivot dimensions before building a large rectangular output', () => {
    expect(() => pivotReport([], fields, { ...spec, rows: fields.map((f) => f.key) })).toThrow(/levels/)
    expect(() => pivotReport(Array(pivotLimits.records + 1).fill({}), fields, spec)).toThrow(/records/)
    expect(() =>
      pivotReport(
        Array.from({ length: pivotLimits.columns + 1 }, (_, i) => ({ region: String(i) })),
        fields,
        spec,
      ),
    ).toThrow(/groups/)
    expect(() =>
      pivotReport(
        Array.from({ length: 201 }, (_, year) => ({ year, region: String(year % 100) })),
        fields,
        spec,
      ),
    ).toThrow(/cells/)
  })
})

describe('pivot field editor', () => {
  it('moves and reorders fields without changing the source layout', () => {
    const nested = placeField(spec, fields[2], 'rows')
    expect(nested.rows).toEqual(['year', 'member'])
    const first = placeField(nested, fields[2], 'rows', 0)
    expect(first.rows).toEqual(['member', 'year'])
    const moved = placeField(first, fields[2], 'columns')
    expect(moved.columns).toEqual(['region', 'member'])
    expect(moved.rows).toEqual(['year'])
    expect(placeField({ ...moved, subtotals: true }, fields[2], 'remove')).toEqual({ ...spec, subtotals: false })
    expect(spec.rows).toEqual(['year'])
    expect(spec.columns).toEqual(['region'])
  })
  it('switches to a compatible statistic for a new measure', () => {
    expect(placeField(spec, fields[4], 'measure').aggregation).toBe('single')
    expect(placeField(spec, fields[2], 'measure').aggregation).toBe('count')
    expect(placeField(spec, fields[3], 'measure').aggregation).toBe('sum')
  })
  it('offers named alternatives for placement and a way to recover a stale layout', () => {
    const render = (value: PivotSpec) =>
      renderToStaticMarkup(createElement(PivotEditor, { fields, value, onChange: () => {} }))
    const markup = render({ ...spec, rows: ['year', 'member'] })
    expect(markup).toContain('aria-label="Available fields"')
    expect(markup).toContain('aria-label="Move Member up"')
    expect(markup).toContain('aria-label="Remove Year from rows"')
    expect(markup).toContain('Subtotals for nested groups')
    expect(render({ ...spec, measure: 'missing' })).toContain('Reset pivot fields')
    expect(render({ ...spec, measure: 'rate', aggregation: 'single' })).not.toContain('value="sum"')
  })
})

it('orders named categories ahead of other values and keeps their measures attached', () => {
  const r = pivotReport(
    [...data, { year: 2, region: 'C', cost: 5 }],
    fields.map((f) => (f.key === 'region' ? { ...f, categories: ['B', 'C'] } : f)),
    spec,
  )
  expect(r.columns.map((c) => c.label)).toEqual(['B', 'C', 'A'])
  expect(r.cells[0].map((c) => c.value)).toEqual([0, 5, 90])
})
