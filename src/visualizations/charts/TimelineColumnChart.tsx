import { useMemo, type ReactNode } from 'react'
import { numberLabel } from '../../graph-kit/src/interactive/axes.js'
import { TimelinePlot } from './TimeSeriesChart.js'
import type { NumericRange } from './geometry.js'
import type { ChartAxis } from './types.js'

/** One step of a regular series, oldest first. `y: null` is a step with no observation. */
export interface TimelineColumn {
  x: number
  y: number | null
}

/**
 * Columns for a regular series whose values fall in published classes, such as an hourly index: each
 * column takes its class colour from the host, and a step with no observation is drawn as a full-height
 * hatched column, so a missing hour reads as missing rather than as a low value. The host supplies one row
 * per step (fill missing steps with `y: null`); the chart never interpolates, aggregates or classifies.
 * `range` and `onRange` work as in `TimeSeriesChart`: drag across the plot or move the navigator.
 */
export function TimelineColumnChart({
  rows,
  colorFor,
  range,
  onRange,
  height = 300,
  label = 'Timeline',
  xAxis = {},
  yAxis = {},
  yDomain,
  formatValue = numberLabel,
  formatTooltipX,
  formatNavigatorX,
  missingLabel = 'No observation',
  empty = 'No observations.',
}: {
  rows: readonly TimelineColumn[]
  /** The class colour of an observed value. */
  colorFor: (value: number) => string
  range: NumericRange
  onRange: (range: NumericRange) => void
  height?: number
  label?: string
  xAxis?: ChartAxis
  yAxis?: ChartAxis
  /** Fixed scale for an index (0–11 for the AQHI); also the height of a missing step's column. */
  yDomain?: readonly [number, number]
  formatValue?: (value: number) => string
  formatTooltipX?: (value: number) => string
  formatNavigatorX?: (value: number) => string
  missingLabel?: string
  empty?: ReactNode
}) {
  const values = useMemo(() => rows.map(({ x, y }) => ({ x, value: y })), [rows])
  const series = useMemo(
    () => [{ id: 'value', label, kind: 'bar' as const, color: 'currentColor', colorFor }],
    [colorFor, label],
  )
  return (
    <TimelinePlot
      rows={values}
      series={series}
      range={range}
      onRange={onRange}
      height={height}
      label={label}
      xAxis={xAxis}
      yAxis={yAxis}
      yDomain={yDomain}
      formatValue={formatValue}
      formatTooltipX={formatTooltipX}
      formatNavigatorX={formatNavigatorX}
      missingLabel={missingLabel}
      empty={empty}
    />
  )
}

/**
 * One row per step from `start` to `end`, with each observation at its step and `null` where none was
 * published. Observations off the step grid are dropped rather than moved.
 */
export function regularColumns(
  observations: readonly TimelineColumn[],
  step: number,
  start = observations[0]?.x,
  end = observations[observations.length - 1]?.x,
): TimelineColumn[] {
  if (start == null || end == null || !(step > 0) || end < start) return []
  const byX = new Map<number, number | null>()
  for (const { x, y } of observations) if ((x - start) % step === 0) byX.set(x, y)
  const rows: TimelineColumn[] = []
  for (let x = start; x <= end; x += step) rows.push({ x, y: byX.get(x) ?? null })
  return rows
}
