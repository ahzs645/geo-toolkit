import { useChartMarks } from '../../ui/chart-marks.js'
import type { ReactNode } from 'react'
import { XYFrame } from '../../graph-kit/src/interactive/XY.js'
import { XYPlot } from './XYPlot.js'
import { ScatterPoints, type ScatterPoint, type ScatterSeries } from './ScatterPoints.js'
import type { XYChartProps } from './types.js'
/** Canvas points retain every supplied observation; SVG axes stay small even for large series. */
export function ScatterPlot<P extends ScatterPoint>({
  series,
  height,
  extent,
  label,
  xAxis = {},
  yAxis = {},
  zoom,
  onZoom,
  empty = 'No observations.',
  identityLine = false,
  radius,
  opacity,
  hitRadius,
  renderTooltip,
}: XYChartProps & {
  series: readonly ScatterSeries<P>[]
  identityLine?: boolean
  radius?: number
  opacity?: number
  hitRadius?: number
  renderTooltip?: (point: P, color: string) => ReactNode
}) {
  const { axis } = useChartMarks()
  if (!series.some((item) => item.points.length)) return <>{empty}</>
  const insets = { left: yAxis.width ?? (yAxis.label ? 68 : 45), right: 12, top: 8, bottom: 46 }
  return (
    <XYPlot height={height} insets={insets} extent={extent} label={label} zoom={zoom} onZoom={onZoom}>
      {(width, domain, drag) => (
        <div className="relative" style={{ width, height }}>
          <XYFrame {...{ width, height, domain, drag, insets, identityLine, xAxis, yAxis }} axisStyle={axis} />
          <ScatterPoints
            {...{ width, height, domain, insets, radius, opacity, hitRadius, series, renderTooltip }}
            dragging={Boolean(drag)}
          />
        </div>
      )}
    </XYPlot>
  )
}
