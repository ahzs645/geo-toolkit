import { check, param } from './shared.js'
import type { ToolParameter } from './types.js'

const exact = 'The tools here use the exact coordinates.'
/**
 * The settings of the tools, as parameters: what a form's Environments tab shows for a tool's `settings`. Those with
 * `missing` are only shown, with the reason.
 */
export const systemSettings: readonly ToolParameter[] = [
  param(
    'outputCoordinateSystem',
    'Output Coordinate System',
    'Coordinate System',
    'The system the results are in, and the work is done in.',
    {
      optional: true,
      group: 'Output Coordinates',
    },
  ),
  param('geographicTransformations', 'Geographic Transformations', 'String', 'How to go from one datum to another.', {
    optional: true,
    group: 'Output Coordinates',
    missing: 'The best one for the area is taken.',
  }),
  param('extent', 'Extent', 'Extent', 'Only features that touch this rectangle are used. They are not cut.', {
    optional: true,
    group: 'Processing Extent',
  }),
  param('XYResolution', 'XY Resolution', 'Linear Unit', 'The smallest step between coordinates.', {
    optional: true,
    group: 'XY Resolution and Tolerance',
    missing: exact,
  }),
  param('XYTolerance', 'XY Tolerance', 'Linear Unit', 'How close corners may be to count as the same.', {
    optional: true,
    group: 'XY Resolution and Tolerance',
    missing: exact,
  }),
  param(
    'cellSize',
    'Cell Size',
    'String',
    'The size of the cells, or the raster that has it. Without it, the coarsest input counts.',
    {
      optional: true,
      group: 'Raster Analysis',
    },
  ),
  param(
    'mask',
    'Mask',
    'Raster Layer; Feature Layer',
    'Cells outside this layer, or without a value in this raster, get no value.',
    {
      optional: true,
      group: 'Raster Analysis',
    },
  ),
  param('snapRaster', 'Snap Raster', 'Raster Layer', 'The raster whose cells the new ones line up with.', {
    optional: true,
    group: 'Raster Analysis',
  }),
  check(
    'qualifiedFieldNames',
    'Maintain fully qualified field names',
    ['QUALIFIED', 'UNQUALIFIED'],
    true,
    'Fields of a joined table keep its name before their own.',
    { group: 'Fields', missing: 'Joined fields always keep it here.' },
  ),
  param('parallelProcessingFactor', 'Parallel Processing Factor', 'String', 'How many processes share the work.', {
    optional: true,
    group: 'Parallel Processing',
    missing: 'A tool runs in one process in the browser.',
  }),
  param('configKeyword', 'Output CONFIG Keyword', 'String', 'How a database stores the data.', {
    optional: true,
    group: 'Geodatabase',
    missing: 'Geodatabases here have no storage settings.',
  }),
]
