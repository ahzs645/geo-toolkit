import { pivotReport, validatePivotSpec, type PivotCell, type PivotResult, type PivotSpec } from './pivot.js'
import { compileReportQuery } from './query.js'
import type { ReportChartKind, ReportDataset, ReportField, ReportRow } from './types.js'

export const reportChartKinds = {
  bars: 'Grouped bars',
  stacked: 'Stacked bars',
  lines: 'Lines',
  box: 'Box and whisker',
  matrix: 'Matrix',
  none: 'Table only',
} as const

/** A portable definition. Never contains a copy of the selected data. */
export type ReportRecipe = {
  version: 1
  dataset: string
  query: string
  pivot: PivotSpec
  chart: ReportChartKind
  layout: 'chart-first' | 'table-first' | 'chart-only'
  note: string
  decimals?: number
}

export type ReportResult = {
  dataset: ReportDataset
  recipe: ReportRecipe
  rows: readonly ReportRow[]
  pivot: PivotResult
  measure: ReportField
  rowHeading: string
  columnHeading: string
  format: (value: number | null) => string
}

export function defaultReportRecipe(dataset: ReportDataset): ReportRecipe {
  return {
    version: 1,
    dataset: dataset.id,
    query: '',
    pivot: dataset.pivot,
    chart: dataset.chart ?? 'bars',
    layout: 'chart-first',
    note: '',
  }
}

export function validateReportRecipe(dataset: ReportDataset, value: unknown): asserts value is ReportRecipe {
  if (!value || typeof value !== 'object') throw Error('Choose a report definition.')
  const r = value as ReportRecipe
  if (r.version !== 1 || r.dataset !== dataset.id) throw Error('This report belongs to a different table or version.')
  if (typeof r.query !== 'string' || r.query.length > 4096 || typeof r.note !== 'string' || r.note.length > 1000)
    throw Error('Check the expression and report note.')
  if (
    typeof r.chart !== 'string' ||
    !Object.prototype.hasOwnProperty.call(reportChartKinds, r.chart) ||
    !['chart-first', 'table-first', 'chart-only'].includes(r.layout)
  )
    throw Error('Choose an available report layout.')
  if (r.decimals !== undefined && (!Number.isInteger(r.decimals) || r.decimals < 0 || r.decimals > 8))
    throw Error('Choose 0 to 8 decimal places.')
  validatePivotSpec(dataset.fields, r.pivot)
}

/** All indices, including drill-through and box plots, address the filtered rows of this result. */
export function runReport(dataset: ReportDataset, recipe: ReportRecipe): ReportResult {
  validateReportRecipe(dataset, recipe)
  const { fields } = dataset
  const match = compileReportQuery(recipe.query, fields)
  const rows = dataset.rows.filter(match)
  const pivot = pivotReport(rows, fields, recipe.pivot)
  const field = (key: string) => fields.find((f) => f.key === key)!
  const { measure: key, aggregation } = recipe.pivot
  const source = field(key)
  const unit =
    aggregation === 'count' ? undefined : aggregation === 'variance' && source.unit ? source.unit + '²' : source.unit
  const decimals = recipe.decimals ?? (aggregation === 'count' ? 0 : (source.decimals ?? 2))
  const measure = { ...source, unit, decimals }
  const formatter = new Intl.NumberFormat('en-CA', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  const currency = unit === 'CAD' || unit === '$'
  const format = (n: number | null) =>
    n == null
      ? '—'
      : (currency ? '$' : '') + formatter.format(n) + (unit && !currency ? (unit === '%' ? '' : ' ') + unit : '')
  const heading = (keys: string[]) => keys.map((k) => field(k).label).join(' / ')
  return {
    dataset,
    recipe,
    rows,
    pivot,
    measure,
    format,
    rowHeading: heading(recipe.pivot.rows) || 'Group',
    columnHeading: heading(recipe.pivot.columns),
  }
}

/** Linearly interpolated quartiles, whiskers at observed min and max. */
export function reportDistribution(result: ReportResult, cell: PivotCell) {
  const values = cell.indices
    .map((i) => result.rows[i][result.measure.key])
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b)
  if (!values.length) return null
  function quantile(p: number) {
    const pos = (values.length - 1) * p,
      a = Math.floor(pos),
      b = Math.ceil(pos)
    return values[a] + (values[b] - values[a]) * (pos - a)
  }
  return {
    min: values[0],
    q1: quantile(0.25),
    median: quantile(0.5),
    q3: quantile(0.75),
    max: values[values.length - 1],
    n: values.length,
  }
}

export function reportChartIssue(result: ReportResult) {
  const { recipe, pivot, measure } = result
  if (recipe.chart === 'none') return
  if (recipe.chart === 'box' && (measure.type !== 'number' || ['count', 'variance'].includes(recipe.pivot.aggregation)))
    return 'Choose a numeric measure and a statistic in the original units for a box plot.'
  const partition =
    recipe.pivot.aggregation === 'single' &&
    recipe.pivot.measure === result.dataset.pivot.measure &&
    recipe.pivot.columns.length === 1 &&
    recipe.pivot.columns[0] === result.dataset.stackBy
  if (
    recipe.chart === 'stacked' &&
    !partition &&
    ((measure.additive === false && recipe.pivot.aggregation !== 'count') ||
      !['sum', 'count', 'single'].includes(recipe.pivot.aggregation))
  )
    return 'Stack disjoint quantities only. Choose grouped bars for this measure.'
  const rows = pivot.rows.filter((r) => !r.subtotal).length,
    cols = pivot.columns.filter((r) => !r.subtotal).length
  if (rows > 60 || cols > 10 || rows * cols > 240)
    return 'Choose Table only or filter to 60 groups, 10 series and 240 marks or fewer.'
}
