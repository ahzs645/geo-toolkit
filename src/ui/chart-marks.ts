import { createContext, useContext, type ComponentType, type ReactElement, type SVGProps } from 'react'

/** Optional drawing overrides. The surrounding chart keeps its scales, accessible
 * selection targets, tooltips and brushes. Coordinates are logical pixels. */
export interface ChartMarks {
  line?: ReactElement<SVGProps<SVGPathElement>>
  bar?: ReactElement<SVGProps<SVGPathElement>>
  axis?: { fontSize?: number; fontFamily?: string; stroke?: string; tickLine?: boolean; axisLine?: boolean }
  drawPoints?: (ctx: CanvasRenderingContext2D, points: readonly { x: number; y: number }[], radius: number) => void
  Measure?: ComponentType<{
    value: number | null | undefined
    min: number
    max: number
    vertical?: boolean
    color?: string
    opacity?: number
    title?: string
    className?: string
  }>
  Rect?: ComponentType<SVGProps<SVGRectElement>>
  Point?: ComponentType<SVGProps<SVGCircleElement>>
}
const ChartContext = createContext<ChartMarks>({})
export const ChartMarksProvider = ChartContext.Provider
export const useChartMarks = () => useContext(ChartContext)
