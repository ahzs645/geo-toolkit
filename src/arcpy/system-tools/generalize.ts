import {
  check,
  choices,
  features,
  forRasters,
  forShapes,
  outFeatures,
  outTable,
  param,
  separator,
  statisticColumns,
  tool,
} from './shared.js'
import { outRaster, raster } from './shared-raster.js'
import type { SystemTool } from './types.js'

const input = raster('in_raster', 'Input Raster')
const notes = 'Not worked out here.'
const tolerance = (label: string, help: string) => param('tolerance', label, 'Linear Unit', help)
const barriers = (missing: string) =>
  param('in_barriers', 'Input Barriers Layers', 'Feature Layer', 'Layers that the new shapes do not cross.', {
    optional: true,
    multiple: true,
    missing,
  })
const errors = param('error_option', 'Handling Topological Errors', 'String', 'What to do where new shapes cross.', {
  optional: true,
  default: 'NO_CHECK',
  choices: choices(
    'NO_CHECK: Do not check for topological errors',
    `FLAG_ERRORS: Flag topological errors !${notes}`,
    `RESOLVE_ERRORS: Resolve topological errors !${notes}`,
  ),
})
const smoothing = param('algorithm', 'Smoothing Algorithm', 'String', 'How the corners are rounded.', {
  default: 'PAEK',
  choices: choices(
    'PAEK: Polynomial Approximation with Exponential Kernel (PAEK)',
    `BEZIER_INTERPOLATION: Bezier interpolation !${notes}`,
  ),
})
const simplifying = param('algorithm', 'Simplification Algorithm', 'String', 'Which corners go.', {
  default: 'POINT_REMOVE',
  choices: choices(
    'POINT_REMOVE: Retain critical points (Douglas-Peucker)',
    `BEND_SIMPLIFY: Retain critical bends (Wang-Müller) !${notes}`,
    `WEIGHTED_AREA: Retain weighted effective areas (Zhou-Jones) !${notes}`,
    'EFFECTIVE_AREA: Retain effective areas (Visvalingam-Whyatt)',
  ),
})
const critical = tolerance(
  'Simplification Tolerance',
  'How far a line may move from its corners. For effective areas, its square is the smallest triangle that three corners make.',
)
const collapsed = check(
  'collapsed_point_option',
  'Keep collapsed points',
  ['KEEP_COLLAPSED_POINTS', 'NO_KEEP'],
  true,
  'Makes a layer of points, with _Pnt after its name, for the features that are left out as too small.',
)
const lines = features('in_features', 'Input Features', 'The lines.', { geometry: ['Polyline'] })
const polygons = features('in_features', 'Input Features', 'The polygons.', { geometry: ['Polygon'] })
/** Simpler and smoother shapes, and small tools of other toolboxes that published toolboxes call. */
export const generalizeTools: SystemTool[] = [
  tool(
    'cartography.SmoothLine',
    'Smooth Line',
    'Generalization',
    'Rounds the corners of lines.',
    [
      lines,
      outFeatures(),
      smoothing,
      tolerance('Smoothing Tolerance', 'The length of the piece of line that decides about each new point.'),
      errors,
      barriers('Take away the barriers, or split the lines there first.'),
    ],
    forShapes,
  ),
  tool(
    'cartography.SmoothPolygon',
    'Smooth Polygon',
    'Generalization',
    'Rounds the corners of polygons. Neighbours stay joined.',
    [
      polygons,
      outFeatures(),
      smoothing,
      tolerance('Smoothing Tolerance', 'The length of the piece of outline that decides about each new point.'),
      errors,
      param('in_barriers', 'Input Barriers Layers', 'Feature Layer', 'Layers that the new outlines do not cross.', {
        optional: true,
        multiple: true,
      }),
    ],
    forShapes,
  ),
  tool(
    'cartography.SimplifyLine',
    'Simplify Line',
    'Generalization',
    'Takes away corners that a line does not need.',
    [
      lines,
      outFeatures(),
      simplifying,
      critical,
      collapsed,
      barriers('Lines here can cross a barrier when they get simpler.'),
      errors,
    ],
    forShapes,
  ),
  tool(
    'cartography.SimplifyPolygon',
    'Simplify Polygon',
    'Generalization',
    'Takes away corners that an outline does not need. Neighbours stay joined.',
    [
      polygons,
      outFeatures(),
      simplifying,
      critical,
      param('minimum_area', 'Minimum Area', 'Areal Unit', 'Polygons that are smaller afterwards are left out.', {
        optional: true,
      }),
      errors,
      collapsed,
      barriers('Outlines here can cross a barrier when they get simpler.'),
    ],
    forShapes,
  ),
  tool(
    'management.UnsplitLine',
    'Unsplit Line',
    'Features',
    'Joins lines that meet end to end, where no third one does.',
    [
      lines,
      outFeatures(),
      param('dissolve_field', 'Dissolve Fields', 'Field', 'Only lines with equal values here are joined.', {
        optional: true,
        multiple: true,
        from: ['in_features'],
      }),
      param('statistics_fields', 'Statistics Fields', 'Value Table', 'What to work out for each new line.', {
        optional: true,
        from: ['in_features'],
        columns: statisticColumns,
      }),
      separator,
    ],
    forShapes,
  ),
  tool(
    'analysis.Frequency',
    'Frequency',
    'Statistics',
    'Counts how often each value, or set of values, is in a table.',
    [
      param('in_table', 'Input Table', 'Table View', 'The table, or layer, to count.'),
      outTable(),
      param('frequency_fields', 'Frequency Field(s)', 'Field', 'The fields whose values are counted.', {
        multiple: true,
        from: ['in_table'],
      }),
      param('summary_fields', 'Summary Field(s)', 'Field', 'Numbers to add up for each value.', {
        optional: true,
        multiple: true,
        from: ['in_table'],
        numbers: true,
      }),
    ],
    [],
  ),
  tool(
    'management.Shift',
    'Shift',
    'Projections and Transformations',
    'Moves a raster by a distance. Its cells stay as they are.',
    [
      input,
      outRaster('out_raster', 'Output Raster Dataset'),
      param('x_value', 'Shift X Coordinates by', 'Double', 'How far to the right, in map units. Below 0: to the left.'),
      param('y_value', 'Shift Y Coordinates by', 'Double', 'How far up. Below 0: down.'),
      raster('in_snap_raster', 'Input Snap Raster', 'Lines the cells up with those of this raster.', {
        optional: true,
      }),
    ],
    [],
  ),
  tool(
    'sa.ReclassByTable',
    'Reclass by Table',
    'Reclass',
    'Gives ranges of values new values, as the rows of a table say.',
    [
      raster(),
      param('in_remap_table', 'Input remap table', 'Table View', 'The table with the ranges and their new values.'),
      ...(
        [
          ['from_value_field', 'From value field', 'The field with the lowest value of each range.'],
          [
            'to_value_field',
            'To value field',
            'The field with the highest. A value on the end of two ranges belongs to the lower one.',
          ],
          ['output_value_field', 'Output value field', 'The field with the new value, a whole number.'],
        ] as const
      ).map(([name, label, help]) => param(name, label, 'Field', help, { from: ['in_remap_table'], numbers: true })),
      outRaster(),
      check(
        'missing_values',
        'Change missing values to NoData',
        ['NODATA', 'DATA'],
        false,
        'Takes the value from cells that no row covers. Otherwise they keep it.',
      ),
    ],
    forRasters,
  ),
  tool(
    'conversion.RasterToASCII',
    'Raster to ASCII',
    'From Raster',
    'Writes the cells of a raster into a text file.',
    [
      raster(),
      param('out_ascii_file', 'Output ASCII raster file', 'File', 'The new file.', { output: true, ending: 'asc' }),
    ],
    [],
  ),
]
