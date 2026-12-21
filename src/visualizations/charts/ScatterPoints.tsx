import { useChartMarks } from '../../ui/chart-marks.js'
import { ScatterLayer, type ScatterProps } from '../../graph-kit/src/interactive/Scatter.js'
import type { ScatterPoint } from '../../graph-kit/src/interactive/scatterIndex.js'
export type { ScatterPoint, ScatterSeries } from '../../graph-kit/src/interactive/scatterIndex.js'
export function ScatterPoints<P extends ScatterPoint>(props: Omit<ScatterProps<P>, 'drawPoints'>) {
  const { drawPoints } = useChartMarks()
  return <ScatterLayer {...props} drawPoints={drawPoints} />
}
