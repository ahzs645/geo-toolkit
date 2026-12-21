import { useChartMarks } from '../../ui/chart-marks.js'
import { Timeline, type TimelineProps } from '../../graph-kit/src/interactive/Timeline.js'
import { SizedChart } from './XYPlot.js'
import type { ReactNode } from 'react'
import type { ChartSeries } from './types.js'
import type { NumericRange } from './geometry.js'

export type TimelinePlotProps = Omit<TimelineProps, 'width' | 'height' | 'label' | 'axisStyle'> & {
  height?: number
  label?: string
  empty?: ReactNode
}
export function TimelinePlot({
  height = 330,
  label = 'Time series',
  empty = 'No observations.',
  ...props
}: TimelinePlotProps) {
  const { axis } = useChartMarks()
  if (!props.rows.length) return <>{empty}</>
  return (
    <div
      className="w-full min-w-0 text-muted-foreground [--gk-tooltip-bg:hsl(var(--popover))] [--gk-tooltip-fg:hsl(var(--popover-foreground))]"
      style={{ height }}
    >
      <SizedChart height={height}>
        {(width) => <Timeline {...props} width={width} height={height} label={label} axisStyle={axis} />}
      </SizedChart>
    </div>
  )
}
export function TimeSeriesChart(
  props: TimelinePlotProps & {
    series: readonly ChartSeries[]
    range: NumericRange
    onRange: (range: NumericRange) => void
  },
) {
  return <TimelinePlot {...props} />
}
