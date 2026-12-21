import { useChartMarks } from '../../ui/chart-marks.js'
import { useId, useState, type ReactNode } from 'react'
import { Bar, BarChart, Brush, CartesianGrid, Cell, ReferenceArea, Tooltip, XAxis, YAxis } from 'recharts'
import { SizedChart } from './XYPlot.js'
import { rangeIndices, type NumericRange } from './geometry.js'
import { axisStyle as baseAxisStyle, numberLabel, tooltipStyle, tooltipWrapperStyle } from './axes.js'
import type { ChartAxis } from './types.js'

/** One step of a regular series, oldest first. `y: null` is a step with no observation. */
export interface TimelineColumn {
  x: number
  y: number | null
}

interface Datum {
  x: number
  value: number | null
  gap: number | null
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
  const marks = useChartMarks()
  const axisStyle = { ...baseAxisStyle, ...marks.axis }
  const [drag, setDrag] = useState<[number, number] | null>(null)
  const pattern = `timeline-gap-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  if (!rows.length) return <>{empty}</>
  let top = yDomain?.[1] ?? 0
  if (!yDomain) for (const row of rows) if (row.y != null && Number.isFinite(row.y)) top = Math.max(top, row.y)
  const data: Datum[] = rows.map((row) => {
    const observed = row.y != null && Number.isFinite(row.y)
    return { x: row.x, value: observed ? row.y : null, gap: observed ? null : top || 1 }
  })
  const [startIndex, endIndex] = rangeIndices(
    data.map((row) => row.x),
    range,
  )
  const shown = endIndex - startIndex + 1
  const fill = (row: Datum) => (row.value == null ? 'transparent' : colorFor(row.value))
  const formatX = formatTooltipX ?? xAxis.format ?? numberLabel
  return (
    <div className="w-full min-w-0" style={{ height }} role="img" aria-label={label}>
      <SizedChart height={height}>
        {(width) => (
          <BarChart
            key={`${rows.length}-${rows[0].x}-${rows[rows.length - 1].x}`}
            width={width}
            height={height}
            data={data}
            barCategoryGap={shown > 200 ? 0 : 1}
            margin={{ top: 12, right: 12, left: 0, bottom: 0 }}
            onMouseDown={(event) => {
              const x = Number(event.activeLabel)
              if (Number.isFinite(x)) setDrag([x, x])
            }}
            onMouseMove={(event) => {
              const x = Number(event.activeLabel)
              if (drag && Number.isFinite(x)) setDrag([drag[0], x])
            }}
            onMouseUp={() => {
              if (drag && drag[0] !== drag[1]) onRange([Math.min(...drag), Math.max(...drag)])
              setDrag(null)
            }}
            onMouseLeave={() => setDrag(null)}
          >
            <defs>
              <pattern id={pattern} width={6} height={6} patternUnits="userSpaceOnUse">
                <rect width={6} height={6} fill="hsl(var(--background))" />
                <path d="M0 0L6 6M6 0L0 6" stroke="hsl(var(--muted-foreground))" strokeWidth={0.6} />
              </pattern>
            </defs>
            <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
            <XAxis
              dataKey="x"
              tickFormatter={(value) => (xAxis.format ?? numberLabel)(Number(value))}
              minTickGap={35}
              height={30}
              {...axisStyle}
            />
            <YAxis
              {...axisStyle}
              domain={yDomain ? [...yDomain] : [0, 'auto']}
              width={yAxis.width ?? (yAxis.label ? 56 : 44)}
              ticks={yAxis.ticks ? [...yAxis.ticks] : undefined}
              interval={yAxis.ticks ? 0 : 'preserveEnd'}
              tickFormatter={yAxis.format}
              allowDataOverflow={!!yDomain}
              label={
                yAxis.label
                  ? { value: yAxis.label, angle: -90, position: 'insideLeft', fill: axisStyle.stroke, fontSize: 11 }
                  : undefined
              }
            />
            <Tooltip
              isAnimationActive={false}
              cursor={{ fill: 'hsl(var(--muted))', fillOpacity: 0.5 }}
              allowEscapeViewBox={{ x: false, y: false }}
              wrapperStyle={tooltipWrapperStyle}
              contentStyle={tooltipStyle}
              labelFormatter={(value) => formatX(Number(value))}
              formatter={(value, name, item) => {
                const row = (item as { payload?: Datum }).payload
                if (name === 'gap') return row?.value == null ? [missingLabel, ''] : [null, null]
                return [value == null ? missingLabel : formatValue(Number(value)), label]
              }}
            />
            <Bar shape={marks.bar} dataKey="value" stackId="column" isAnimationActive={false} name={label}>
              {data.map((row) => (
                <Cell
                  key={row.x}
                  fill={fill(row)}
                  // Zoomed in, outline each column; dense, stroke it in its own colour so no hairline gaps show.
                  stroke={shown <= 72 ? 'hsl(var(--foreground))' : fill(row)}
                  strokeWidth={shown <= 72 ? 1 : 0.6}
                />
              ))}
            </Bar>
            <Bar
              shape={marks.bar}
              dataKey="gap"
              name="gap"
              stackId="column"
              isAnimationActive={false}
              fill={`url(#${pattern})`}
              fillOpacity={0.6}
            />
            {drag && (
              <ReferenceArea
                x1={Math.min(...drag)}
                x2={Math.max(...drag)}
                fill="hsl(var(--primary))"
                fillOpacity={0.12}
              />
            )}
            <Brush
              dataKey="x"
              height={32}
              startIndex={startIndex}
              endIndex={endIndex}
              travellerWidth={10}
              fill="hsl(var(--muted))"
              stroke="hsl(var(--muted-foreground))"
              tickFormatter={(value) => (formatNavigatorX ?? xAxis.format ?? numberLabel)(Number(value))}
              onChange={(value) => {
                if (value.startIndex === undefined || value.endIndex === undefined) return
                const first = data[value.startIndex]?.x,
                  last = data[value.endIndex]?.x
                if (first !== undefined && last !== undefined)
                  onRange(value.startIndex === 0 && value.endIndex === data.length - 1 ? null : [first, last])
              }}
            >
              <BarChart data={data} barCategoryGap={0}>
                <Bar shape={marks.bar} dataKey="value" isAnimationActive={false}>
                  {data.map((row) => (
                    <Cell key={row.x} fill={fill(row)} />
                  ))}
                </Bar>
              </BarChart>
            </Brush>
          </BarChart>
        )}
      </SizedChart>
    </div>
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
