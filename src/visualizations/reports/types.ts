import type { PivotSpec } from './pivot.js'

export type ReportField = {
  key: string
  label: string
  type: 'number' | 'string' | 'boolean'
  unit?: string
  decimals?: number
  additive?: boolean
  /** Desired order for named categories. Unlisted values follow in natural order. */
  categories?: readonly string[]
}

export type ReportRow = Readonly<Record<string, string | number | boolean | null>>
export type ReportChartKind = 'bars' | 'stacked' | 'lines' | 'box' | 'matrix' | 'none'
export type ReportDataset = {
  id: string
  label: string
  description?: string
  fields: readonly ReportField[]
  rows: readonly ReportRow[]
  pivot: PivotSpec
  chart?: ReportChartKind
  /** Single-observation values form disjoint parts along this column dimension only. */
  stackBy?: string
}
