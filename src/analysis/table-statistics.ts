/** Statistics of a table's fields, for the whole table or for each set of case values, as ArcGIS's Summary Statistics. */
import { freeName } from './fields.js'
import type { JoinRow } from './attribute-join.js'

/** By the names the tool lists; those marked text also work on fields without numbers. */
export const tableStatistics = {
  SUM: { label: 'Sum' },
  MEAN: { label: 'Mean' },
  MIN: { label: 'Minimum', text: true },
  MAX: { label: 'Maximum', text: true },
  RANGE: { label: 'Range' },
  STD: { label: 'Standard deviation' },
  COUNT: { label: 'Count', text: true },
  FIRST: { label: 'First', text: true },
  LAST: { label: 'Last', text: true },
  MEDIAN: { label: 'Median' },
  VARIANCE: { label: 'Variance' },
  UNIQUE: { label: 'Unique', text: true },
  CONCATENATE: { label: 'Concatenate', text: true },
  MODE: { label: 'Mode', text: true },
} as const
export type TableStatistic = keyof typeof tableStatistics
export type StatisticValue = string | number | null

/** Nulls count for nothing. Standard deviation and variance are those of a sample. */
export function statisticOf(values: readonly unknown[], statistic: TableStatistic, separator = ''): StatisticValue {
  const known = values.filter((v): v is string | number => (typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string')) // prettier-ignore
  if (statistic === 'COUNT') return known.length
  if (statistic === 'UNIQUE') return new Set(known).size
  if (!known.length) return null
  if (statistic === 'FIRST') return known[0]
  if (statistic === 'LAST') return known[known.length - 1]
  if (statistic === 'CONCATENATE') return known.join(separator)
  if (statistic === 'MIN' || statistic === 'MAX')
    return known.reduce((a, b) => ((statistic === 'MIN' ? b < a : b > a) ? b : a))
  if (statistic === 'MODE') {
    const counts = new Map<string | number, number>()
    for (const v of known) counts.set(v, (counts.get(v) ?? 0) + 1)
    return [...counts].reduce((a, b) => (b[1] > a[1] || (b[1] === a[1] && b[0] < a[0]) ? b : a))[0]
  }
  const numbers = known.filter((v) => typeof v === 'number')
  if (!numbers.length) return null
  const sum = numbers.reduce((a, b) => a + b, 0)
  const mean = sum / numbers.length
  if (statistic === 'SUM') return sum
  if (statistic === 'MEAN') return mean
  if (statistic === 'MEDIAN') {
    const sorted = [...numbers].sort((a, b) => a - b)
    const middle = sorted.length >> 1
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  }
  if (statistic === 'RANGE') return numbers.reduce((a, b) => Math.max(a, b)) - numbers.reduce((a, b) => Math.min(a, b))
  if (numbers.length < 2) return null
  const variance = numbers.reduce((all, v) => all + (v - mean) ** 2, 0) / (numbers.length - 1)
  return statistic === 'VARIANCE' ? variance : Math.sqrt(variance)
}

export type SummaryRequest = {
  fields: readonly { field: string; statistic: TableStatistic }[]
  /** One row for each set of these fields' values; one row for the whole table without any. */
  cases?: readonly string[]
  separator?: string
}
/** Fields of the answer: the case fields, FREQUENCY (how many rows), then `SUM_Area` and so on, in that order. */
export function summaryStatistics(
  rows: readonly JoinRow[],
  { fields, cases = [], separator = '' }: SummaryRequest,
): { names: string[]; rows: Record<string, StatisticValue>[] } {
  const groups = new Map<string, JoinRow[]>()
  if (!cases.length) groups.set('', [...rows])
  else
    for (const row of rows) {
      const key = JSON.stringify(cases.map((name) => row[name] ?? null))
      const group = groups.get(key)
      if (group) group.push(row)
      else groups.set(key, [row])
    }
  const names = [...cases]
  const add = (name: string) => names[names.push(freeName(name, names)) - 1]
  const frequency = add('FREQUENCY')
  const wanted = fields.map((f) => ({ ...f, name: add(`${f.statistic}_${f.field}`) }))
  const compare = (a: StatisticValue, b: StatisticValue) =>
    a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1
  const found = [...groups.values()].map((group) => ({
    ...Object.fromEntries(cases.map((name) => [name, (group[0][name] ?? null) as StatisticValue])),
    [frequency]: group.length,
    ...Object.fromEntries(
      wanted.map((w) => [w.name, statisticOf(group.map((row) => row[w.field]), w.statistic, separator)]), // prettier-ignore
    ),
  })) as Record<string, StatisticValue>[]
  found.sort((a, b) => cases.reduce((order, name) => order || compare(a[name], b[name]), 0))
  return { names, rows: found }
}
