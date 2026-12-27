import { choices, forRasters, param } from './shared.js'
import type { ToolParameter } from './types.js'

export const raster = (
  name = 'in_raster',
  label = 'Input raster',
  help = 'The raster to read.',
  more: Partial<ToolParameter> = {},
) => param(name, label, 'Raster Layer', help, more)
export const outRaster = (name = 'out_raster', label = 'Output raster') =>
  param(name, label, 'Raster Dataset', 'The new raster.', { output: true })
/** A raster that a tool makes besides, when it is given a name. */
export const extra = (name: string, label: string, help: string, more: Partial<ToolParameter> = {}) =>
  param(name, label, 'Raster Dataset', help, { output: true, optional: true, ...more })
export const factor = param(
  'z_factor',
  'Z factor',
  'Double',
  'What turns heights into the unit of the ground: 0.3048 for feet on metres.',
  { optional: true, default: '1' },
)
/** `what` is worked out on the flat map only. */
export const planarOnly = (what: string, name = 'method', label = 'Method') =>
  param(name, label, 'String', 'Whether it is worked out on the flat map or on the curved Earth.', {
    optional: true,
    default: 'PLANAR',
    choices: choices('PLANAR: Planar', `GEODESIC: Geodesic !${what} here are worked out on the flat map.`),
  })
/** An expression on the values of a raster. */
export const onValues = (help: string, from: string, optional?: true) =>
  param('where_clause', optional ? 'Expression' : 'Where clause', 'SQL Expression', help, {
    from: [from],
    ...(optional ? { optional } : {}),
  })
/** A table has no cells of its own to line up, but its cells are counted on a grid. */
export const forZones = forRasters.filter((name) => name !== 'geographicTransformations')
export const resampling = choices(
  'NEAREST: Nearest',
  'BILINEAR: Bilinear',
  'CUBIC: Cubic',
  'MAJORITY: Majority !Not worked out here.',
)
/** What tools work out of several cells. */
export const statistics = choices(
  'MEAN: Mean',
  'MAJORITY: Majority',
  'MAXIMUM: Maximum',
  'MEDIAN: Median',
  'MINIMUM: Minimum',
  'MINORITY: Minority',
  'PERCENTILE: Percentile',
  'RANGE: Range',
  'STD: Standard deviation',
  'SUM: Sum',
  'VARIETY: Variety',
)
/** What the Percentile statistic asks for besides. */
export const percentiles = (): ToolParameter[] => {
  const when = { name: 'statistics_type', is: ['PERCENTILE'] }
  return [
    param('percentile_value', 'Percentile value', 'Double', 'From 0, the lowest value, to 100, the highest.', {
      optional: true,
      default: '90',
      when,
    }),
    param(
      'percentile_interpolation_type',
      'Percentile interpolation type',
      'String',
      'What counts where the percentile falls between two values. Auto-detect takes the nearest for whole numbers and goes between them for others.',
      {
        optional: true,
        default: 'AUTO_DETECT',
        choices: choices('AUTO_DETECT: Auto-detect', 'NEAREST: Nearest', 'LINEAR: Linear'),
        when,
      },
    ),
  ]
}
