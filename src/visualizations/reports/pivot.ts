import type { ReportField, ReportRow } from './types.js'

export const pivotAggregations = {
  single: 'Single observation',
  sum: 'Sum',
  count: 'Count present',
  mean: 'Average',
  min: 'Minimum',
  max: 'Maximum',
  median: 'Median',
  stddev: 'Sample standard deviation',
  variance: 'Sample variance',
} as const

export type PivotAggregation = keyof typeof pivotAggregations
export type PivotSpec = {
  rows: string[]
  columns: string[]
  measure: string
  aggregation: PivotAggregation
  /** Recompute each parent from its underlying records. No grand totals. */
  subtotals?: boolean
}
export type PivotAxis = {
  label: string
  values: (string | number | boolean | null)[]
  subtotal: boolean
}
export type PivotCell = {
  value: number | null
  /** Zero-based positions in the supplied rows, including missing observations. */
  indices: number[]
}
export type PivotResult = {
  rows: PivotAxis[]
  columns: PivotAxis[]
  cells: PivotCell[][]
}

export const pivotLimits = { levels: 4, rows: 2000, columns: 128, cells: 20000, records: 100000 } as const

export function allowedAggregations(field: ReportField): PivotAggregation[] {
  if (field.type !== 'number') return ['count']
  return (Object.keys(pivotAggregations) as PivotAggregation[]).filter(
    (key) => key !== 'sum' || field.additive !== false,
  )
}

/** Also usable before loading a saved configuration against a different schema. */
export function validatePivotSpec(fields: readonly ReportField[], spec: unknown): asserts spec is PivotSpec {
  if (!spec || typeof spec !== 'object') throw Error('Choose a pivot layout.')
  const catalog = new Map(fields.map((field) => [field.key, field]))
  if (catalog.size !== fields.length) throw Error('Each report field needs a unique key.')
  const { rows, columns, measure, aggregation, subtotals } = spec as PivotSpec
  const field = catalog.get(measure)
  if (!field) throw Error('Choose a value field from this table.')
  if (!allowedAggregations(field).includes(aggregation))
    throw Error(aggregation === 'sum' ? 'This field cannot be summed.' : 'Choose a supported statistic for this field.')
  if (!Array.isArray(rows) || !Array.isArray(columns)) throw Error('Choose the row and column fields.')
  if (rows.length > pivotLimits.levels || columns.length > pivotLimits.levels)
    throw Error(`Use at most ${pivotLimits.levels} levels per axis.`)
  const keys = [...rows, ...columns]
  if (keys.some((key) => !catalog.has(key))) throw Error('A grouping field is unavailable in this table.')
  if (new Set(keys).size !== keys.length) throw Error('Use each grouping field once across rows and columns.')
  if (subtotals !== undefined && typeof subtotals !== 'boolean') throw Error('Choose whether to include subtotals.')
  if (subtotals && aggregation === 'single') throw Error('Choose a statistic to calculate subtotals.')
}

function read(row: ReportRow, field: ReportField) {
  const v = Object.prototype.hasOwnProperty.call(row, field.key) ? row[field.key] : null
  if (v == null) return null
  if (typeof v !== field.type || (typeof v === 'number' && !Number.isFinite(v)))
    throw Error(`Check the values in ${field.label}. Expected ${field.type} or a missing value.`)
  return v
}

const collator = new Intl.Collator('en', { numeric: true })

function compare(a: PivotAxis, b: PivotAxis, ranks: (Map<string, number> | undefined)[]) {
  for (let i = 0; i < Math.min(a.values.length, b.values.length); i++) {
    const left = a.values[i]
    const right = b.values[i]
    if (left === right) continue
    if (left == null) return 1
    if (right == null) return -1
    if (typeof left === 'string' && typeof right === 'string') {
      const order = ranks[i]
      if (order) {
        const diff = (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER)
        if (diff) return diff
      }
      return collator.compare(left, right) || (left < right ? -1 : 1)
    }
    return Number(left) - Number(right)
  }
  // A shorter matching prefix is the subtotal that follows its children.
  return b.values.length - a.values.length
}

// A literal '(Missing)' or 'North / East' needs to read differently from a missing key or two levels.
function axisLabel(value: ReportRow[string]) {
  if (value == null) return '(Missing)'
  if (value === '') return '(Blank)'
  if (
    typeof value === 'string' &&
    (value.includes(' / ') ||
      value.endsWith(' · subtotal') ||
      value === '(Missing)' ||
      value === '(Blank)' ||
      value.startsWith('"'))
  )
    return JSON.stringify(value)
  return String(value)
}

function axisGroups(fields: ReportField[], subtotals: boolean, limit: number) {
  const groups = new Map<string, PivotAxis>()
  const ranks = fields.map((f) => (f.categories ? new Map(f.categories.map((v, i) => [v, i])) : undefined))
  return {
    size: () => groups.size,
    sorted: () => Array.from(groups.values()).sort((a, b) => compare(a, b, ranks)),
    forRow(row: ReportRow) {
      const values = fields.map((field) => read(row, field))
      const memberships: PivotAxis[] = []
      do {
        // Keep typed tuples separate even when a label contains the display separator.
        const id = JSON.stringify(values)
        let axis = groups.get(id)
        if (!axis) {
          if (groups.size >= limit)
            throw Error(`More than ${limit} groups on one axis. Filter or group by fewer fields.`)
          const subtotal = values.length < fields.length
          const labels = values.map(axisLabel)
          const label = labels.join(' / ') || 'All'
          axis = { values: [...values], label: subtotal ? label + ' · subtotal' : label, subtotal }
          groups.set(id, axis)
        }
        memberships.push(axis)
        values.pop()
      } while (subtotals && values.length)
      return memberships
    },
  }
}

function summarize(indices: number[], observations: ReportRow[string][], aggregation: PivotAggregation) {
  if (indices.length === 0) return null
  if (aggregation === 'single' && indices.length !== 1)
    throw Error('A cell has multiple records. Add a grouping field, filter the data or choose a statistic.')
  const present = indices.map((index) => observations[index]).filter((v) => v != null)
  if (aggregation === 'count') return present.length
  if (!present.length) return null
  // Only numeric fields can reach these operations, checked at the schema and row boundaries.
  const values = present as number[]
  switch (aggregation) {
    case 'single':
      return values[0]
    case 'min':
      return values.reduce((a, b) => Math.min(a, b))
    case 'max':
      return values.reduce((a, b) => Math.max(a, b))
    case 'sum':
      return values.reduce((a, b) => a + b, 0)
    case 'median': {
      values.sort((a, b) => a - b)
      const middle = Math.floor(values.length / 2)
      return values.length % 2 ? values[middle] : values[middle - 1] / 2 + values[middle] / 2
    }
    case 'mean':
    case 'stddev':
    case 'variance': {
      let mean = 0
      let squares = 0
      for (let i = 0; i < values.length; i++) {
        const delta = values[i] - mean
        mean += delta / (i + 1)
        squares += delta * (values[i] - mean)
      }
      if (aggregation === 'mean') return mean
      if (values.length < 2) return null
      const variance = squares / (values.length - 1)
      return aggregation === 'stddev' ? Math.sqrt(variance) : variance
    }
  }
}

/** Pivot one stable selection. Empty cells and missing numeric results stay null. */
export function pivotReport(rows: readonly ReportRow[], fields: readonly ReportField[], spec: PivotSpec): PivotResult {
  validatePivotSpec(fields, spec)
  if (rows.length > pivotLimits.records)
    throw Error(`Filter to ${pivotLimits.records} or fewer records before pivoting.`)
  const catalog = new Map(fields.map((field) => [field.key, field]))
  const measure = catalog.get(spec.measure)!
  const makeAxis = (key: 'rows' | 'columns') =>
    axisGroups(
      spec[key].map((name) => catalog.get(name)!),
      !!spec.subtotals,
      pivotLimits[key],
    )
  const rowAxis = makeAxis('rows')
  const columnAxis = makeAxis('columns')
  const groups = new Map<PivotAxis, Map<PivotAxis, number[]>>()
  const observations = rows.map((row, index) => {
    const columns = columnAxis.forRow(row)
    const memberships = rowAxis.forRow(row)
    if (rowAxis.size() * columnAxis.size() > pivotLimits.cells)
      throw Error(`The pivot exceeds ${pivotLimits.cells} cells. Filter the data or remove a grouping field.`)
    for (const r of memberships) {
      let byColumn = groups.get(r)
      if (!byColumn) {
        byColumn = new Map()
        groups.set(r, byColumn)
      }
      for (const col of columns) {
        const indices = byColumn.get(col)
        if (indices) indices.push(index)
        else byColumn.set(col, [index])
      }
    }
    return read(row, measure)
  })
  const rowGroups = rowAxis.sorted()
  const columns = columnAxis.sorted()
  const cells = rowGroups.map((r) => {
    const byColumn = groups.get(r)!
    return columns.map((col) => {
      const indices = byColumn.get(col) ?? []
      const value = summarize(indices, observations, spec.aggregation)
      if (value !== null && !Number.isFinite(value)) throw Error('The selected statistic exceeds the numeric range.')
      return { value, indices }
    })
  })
  return { rows: rowGroups, columns, cells }
}
