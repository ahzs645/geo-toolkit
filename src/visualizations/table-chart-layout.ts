/** Where the parts of a table chart go in a given space, for SVG, canvas or print. Text is measured by the caller. */
import {
  cut,
  formatNumber,
  scaleOf,
  type ChartData,
  type NumberFormat,
  type Scale,
  type TableChart,
} from './table-chart.js'

export interface TableChartLook extends TableChart {
  /** Titles as they are to be written; an empty one takes no room. */
  titles: { chart: string; x: string; y: string }
  /** Whether bars carry their numbers. */
  labels: boolean
  /** The most characters of a category's name. */
  labelLimit: number
  orientation: 'auto' | 'horizontal' | 'diagonal' | 'vertical'
  format: NumberFormat
  /** Bars run across the page. */
  rotated: boolean
}
/** Where everything of a chart goes, in pixels. */
export type Box = { x: number; y: number; width: number; height: number }
export type Bar = {
  group: number
  series: number
  box: Box
  /** The box to press, no smaller than a few pixels, for bars of nothing. */
  hit: Box
  label: { text: string; x: number; y: number; upright: boolean } | null
}
export type Layout = {
  width: number
  height: number
  plot: Box
  scale: Scale
  bars: Bar[]
  /** The part of a bar from 0 up to a value. */
  part: (bar: Bar, value: number) => Box
  ticks: { at: number; text: string }[]
  zero: number
  names: { at: number; text: string; full: string }[]
  /** The other coordinate of the names: beside the plot, past the labels of bars below 0. */
  nameAt: number
  turn: Exclude<TableChartLook['orientation'], 'auto'>
  titles: TableChartLook['titles']
  /** What the colours stand for, where there are several. */
  legend: { x: number; y: number; text: string }[]
  /** Bars have no room for their labels. */
  tight: boolean
}
export type Measure = (text: string, size: number, bold?: boolean) => number
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

export const small = 11
/** The least room a chart takes; its window scrolls when it is smaller. */
export function leastSize(c: TableChartLook, data: ChartData) {
  const along = data.groups.length * Math.max(7, data.series.length * 5) + 90
  return c.rotated ? { width: 280, height: Math.max(150, along) } : { width: Math.max(260, along), height: 150 }
}
export function layoutOf(
  c: TableChartLook,
  data: ChartData,
  width: number,
  height: number,
  measure: Measure,
  series: readonly string[] = data.series,
): Layout {
  const { rotated } = c
  const { titles } = c
  const [below, beside] = rotated ? [titles.y, titles.x] : [titles.x, titles.y]
  let top = 8 + (titles.chart ? 22 : 0)
  const legend: Layout['legend'] = []
  if (series.length > 1) {
    let x = 12
    for (const name of series) {
      const shown = cut(name, 30)
      const wide = measure(shown, small) + 30
      if (x > 12 && x + wide > width - 8) [x, top] = [12, top + 16]
      legend.push({ x, y: top + 7, text: shown })
      x += wide
    }
    top += 18
  }
  const foot = 8 + (below ? 19 : 0)
  const left = 8 + (beside ? 19 : 0)
  const count = Math.max(1, data.groups.length)
  const names = data.groups.map((g) => cut(g.label, c.labelLimit))
  const longest = names.reduce((most, name) => Math.max(most, measure(name, small)), 0)
  const text = (value: number | null) => formatNumber(value, c.format)

  // The value axis's numbers take room from the bars, whose room sets how many numbers there are: one pass is enough.
  const scale = scaleOf(c, data, Math.max(2, Math.floor((rotated ? width - 140 : height - 120) / (rotated ? 80 : 34))))
  const tickWidth = scale.ticks.reduce((most, tick) => Math.max(most, measure(text(tick), small)), 0)
  // At most this much of the window goes to names, however long they are.
  let turn = c.orientation === 'auto' ? 'horizontal' : c.orientation
  const guess = (width - left - tickWidth - 24) / count
  if (!rotated && c.orientation === 'auto' && longest > guess - 6) turn = guess >= 22 ? 'diagonal' : 'vertical'
  const nameRoom = Math.min(
    rotated ? width * 0.4 : height * 0.4,
    rotated
      ? turn === 'vertical'
        ? small + 4
        : turn === 'diagonal'
          ? longest * 0.71 + 10
          : longest
      : turn === 'horizontal'
        ? small + 3
        : turn === 'diagonal'
          ? longest * 0.71 + 10
          : longest,
  )

  const label = c.labels ? data.groups.map((g) => g.values.map((v) => (v === null ? '' : text(v)))) : null
  const labelWidth = label ? label.flat().reduce((most, t) => Math.max(most, measure(t, small)), 0) : 0
  const share = 0.78
  // Upright labels need room above the bars; whether they are upright depends only on the width.
  const across = rotated ? 0 : (guess * share) / data.series.length
  const upright = !rotated && labelWidth > across
  const lift = !label ? 0 : rotated ? labelWidth + 6 : upright ? labelWidth + 6 : small + 5
  // Labels past the ends of the bars: only on the sides that have bars.
  const [over, under] = [scale.to > 0 ? lift : 0, scale.from < 0 ? lift : 0]
  const room = rotated ? width - left - nameRoom : height - top - foot - nameRoom
  // Upright and very long labels must not press the bars flat.
  const flat = over + under > room * 0.45
  const [before, after] = flat ? [0, 0] : [under, over]

  const plot = rotated
    ? { x: left + nameRoom + 8, y: top, width: 0, height: 0 }
    : { x: left + tickWidth + 8, y: top + Math.max(6, after), width: 0, height: 0 }
  if (rotated) {
    plot.x += before
    plot.width = width - plot.x - Math.max(12, after, tickWidth / 2)
    plot.height = height - plot.y - foot - small - 8
  } else {
    // A slanted name reaches to the left of its bar, so the first one may need more than the numbers do.
    if (turn === 'diagonal') plot.x = Math.max(plot.x, 8 + Math.min(longest, height * 0.4) * 0.71 - guess / 2)
    plot.width = width - plot.x - 14
    plot.height = height - plot.y - foot - nameRoom - 8 - before
  }
  plot.width = Math.max(20, plot.width)
  plot.height = Math.max(20, plot.height)

  const span = scale.to - scale.from
  const place = (value: number) => {
    const at = (clamp(value, scale.from, scale.to) - scale.from) / span
    return rotated ? plot.x + at * plot.width : plot.y + (1 - at) * plot.height
  }
  const zero = place(0)
  const band = (rotated ? plot.height : plot.width) / count
  const start = rotated ? plot.y : plot.x
  // Bins touch, as in any histogram; bars of a kind stand apart.
  const touching = c.type === 'histogram'
  const inner = touching ? band : Math.min(band * share, 64 * data.series.length)
  const each = inner / data.series.length
  const gap = touching ? Math.min(1, each / 4) : data.series.length > 1 ? Math.min(2, each / 4) : 0
  const box = (from: number, to: number, at: number): Box => {
    const [low, high] = [Math.min(from, to), Math.max(from, to)]
    return rotated
      ? { x: low, y: at, width: high - low, height: each - gap }
      : { x: at, y: low, width: each - gap, height: high - low }
  }
  let tight = flat
  const bars = data.groups.flatMap((g, group) =>
    g.values.map((value, series): Bar => {
      const at = start + band * (group + 0.5) - inner / 2 + each * series + gap / 2
      const end = place(value ?? 0)
      const drawn = box(zero, end, at)
      const hit = { ...drawn }
      if (rotated && hit.width < 8) Object.assign(hit, { x: zero - 4, width: 8 + hit.width })
      if (!rotated && hit.height < 8) Object.assign(hit, { y: drawn.y - 4, height: 8 + hit.height })
      let shown: Bar['label'] = null
      if (label && !flat && value !== null) {
        const own = rotated ? band * (1 / data.series.length) : upright ? band / data.series.length : Infinity
        if (own < small - 0.5) tight = true
        else {
          const down = value < 0
          const middle = at + (each - gap) / 2
          const labelText = label[group][series]
          const long = measure(labelText, small)
          shown = rotated
            ? { text: labelText, x: down ? end - 4 - long / 2 : end + 4 + long / 2, y: middle, upright: false }
            : {
                text: labelText,
                x: middle,
                y: upright ? (down ? end + 4 + long / 2 : end - 4 - long / 2) : down ? end + 9 : end - 8,
                upright,
              }
        }
      }
      return { group, series, box: drawn, hit, label: shown }
    }),
  )
  // Names that would run into each other are thinned out evenly.
  const needs = rotated
    ? turn === 'vertical'
      ? longest + 6
      : small + 3
    : turn === 'horizontal'
      ? longest + 6
      : turn === 'diagonal'
        ? small + 6
        : small + 2
  const every = Math.max(1, Math.ceil(needs / band - 0.01))
  return {
    width, height, plot, scale, bars, zero, turn, titles, legend, tight,
    part: (bar, value) => box(zero, place(value), rotated ? bar.box.y : bar.box.x),
    ticks: scale.ticks.map((tick) => ({ at: place(tick), text: text(tick) })),
    nameAt: rotated ? plot.x - before - 6 : plot.y + plot.height + before + 8,
    names: data.groups.flatMap((g, i) => (i % every ? [] : [{ at: start + band * (i + 0.5), text: names[i], full: g.label }])),
  }; // prettier-ignore
}
