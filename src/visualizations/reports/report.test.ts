import { describe, it, expect } from 'vitest'
import { defaultReportRecipe, runReport, reportDistribution, reportChartIssue } from './report.js'
import type { ReportDataset } from './types.js'

const source: ReportDataset = {
  id: 'inventory',
  label: 'Inventory',
  fields: [
    { key: 'Year', type: 'number', label: 'Year' },
    { key: 'Group', type: 'string', label: 'Region' },
    { key: 'Level', type: 'number', label: 'Level', unit: 'm', decimals: 1, additive: false },
  ],
  rows: [null, 4, 2, 0, 6, 20].map((Level, i) => ({ Group: 'North', Year: i === 5 ? 2035 : 2034, Level })),
  pivot: { rows: ['Year'], columns: ['Group'], measure: 'Level', aggregation: 'mean' },
}
const recipe = defaultReportRecipe(source)
describe('report definitions', () => {
  it('uses the same filtered records for the pivot, drill through and quartiles', () => {
    const r = runReport(source, { ...recipe, query: 'Year < 2035', chart: 'box' })
    expect(r.rows).toHaveLength(5)
    const cell = r.pivot.cells[0][0]
    expect(cell).toEqual({ indices: [0, 1, 2, 3, 4], value: 3 })
    expect(reportDistribution(r, cell)).toEqual({ min: 0, q1: 1.5, median: 3, q3: 4.5, max: 6, n: 4 })
    expect(r.format(cell.value)).toBe('3.0 m')
    expect(r.format(null)).toBe('—')
    expect(r.format(0)).toBe('0.0 m')
    expect(reportChartIssue(r)).toBeUndefined()
  })
  it('preserves a query and grouping on a different snapshot without carrying its data', () => {
    const saved = JSON.parse(JSON.stringify({ ...recipe, query: 'Year >= 2035', decimals: 3 }))
    expect(saved).not.toHaveProperty('rows')
    const r = runReport({ ...source, rows: [{ Group: 'South', Year: 2036, Level: 12 }] }, saved)
    expect(r.pivot.columns[0].label).toBe('South')
    expect(r.format(r.pivot.cells[0][0].value)).toBe('12.000 m')
  })
  it('validates the recipe against current fields and flags misleading stacks', () => {
    expect(() => runReport(source, { ...recipe, version: 2 } as never)).toThrow()
    expect(() => runReport(source, { ...recipe, decimals: -1 })).toThrow()
    expect(() => runReport(source, { ...recipe, dataset: 'other' })).toThrow()
    expect(() => runReport(source, { ...recipe, pivot: { ...recipe.pivot, measure: 'other' } })).toThrow()
    expect(reportChartIssue(runReport(source, { ...recipe, chart: 'stacked' }))).toMatch(/disjoint/)
    expect(runReport(source, { ...recipe, query: 'Year = 2000' }).rows).toHaveLength(0)
  })
})
