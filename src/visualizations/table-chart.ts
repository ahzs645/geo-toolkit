/**
 * Bar charts and histograms of an attribute table: a layer's records grouped by a field, or counted in bins, and the
 * scale that shows them. Each bar knows its records, so a selection can go both ways. No DOM and no drawing.
 */
import { isEmpty, sortRows, type TableRow, type Value } from '../calculations/table-rows.js'

export type Aggregation = 'none' | 'count' | 'sum' | 'mean' | 'min' | 'max'
export type ChartOrder = 'x-asc' | 'x-desc' | 'y-asc' | 'y-desc'
export type NumberFormat = { category: 'none' | 'numeric' | 'scientific'; decimals: number; thousands: boolean }
/** What decides the numbers of a chart. */
export interface TableChart {
  type: 'bar' | 'histogram'
  /** The field whose values name the bars. */
  category: string
  /** With 'none' every record has a bar of its own. */
  aggregation: Aggregation
  /** Numeric fields, one bar each; a histogram has one. */
  fields: readonly string[]
  /** Of a histogram; null for a number that suits the records. */
  bins: number | null
  /** Whether records without a category get a bar of their own. */
  nulls: boolean
  sort: ChartOrder
  /** The value axis: null for what suits the bars. */
  interval: number | null
  minimum: number | null
  maximum: number | null
}
/** Written for a value that is missing. */
export const nullText = '<Null>'

/** The bars of one category, one for each numeric field. A null value has no bar. */
export type Group = {
  key: string
  label: string
  ids: string[]
  values: (number | null)[]
}
export type ChartData = {
  /** What each bar of a group stands for: a numeric field, or '' for the count. */
  series: readonly string[]
  groups: Group[]
  /** Categories in all; `groups` stops at `mostGroups`. */
  total: number
  /** Records the filters let through. */
  records: number
  /** Records left out for having no category. */
  uncategorised: number
  /** Empty numbers left out of the bars. */
  empty: number
}
/** Bars past this many categories are left out; `total` says how many there are. */
export const mostGroups = 100

/** Sums of decimals without the last digits' noise. */
const tidy = (value: number) => Number(value.toPrecision(14))
export function aggregate(how: Aggregation, values: readonly Value[]): number | null {
  if (how === 'count') return values.length
  const numbers = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  if (!numbers.length) return null
  if (how === 'min' || how === 'max') return numbers.reduce((a, b) => (how === 'min' ? Math.min(a, b) : Math.max(a, b)))
  const sum = numbers.reduce((a, b) => a + b, 0)
  return tidy(how === 'mean' ? sum / numbers.length : sum)
}
const keyOf = (value: Value) =>
  isEmpty(value) ? 'null' : typeof value + ':' + (typeof value === 'object' ? JSON.stringify(value) : String(value))
const labelOf = (value: Value) =>
  isEmpty(value)
    ? nullText
    : value === ''
      ? '(blank)'
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value)

/** Sturges' rule keeps few records in few bins; 32 is the most this gives by itself. */
export const autoBins = (count: number) => Math.max(1, Math.min(32, Math.ceil(Math.log2(Math.max(1, count))) + 1))
function histogram(c: TableChart, rows: readonly TableRow[]): ChartData {
  const field = c.fields[0]
  const known = rows.flatMap((row) => {
    const value = row.values[field]
    return typeof value === 'number' && Number.isFinite(value) ? [{ id: row.id, value }] : []
  })
  const base = { series: [''], records: rows.length, uncategorised: 0, empty: rows.length - known.length }
  if (!known.length) return { ...base, groups: [], total: 0 }
  const low = known.reduce((least, { value }) => Math.min(least, value), Infinity)
  const high = known.reduce((most, { value }) => Math.max(most, value), -Infinity)
  // One value everywhere has no width to divide.
  const bins = low === high ? 1 : (c.bins ?? autoBins(known.length))
  const width = (high - low) / bins
  const edge = (i: number) => (i === bins ? high : tidy(low + i * width))
  const groups = Array.from(
    { length: bins },
    (_, i): Group => ({
      key: 'bin-' + (i + 1),
      label: low === high ? plain(low) : `${plain(edge(i))} – ${plain(edge(i + 1))}`,
      ids: [],
      values: [0],
    }),
  )
  // The last bin holds its upper edge too.
  for (const { id, value } of known) {
    let at = width ? Math.min(bins - 1, Math.floor((value - low) / width)) : 0
    if (at < bins - 1 && value >= edge(at + 1)) at++
    else if (at > 0 && value < edge(at)) at--
    groups[at].ids.push(id)
  }
  for (const group of groups) group.values = [group.ids.length]
  return { ...base, groups, total: bins }
}
export function chartData(c: TableChart, rows: readonly TableRow[]): ChartData {
  if (c.type === 'histogram') return histogram(c, rows)
  const series = c.aggregation === 'count' ? [''] : c.fields
  const found = new Map<string, { label: string; value: Value; rows: TableRow[] }>()
  let uncategorised = 0
  for (const row of rows) {
    const value = row.values[c.category]
    if (isEmpty(value) && !c.nulls) {
      uncategorised++
      continue
    }
    // Without aggregation every record has a bar of its own.
    const key = c.aggregation === 'none' ? 'row:' + row.id : keyOf(value)
    const group = found.get(key)
    if (group) group.rows.push(row)
    else found.set(key, { label: labelOf(value), value, rows: [row] })
  }
  let empty = 0
  const groups = [...found].map(([key, group]): Group & { value: Value } => ({
    key,
    label: group.label,
    value: group.value,
    ids: group.rows.map((row) => row.id),
    values: series.map((field) => {
      const values = group.rows.map((row) => (field ? row.values[field] : null))
      if (field) empty += values.filter((v) => typeof v !== 'number' || !Number.isFinite(v)).length
      return aggregate(c.aggregation === 'none' ? 'sum' : c.aggregation, values)
    }),
  }))
  // The table's own order of values, so a chart and a sorted table agree.
  const order = sortRows(
    groups.map((g, i) => ({ id: String(i), values: { x: g.value } })),
    [{ field: 'x', descending: c.sort === 'x-desc' }],
  ).map(({ id }) => groups[Number(id)])
  if (c.sort === 'y-asc' || c.sort === 'y-desc')
    order.sort((a, b) => {
      const [x, y] = [a.values[0], b.values[0]]
      if (x === null || y === null) return Number(x === null) - Number(y === null)
      return c.sort === 'y-asc' ? x - y : y - x
    })
  return {
    series, records: rows.length, uncategorised, empty, total: order.length,
    groups: order.slice(0, mostGroups).map(({ key, label, ids, values }) => ({ key, label, ids, values })),
  }; // prettier-ignore
}

/**
 * How much of a bar some of its records make up. Counts and sums add up, so part of the bar can be shown; a mean, or a
 * sum of values with different signs, can only be marked as a whole.
 */
export function shareOf(
  c: TableChart,
  group: Group,
  series: string,
  rows: ReadonlyMap<string, TableRow>,
  chosen: ReadonlySet<string>,
) {
  const ids = group.ids.filter((id) => chosen.has(id))
  if (!ids.length) return null
  if (ids.length === group.ids.length) return 'all' as const
  if (c.aggregation === 'count') return ids.length
  if (c.aggregation !== 'sum') return 'some' as const
  const values = group.ids.map((id) => rows.get(id)?.values[series]).filter((v): v is number => typeof v === 'number')
  if (values.some((v) => v < 0) && values.some((v) => v > 0)) return 'some' as const
  return (
    aggregate(
      'sum',
      ids.map((id) => rows.get(id)?.values[series]),
    ) ?? ('some' as const)
  )
}

/** A number as it is, to five decimals, or three figures where that would leave nothing. */
export function plain(value: number): string {
  const text = value && Math.abs(value) < 1e-4 ? Number(value.toPrecision(3)) : Number(value.toFixed(5))
  return String(text || 0)
}
export function formatNumber(value: number | null, { category, decimals, thousands }: NumberFormat): string {
  if (value === null) return nullText
  if (category === 'scientific') return value.toExponential(decimals)
  if (category === 'none') return plain(value)
  const text = String(Number(value.toFixed(decimals)) || 0)
  return thousands ? text.replace(/^(-?\d+)/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ',')) : text
}
/** At most `limit` characters, and … for the rest. */
export const cut = (label: string, limit: number) =>
  label.length > limit ? label.slice(0, limit).trimEnd() + '…' : label

export type Scale = {
  from: number
  to: number
  ticks: number[]
  /** The interval asked for would draw too many lines. */ crowded: boolean
}
/** The value axis: always with 0, where bars start, and up to the longest bar. */
export function scaleOf(c: TableChart, data: ChartData, room: number): Scale {
  const values = data.groups.flatMap((g) => g.values).filter((v): v is number => v !== null)
  const [least, most] = [values.reduce((a, b) => Math.min(a, b), 0), values.reduce((a, b) => Math.max(a, b), 0)]
  let [from, to] = [c.minimum ?? least, c.maximum ?? most]
  if (from >= to) [from, to] = from < 0 ? [from, 0] : [0, 1]
  const span = to - from
  const rough = span / Math.max(1, room)
  const power = 10 ** Math.floor(Math.log10(rough))
  let step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough * 0.999)!
  if (c.aggregation === 'count') step = Math.max(1, step)
  const crowded = c.interval !== null && span / c.interval > 200
  if (c.interval !== null && !crowded) step = c.interval
  const ticks: number[] = []
  for (let i = Math.ceil(from / step - 1e-9); i * step <= to + step * 1e-9; i++) ticks.push(tidy(i * step) || 0)
  return { from, to, ticks, crowded }
}
