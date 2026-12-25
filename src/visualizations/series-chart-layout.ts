/** Where the parts of a line or a pie chart go in a given space, for SVG, canvas or print. */
import { nice, ticks as niceTicks } from 'd3'
import { addTime, floorTime, timeText, type TimeUnit } from '../calculations/time-steps.js'
import { plain } from '../graph-kit/src/table-chart.js'
import type { Box, Measure } from '../graph-kit/src/table-chart-layout.js'
import type { LineData, Slice } from './series-chart.js'

export type Tick = { at: number; text: string }
export type LineLook = {
  /** How numbers are written. */
  text: (value: number) => string
  /** Bounds of the value axis, and its interval; null for what suits the lines. */
  minimum: number | null
  maximum: number | null
  interval: number | null
  /** What a place without records does to a line. */
  empty: 'zero' | 'connect' | 'break'
  /** Series that are not drawn. */
  hidden: ReadonlySet<number>
  /** Room taken by titles. */
  margin: { top: number; right: number; bottom: number; left: number }
}
export type Point = { group: number; x: number; y: number; value: number }
export type LineLayout = {
  plot: Box
  lines: { series: number; points: Point[]; path: string }[]
  xTicks: Tick[]
  yTicks: Tick[]
}

/** Whole units with room for their names: every 1st, 2nd, 5th... year, month or day, none finer than the data's own. */
function timeTicks(
  [from, to]: readonly [number, number],
  width: number,
  finest: number,
): { value: number; text: string }[] {
  const tries = (['Seconds', 'Minutes', 'Hours', 'Days', 'Months', 'Years'] as TimeUnit[]).flatMap((unit) =>
    (unit === 'Years' ? [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000] : unit === 'Months' ? [1, 3, 6] : unit === 'Days' ? [1, 2, 7, 14] : unit === 'Hours' ? [1, 3, 6, 12] : [1, 5, 15, 30]).map((value) => ({ value, unit })),
  ) // prettier-ignore
  for (const by of tries) {
    const wide = addTime(from, by) - from
    // Years are short; months and days need more room.
    if (wide < finest * 0.99 || (to - from) / wide > Math.max(2, Math.floor(width / (by.unit === 'Years' ? 50 : 64))))
      continue
    let at = floorTime(from, by.unit)
    if (by.unit === 'Years') at = addTime(at, { value: -(new Date(at).getUTCFullYear() % by.value), unit: 'Years' })
    const found: { value: number; text: string }[] = []
    for (; at <= to; at = addTime(at, by)) if (at >= from) found.push({ value: at, text: timeText(at, by.unit) })
    if (found.length) return found
  }
  return [{ value: from, text: timeText(from) }]
}

export function lineLayout(
  data: LineData,
  look: LineLook,
  width: number,
  height: number,
  measure: Measure,
): LineLayout {
  const shown = data.series.map((_, i) => i).filter((i) => !look.hidden.has(i))
  const valueAt = (group: number, series: number) =>
    data.groups[group].values[series] ?? (look.empty === 'zero' ? 0 : null)
  let [low, high] = [Infinity, -Infinity]
  data.groups.forEach((_, group) => {
    for (const series of shown) {
      const value = valueAt(group, series)
      if (value === null) continue
      if (value < low) low = value
      if (value > high) high = value
    }
  })
  if (low > high) [low, high] = [0, 1]
  // Lines need not start at 0, but do where it is near.
  if (low > 0 && low < (high - low) * 0.5) low = 0
  if (low === high) [low, high] = low === 0 ? [0, 1] : [Math.min(0, low), Math.max(0, high)]
  const { margin } = look
  const rows = Math.max(2, Math.floor((height - margin.top - margin.bottom - 24) / 34))
  let [from, to] = nice(low, high, rows)
  from = look.minimum ?? from
  to = look.maximum ?? to
  if (from >= to) to = from + 1
  const by = look.interval && (to - from) / look.interval <= 200 ? look.interval : null
  const values = by ? Array.from({ length: Math.floor((to - from) / by + 1e-9) + 1 }, (_, i) => Number((from + i * by).toPrecision(12))) : niceTicks(from, to, rows) // prettier-ignore
  const wide = values.reduce((most, value) => Math.max(most, measure(look.text(value), 11)), 0)
  const plot: Box = { x: margin.left + wide + 10, y: margin.top + 6, width: 0, height: 0 }
  plot.width = Math.max(20, width - plot.x - margin.right - 14)
  plot.height = Math.max(20, height - plot.y - margin.bottom - 22)
  const [first, last] = [data.at[0] ?? 0, data.at.at(-1) ?? 1]
  const place = (at: number) =>
    first === last ? plot.x + plot.width / 2 : plot.x + ((at - first) / (last - first)) * plot.width
  const lift = (value: number) => plot.y + (1 - (value - from) / (to - from)) * plot.height
  const lines = shown.map((series) => {
    const points: Point[] = []
    let path = ''
    let pen = 'M'
    data.groups.forEach((_, group) => {
      const value = valueAt(group, series)
      if (value === null) {
        if (look.empty === 'break') pen = 'M'
        return
      }
      const point = { group, x: place(data.at[group]), y: lift(value), value }
      points.push(point)
      path += `${pen}${point.x.toFixed(2)},${point.y.toFixed(2)}`
      pen = 'L'
    })
    return { series, points, path }
  })
  const xTicks = data.interval
    ? timeTicks([first, last], plot.width, addTime(first, data.interval) - first).map(({ value, text }) => ({ at: place(value), text }))
    : first === last ? [{ at: place(first), text: plain(first) }]
    : niceTicks(first, last, Math.max(2, Math.floor(plot.width / 64))).map((value) => ({ at: place(value), text: plain(value) })) // prettier-ignore
  return { plot, lines, xTicks, yTicks: values.map((value) => ({ at: lift(value), text: look.text(value) })) }
}

export type SliceShape = {
  slice: number
  path: string
  /** The middle of its arc's outside, for a label or a tip. */ x: number
  y: number
  right: boolean
}
/** Slices from the top of a circle, counterclockwise as in ArcGIS Pro, or clockwise. `hole` is a share of the radius. */
export function pieLayout(
  slices: readonly Slice[],
  centre: { x: number; y: number },
  radius: number,
  { hole = 0, clockwise = false } = {},
): SliceShape[] {
  const at = (turn: number, far: number) => {
    const angle = (clockwise ? turn : -turn) * 2 * Math.PI
    return { x: centre.x + Math.sin(angle) * far, y: centre.y - Math.cos(angle) * far }
  }
  const write = ({ x, y }: { x: number; y: number }) => `${x.toFixed(2)},${y.toFixed(2)}`
  const sweep = clockwise ? 1 : 0
  let from = 0
  return slices.map(({ share }, slice) => {
    // An arc all the way round has no direction, so a whole is drawn a hair short of it.
    const to = from + Math.min(share, 0.99999)
    const large = to - from > 0.5 ? 1 : 0
    const inner = radius * hole
    const path = `M${write(at(from, radius))}A${radius},${radius} 0 ${large} ${sweep} ${write(at(to, radius))}` +
      (inner ? `L${write(at(to, inner))}A${inner},${inner} 0 ${large} ${1 - sweep} ${write(at(from, inner))}Z` : `L${write(centre)}Z`) // prettier-ignore
    const middle = at((from + to) / 2, radius)
    from += share
    return { slice, path, ...middle, right: middle.x >= centre.x }
  })
}
