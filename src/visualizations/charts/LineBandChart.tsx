import { useChartMarks } from '../../ui/chart-marks.js'
import type { ReactNode } from 'react'
import { LineBands } from '../../graph-kit/src/interactive/XY.js'
import { XYPlot } from './XYPlot.js'
import type { LineBandPoint, LineBandSeries, XYChartProps } from './types.js'

/** Raw lines or mean lines with supplied bounds. The host defines what a band means. */
export function LineBandChart<P extends LineBandPoint>({
  series,
  height,
  extent,
  label,
  xAxis = {},
  yAxis = {},
  zoom,
  onZoom,
  empty = 'No observations.',
  renderTooltip,
  highlightOnHover = false,
}: XYChartProps & {
  series: readonly LineBandSeries<P>[]
  renderTooltip?: (point: P, series: LineBandSeries<P>) => ReactNode
  /** Emphasize the nearest line and dim the others while inspecting an observation. */
  highlightOnHover?: boolean
}) {
  const { axis } = useChartMarks()
  if (!series.some((item) => item.points.length)) return <>{empty}</>
  const insets = { left: yAxis.width ?? (yAxis.label ? 68 : 45), right: 12, top: 8, bottom: xAxis.label ? 46 : 34 }
  return (
    <XYPlot height={height} insets={insets} extent={extent} label={label} zoom={zoom} onZoom={onZoom}>
      {(width, domain, drag) => (
        <LineBands
          {...{ width, domain, drag, height, insets, xAxis, yAxis, series, highlightOnHover, renderTooltip }}
          axisStyle={axis}
        />
      )}
    </XYPlot>
  )
}
