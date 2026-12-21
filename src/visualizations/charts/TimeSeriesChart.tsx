import { useChartMarks } from '../../ui/chart-marks.js'
import { useState, type ReactNode } from 'react'
import { Brush, CartesianGrid, Line, LineChart, ReferenceArea, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts'
import { SizedChart } from './XYPlot.js'
import { rangeIndices, type NumericRange } from './geometry.js'
import { axisStyle as baseAxisStyle, tooltipStyle, tooltipWrapperStyle, numberLabel } from './axes.js'
import type { ChartAxis, ChartBand, ChartReference, ChartSeries, TimelineRow } from './types.js'

/** Room the x-axis label adds under the ticks, and its gap above the navigator, in pixels. */
const X_LABEL_BAND = 24
const X_LABEL_GAP = 6

/** Controlled drag/brush range; hosts link the returned numeric interval to other plots. */
export function TimeSeriesChart({
  rows,
  series,
  range,
  onRange,
  height = 330,
  label = 'Time series',
  xAxis = {},
  yAxis = {},
  yDomain,
  formatValue = numberLabel,
  formatTooltipX,
  formatNavigatorX,
  showPoints = false,
  references = [],
  bands = [],
  empty = 'No observations.',
}: {
  rows: TimelineRow[]
  series: readonly ChartSeries[]
  range: NumericRange
  onRange: (range: NumericRange) => void
  height?: number
  label?: string
  xAxis?: ChartAxis
  yAxis?: ChartAxis
  /** Optional host-supplied Y domain; otherwise the visible observations determine the scale. */
  yDomain?: readonly [number, number]
  formatValue?: (value: number) => string
  formatTooltipX?: (value: number) => string
  formatNavigatorX?: (value: number) => string
  /** Show observation markers, useful for sparse or aggregated series. */
  showPoints?: boolean
  /** Opt-in threshold lines, drawn where the Y scale reaches them (see `ChartReference.extendScale`). */
  references?: readonly ChartReference[]
  /** Opt-in class bands behind the lines. They never change the Y scale. */
  bands?: readonly ChartBand[]
  empty?: ReactNode
}) {
  const marks = useChartMarks()
  const axisStyle = { ...baseAxisStyle, ...marks.axis }
  const [drag, setDrag] = useState<[number, number] | null>(null)
  if (!rows.length) return <>{empty}</>
  const [startIndex, endIndex] = rangeIndices(
    rows.map((row) => row.x),
    range,
  )
  return (
    <div className="w-full min-w-0" style={{ height }} role="img" aria-label={label}>
      <SizedChart height={height}>
        {(width) => (
          <LineChart
            key={`${rows.length}-${rows[0].x}-${rows[rows.length - 1].x}`}
            width={width}
            height={height}
            data={rows}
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
            <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
            <XAxis
              dataKey="x"
              type="number"
              domain={['dataMin', 'dataMax']}
              tickFormatter={xAxis.format}
              ticks={xAxis.ticks ? [...xAxis.ticks] : undefined}
              // The navigator starts where the axis band ends, so a label anchored to the band's bottom
              // edge sat on the navigator's top border. Leave the label a gap above it.
              height={xAxis.label ? 30 + X_LABEL_BAND : 30}
              label={
                xAxis.label
                  ? {
                      value: xAxis.label,
                      position: 'insideBottom',
                      offset: X_LABEL_GAP,
                      fill: axisStyle.stroke,
                      fontSize: 11,
                    }
                  : undefined
              }
              minTickGap={35}
              {...axisStyle}
            />
            <YAxis
              {...axisStyle}
              domain={yDomain ? [...yDomain] : ['auto', 'auto']}
              width={yAxis.width ?? (yAxis.label ? 72 : 60)}
              ticks={yAxis.ticks ? [...yAxis.ticks] : undefined}
              interval={yAxis.ticks ? 0 : 'preserveEnd'}
              tickFormatter={yAxis.format}
              label={
                yAxis.label
                  ? { value: yAxis.label, angle: -90, position: 'insideLeft', fill: axisStyle.stroke, fontSize: 11 }
                  : undefined
              }
            />
            <Tooltip
              isAnimationActive={false}
              allowEscapeViewBox={{ x: false, y: false }}
              wrapperStyle={tooltipWrapperStyle}
              contentStyle={tooltipStyle}
              labelFormatter={(value) => (formatTooltipX ?? xAxis.format ?? numberLabel)(Number(value))}
              formatter={(value, name) => [value == null ? 'Missing' : formatValue(Number(value)), name]}
            />
            {bands.map((band) => (
              <ReferenceArea
                key={`band-${band.id}`}
                y1={band.from ?? undefined}
                y2={band.to ?? undefined}
                fill={band.color}
                fillOpacity={band.opacity ?? 0.14}
                stroke="none"
                ifOverflow="hidden"
                label={
                  band.label
                    ? { value: band.label, position: 'insideRight', fill: axisStyle.stroke, fontSize: 10 }
                    : undefined
                }
              />
            ))}
            {references.map((reference) => (
              <ReferenceLine
                key={`reference-${reference.id}`}
                y={reference.value}
                stroke={reference.color ?? 'hsl(var(--muted-foreground))'}
                strokeDasharray={reference.dashed === false ? undefined : '5 4'}
                strokeWidth={1.25}
                ifOverflow={reference.extendScale ? 'extendDomain' : 'hidden'}
                label={{
                  value: reference.label,
                  position: 'insideTopLeft',
                  fill: reference.color ?? axisStyle.stroke,
                  fontSize: 10,
                }}
              />
            ))}
            {series.map((item) => (
              <Line
                shape={marks.line}
                key={item.id}
                dataKey={item.id}
                name={item.label}
                stroke={item.color}
                strokeWidth={1.8}
                dot={showPoints ? { r: 3, fill: item.color, strokeWidth: 0 } : false}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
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
              tickFormatter={formatNavigatorX ?? xAxis.format}
              onChange={(value) => {
                if (value.startIndex === undefined || value.endIndex === undefined) return
                const first = rows[value.startIndex]?.x,
                  last = rows[value.endIndex]?.x
                if (first !== undefined && last !== undefined)
                  onRange(value.startIndex === 0 && value.endIndex === rows.length - 1 ? null : [first, last])
              }}
            >
              <LineChart data={rows}>
                {series.map((item) => (
                  <Line
                    shape={marks.line}
                    key={item.id}
                    dataKey={item.id}
                    stroke={item.color}
                    dot={showPoints ? { r: 2, fill: item.color, strokeWidth: 0 } : false}
                    connectNulls={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </Brush>
          </LineChart>
        )}
      </SizedChart>
    </div>
  )
}
