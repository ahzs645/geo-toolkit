/**
 * Line and pie charts of a table, and charts split by a second field. They stand beside GraphKit's bars and histograms:
 * the same rows, aggregations and formats, and each point or slice knows its rows. No DOM and no drawing.
 */
import { addTime, parseTime, timeText, type TimeInterval, type TimeUnit } from '../calculations/time-steps.js'
import { aggregate, chartData, mostGroups, nullText, plain, type Aggregation, type ChartData, type TableChart } from '../graph-kit/src/table-chart.js' // prettier-ignore
import { isEmpty, sortRows, type TableRow, type Value } from '../graph-kit/src/table-rows.js'

/** A chart whose series each have their own rows; `cells` has them by group and then by series. */
export type SplitData = ChartData & {
  cells: string[][][]
  /** Series left out because there were more than `mostSeries`. */
  lost: number
}
/** Lines past this many cannot be told apart. */
export const mostSeries = 50
const label = (value: Value) => (isEmpty(value) ? nullText : value === '' ? '(blank)' : typeof value === 'object' ? JSON.stringify(value) : String(value)) // prettier-ignore

/** The values of a field, in the table's own order. */
function valuesOf(rows: readonly TableRow[], field: string): string[] {
  const seen = new Map<string, Value>()
  for (const row of rows) seen.set(label(row.values[field]), row.values[field])
  const sorted = sortRows(
    [...seen].map(([id, value]) => ({ id, values: { x: value } })),
    [{ field: 'x', descending: false }],
  )
  return sorted.map(({ id }) => id)
}
type Series = {
  names: readonly string[]
  lost: number
  of: (row: TableRow) => number
  field: (series: number) => string
}
/** One series for each value of `split`, or one for each numeric field. */
function seriesOf(rows: readonly TableRow[], how: Aggregation, fields: readonly string[], split?: string): Series {
  if (!split) return { names: how === 'count' ? [''] : fields, lost: 0, of: () => -1, field: (i) => (how === 'count' ? '' : fields[i]) } // prettier-ignore
  const all = valuesOf(rows, split)
  const names = all.slice(0, mostSeries)
  const at = new Map(names.map((name, i) => [name, i]))
  return { names, lost: all.length - names.length, of: (row) => at.get(label(row.values[split])) ?? -2, field: () => (how === 'count' ? '' : fields[0]) } // prettier-ignore
}
type Cells = { ids: string[]; values: Value[] }[]
/** A record in the places it counts: its own series, or one for each numeric field. */
function put(cells: Cells, row: TableRow, series: Series) {
  const at = series.of(row)
  if (at === -2) return
  for (let i = at < 0 ? 0 : at; i <= (at < 0 ? cells.length - 1 : at); i++) {
    cells[i].ids.push(row.id)
    cells[i].values.push(series.field(i) ? row.values[series.field(i)] : null)
  }
}
const worked = (how: Aggregation, { ids, values }: Cells[number]) => (ids.length ? aggregate(how === 'none' ? 'sum' : how, values) : null) // prettier-ignore

/** Bars of a category side by side, one for each value of a second field. */
export function splitBars(chart: TableChart, split: string, rows: readonly TableRow[]): SplitData {
  const whole = chartData(chart, rows)
  const byId = new Map(rows.map((row) => [row.id, row]))
  const series = seriesOf(rows, chart.aggregation, chart.fields, split)
  const cells = whole.groups.map((group) => {
    const own: Cells = series.names.map(() => ({ ids: [], values: [] }))
    for (const id of group.ids) put(own, byId.get(id)!, series)
    return own
  })
  return {
    ...whole, series: series.names, lost: series.lost, cells: cells.map((own) => own.map(({ ids }) => ids)),
    groups: whole.groups.map((group, i) => ({ ...group, values: cells[i].map((cell) => worked(chart.aggregation, cell)) })),
  } // prettier-ignore
}

export type LineChart = {
  /** The field along the page: dates, or numbers. */
  x: string
  /** Whether its values are times, which are put together by an interval. */
  temporal: boolean
  aggregation: Aggregation
  fields: readonly string[]
  split?: string
  /** Null for one that suits the times. */
  interval: TimeInterval | null
  /** Intervals are counted from the first time, or back from the last. */
  align: 'start' | 'end'
  /** Leaves out the interval that reaches past the data. */
  trim: boolean
}
export type LineData = SplitData & {
  /** Where each group is along the page. */
  at: number[]
  interval: TimeInterval | null
  /** The interval asked for would give too many points, so a wider one is used. */
  crowded: boolean
}
const mostBins = 2000
const steps: TimeInterval[] = [
  ...(['Seconds', 'Minutes', 'Hours'] as const).flatMap((unit): TimeInterval[] => [1, 5, 15].map((value) => ({ value, unit }))),
  ...([[1, 'Days'], [1, 'Weeks'], [2, 'Weeks'], [1, 'Months'], [3, 'Months'], [1, 'Years'], [5, 'Years'], [1, 'Decades'], [1, 'Centuries']] as [number, TimeUnit][]).map(([value, unit]) => ({ value, unit })),
] // prettier-ignore
const countOf = (from: number, to: number, by: TimeInterval) =>
  Math.ceil((to - from) / (addTime(from, by) - from || 1)) + 1
/** The shortest usual interval that gives at most 60 points. */
export const autoInterval = (from: number, to: number): TimeInterval =>
  steps.find((by) => countOf(from, to, by) <= 60) ?? { value: 10, unit: 'Centuries' }

export function lineData(chart: LineChart, rows: readonly TableRow[]): LineData {
  const { x, temporal, aggregation, fields, align, trim } = chart
  const known: { row: TableRow; at: number }[] = []
  for (const row of rows) {
    const value = row.values[x]
    const at = temporal ? parseTime(value) : typeof value === 'number' && Number.isFinite(value) ? value : null
    if (at !== null) known.push({ row, at })
  }
  known.sort((a, b) => a.at - b.at)
  const used = known.map(({ row }) => row)
  const series = seriesOf(used, aggregation, fields, chart.split)
  const fresh = (): Cells => series.names.map(() => ({ ids: [], values: [] }))
  const base = {
    series: series.names,
    lost: series.lost,
    records: rows.length,
    uncategorised: rows.length - known.length,
    empty: 0,
  }
  if (!known.length) return { ...base, groups: [], cells: [], at: [], total: 0, interval: null, crowded: false }
  const [first, last] = [known[0].at, known[known.length - 1].at]
  let bins: { at: number; label: string; cells: Cells }[] = []
  let interval: TimeInterval | null = null
  let crowded = false
  if (temporal) {
    interval = chart.interval ?? autoInterval(first, last)
    crowded = countOf(first, last, interval) > mostBins
    if (crowded) interval = autoInterval(first, last)
    const { value, unit } = interval
    // Every interval has a place, so that a gap in the records shows as one.
    const edges: number[] = []
    if (align === 'start') for (let i = 0; ; i++) { edges.push(addTime(first, { value: value * i, unit })); if (edges[i] > last) break }
    else { for (let i = 0; ; i++) { edges.push(addTime(last, { value: -value * i, unit })); if (edges[i] < first) break } edges.reverse() } // prettier-ignore
    bins = edges.slice(0, -1).map((at) => ({ at, label: timeText(at, unit), cells: fresh() }))
    let place = 0
    for (const { row, at } of known) {
      // Counted back from the last time, an interval holds its end; else its start.
      while (place < bins.length - 1 && (align === 'start' ? at >= edges[place + 1] : at > edges[place + 1])) place++
      put(bins[place].cells, row, series)
    }
    if (align === 'end') bins.forEach((bin, i) => { bin.at = edges[i + 1]; bin.label = timeText(bin.at, unit) }) // prettier-ignore
    if (trim && bins.length > 1) bins = align === 'start' ? bins.slice(0, -1) : edges[0] < first ? bins.slice(1) : bins
  } else
    for (const { row, at } of known) {
      const same = aggregation !== 'none' && bins.at(-1)?.at === at
      if (!same) bins.push({ at, label: plain(at), cells: fresh() })
      put(bins.at(-1)!.cells, row, series)
    }
  let empty = 0
  const groups = bins.map(({ at, label, cells }, i) => {
    if (aggregation !== 'count') for (const cell of cells) empty += cell.values.filter((v) => typeof v !== 'number' || !Number.isFinite(v)).length
    return { key: `${i}:${at}`, label, ids: [...new Set(cells.flatMap((cell) => cell.ids))], values: cells.map((cell) => worked(aggregation, cell)) }
  }) // prettier-ignore
  return { ...base, empty, groups, cells: bins.map(({ cells }) => cells.map((cell) => cell.ids)), at: bins.map(({ at }) => at), total: groups.length, interval, crowded } // prettier-ignore
}

export type PieSort = 'value-ccw' | 'value-cw' | 'label-ccw' | 'label-cw'
export type PieChart = {
  /** Slices by a field, or empty for one slice for each numeric field. */
  category: string
  /** One field that is added up; none to count records. */
  fields: readonly string[]
  nulls: boolean
  /** Slices under this share of the whole, in percent, become one, Other. */
  threshold: number
  sort: PieSort
}
export type Slice = {
  key: string
  label: string
  ids: string[]
  value: number
  share: number
  /** The slices put together in Other. */ of?: string[]
}
export type PieData = {
  slices: Slice[]
  whole: number
  records: number
  uncategorised: number
  empty: number
  /** Sums of 0 or less, which no slice can show. */ negative: number
}

export function pieData({ category, fields, nulls, threshold, sort }: PieChart, rows: readonly TableRow[]): PieData {
  const bars = chartData(
    { type: 'bar', category, aggregation: fields.length ? 'sum' : 'count', fields, bins: null, nulls: !category || nulls, sort: 'x-asc', interval: null, minimum: null, maximum: null },
    category ? rows : [],
  ) // prettier-ignore
  // More than the bars of one chart: the pie takes them all, and the small ones go to Other.
  const found: { key: string; label: string; ids: string[]; value: number }[] = !category
    ? fields.map((field) => ({ key: field, label: field, ids: rows.filter((row) => typeof row.values[field] === 'number').map((row) => row.id), value: aggregate('sum', rows.map((row) => row.values[field])) ?? 0 }))
    : bars.groups.map(({ key, label, ids, values }) => ({ key, label, ids, value: values[0] ?? 0 })) // prettier-ignore
  const good = found.filter(({ value }) => value > 0)
  const rest = category && bars.total > mostGroups ? restOf(bars, category, fields, rows) : null
  const whole = good.reduce((sum, { value }) => sum + value, 0) + (rest?.value ?? 0)
  const order = [...good].sort(sort.startsWith('value') ? (a, b) => b.value - a.value : () => 0)
  const small = order.filter(({ value }) => (value / whole) * 100 < threshold)
  const put = [...small, ...(rest ? [rest] : [])]
  // One small slice stays what it is.
  const grouped = put.length > 1 || rest ? put : []
  const slices: Slice[] = order
    .filter((slice) => !grouped.includes(slice))
    .map((slice) => ({ ...slice, share: slice.value / whole }))
  if (grouped.length) {
    const value = grouped.reduce((sum, slice) => sum + slice.value, 0)
    slices.push({
      key: 'other',
      label: 'Other',
      ids: grouped.flatMap(({ ids }) => ids),
      value,
      share: value / whole,
      of: grouped.map((slice) => slice.label),
    })
  }
  return { slices, whole, records: rows.length, uncategorised: bars.uncategorised, empty: bars.empty, negative: found.length - good.length } // prettier-ignore
}
/** What the bars of a chart leave out past their limit, as one. */
function restOf(bars: ChartData, category: string, fields: readonly string[], rows: readonly TableRow[]) {
  const had = new Set(bars.groups.flatMap(({ ids }) => ids))
  const left = rows.filter((row) => !had.has(row.id) && !isEmpty(row.values[category]))
  const value = fields.length ? (aggregate('sum', left.map((row) => row.values[fields[0]])) ?? 0) : left.length // prettier-ignore
  return { key: 'rest', label: `${bars.total - mostGroups} more`, ids: left.map((row) => row.id), value }
}
