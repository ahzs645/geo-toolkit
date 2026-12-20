/** Supported visualization API; map-property adapters remain module-local. */
export { renderDonutSvg } from './donut.js'
export type { DonutOptions } from './donut.js'
export { numericExtent, plotBounds, rangeIndices } from './charts/geometry.js'
export type { XYDomain, XYSelection, NumericRange, PlotInsets } from './charts/geometry.js'
export { assignRing, ringSlots, layoutDonutRing } from './donutRing.js'
export type { RingPoint, RingSide, RingSlot, DonutRingLayout, DonutRingLayoutOptions } from './donutRing.js'
export type { ReportRow, ReportField, ReportDataset, ReportChartKind } from './reports/types.js'
export {
  pivotReport,
  validatePivotSpec,
  pivotAggregations,
  allowedAggregations,
  pivotLimits,
  type PivotSpec,
  type PivotResult,
  type PivotAxis,
  type PivotCell,
  type PivotAggregation,
} from './reports/pivot.js'
export { compileReportQuery } from './reports/query.js'
export {
  defaultReportRecipe,
  validateReportRecipe,
  runReport,
  reportDistribution,
  reportChartIssue,
  reportChartKinds,
  type ReportRecipe,
  type ReportResult,
} from './reports/report.js'
