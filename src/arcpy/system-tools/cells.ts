import { check, choices, features, forRasters, forShapes, outFeatures, outTable, param, tool } from './shared.js'
import { factor, forZones, outRaster, percentiles, raster, statistics } from './shared-raster.js'
import type { SystemTool, ToolParameter } from './types.js'

const input = raster('in_raster', 'Input raster')
const classes = raster('in_raster', 'Input raster', 'A raster of whole numbers, such as classes.')
const output = outRaster()
const table = (name: string, label: string, help: string, more: Partial<ToolParameter>) =>
  param(name, label, 'Value Table', help, more)
const cellSize = (name: string, label: string, help: string) => param(name, label, 'Double', help, { optional: true })
const skip = (help: string) => check('ignore_nodata', 'Ignore NoData in calculations', ['DATA', 'NODATA'], true, help)
const cellCount = (help: string) => param('number_cells', 'Number of cells', 'Long', help)
const zones = (help: string) => param('zone_values', 'Zone values', 'Long', help, { multiple: true })
const method = (name: string, label: string) =>
  param(name, label, 'String', 'A cell at a time to all eight sides, or by straight-line distance.', {
    optional: true,
    default: 'MORPHOLOGICAL',
    choices: choices('MORPHOLOGICAL: Morphological', 'DISTANCE: Distance'),
  })

/** Spatial Analyst tools on classes, on several rasters at once, and at points. */
export const cellTools: SystemTool[] = [
  tool(
    'sa.TabulateArea',
    'Tabulate Area',
    'Zonal',
    'Works out how much of each class lies in each zone, as a table.',
    [
      param(
        'in_zone_data',
        'Input raster or feature zone data',
        'Raster Layer; Feature Layer',
        'The areas to count in: features, or a raster of whole numbers.',
      ),
      param('zone_field', 'Zone field', 'Field', 'The field that names the zones. Equal values are one zone.', {
        from: ['in_zone_data'],
      }),
      param(
        'in_class_data',
        'Input raster or feature class data',
        'Raster Layer; Feature Layer',
        'What is counted: a raster of classes, or features.',
      ),
      param('class_field', 'Class field', 'Field', 'The field that names the classes.', { from: ['in_class_data'] }),
      outTable('The new table, with a row for each zone.'),
      cellSize(
        'processing_cell_size',
        'Processing cell size',
        'The size of the cells to count. Without it: that of the raster, or the shorter side of the extent divided by 250.',
      ),
      check(
        'classes_as_rows',
        'Classes as rows in output table',
        ['CLASSES_AS_ROWS', 'CLASSES_AS_FIELDS'],
        false,
        'Gives each class in a zone a row of its own. Otherwise each class is a field.',
      ),
    ],
    forZones,
  ),
  tool(
    'sa.ExtractValuesToPoints',
    'Extract Values to Points',
    'Extraction',
    'Copies points with the value of the raster at each, in the field RASTERVALU.',
    [
      features('in_point_features', 'Input point features', 'The points.', { geometry: ['Point'] }),
      input,
      outFeatures('out_point_features', 'Output point features', 'The new points.'),
      check(
        'interpolate_values',
        'Interpolate values at the point locations',
        ['INTERPOLATE', 'NONE'],
        false,
        'Works out the value between the nearest four cells. Otherwise it is that of the cell the point lies in.',
      ),
      check(
        'add_attributes',
        'Append all the input raster attributes to the output point features',
        ['ALL', 'VALUE_ONLY'],
        false,
        'Adds the other fields of the raster’s table too.',
      ),
    ],
    forShapes,
  ),
  tool(
    'sa.ExtractMultiValuesToPoints',
    'Extract Multi Values to Points',
    'Extraction',
    'Adds the values of one or more rasters to the points themselves, each in a field.',
    [
      features('in_point_features', 'Input point features', 'The points. They get the new fields.', {
        geometry: ['Point'],
      }),
      table('in_rasters', 'Input rasters', 'The rasters, and what to call the field of each.', {
        columns: [
          { label: 'Raster', type: 'Raster' },
          { label: 'Output field name', type: 'Text' },
        ],
      }),
      check(
        'bilinear_interpolate_values',
        'Bilinear interpolation of values at point locations',
        ['BILINEAR', 'NONE'],
        false,
        'Works out the value between the nearest four cells. Otherwise it is that of the cell the point lies in.',
      ),
    ],
    forShapes,
    { effect: 'rows' },
  ),
  tool(
    'sa.CellStatistics',
    'Cell Statistics',
    'Local',
    'Gives each cell a statistic of its values in several rasters.',
    [
      param(
        'in_rasters_or_constants',
        'Input rasters or constant values',
        'Raster Layer; Constant',
        'The rasters, or numbers. Every band of a raster counts.',
        { multiple: true },
      ),
      output,
      param(
        'statistics_type',
        'Overlay statistic',
        'String',
        'What is worked out. Majority, minority and variety need rasters of whole numbers.',
        { optional: true, default: 'MEAN', choices: statistics },
      ),
      skip('Leaves out rasters without a value there. Otherwise such a cell gets no value.'),
      check(
        'process_as_multiband',
        'Process as multiband',
        ['MULTI_BAND', 'SINGLE_BAND'],
        false,
        'Works band by band, and gives a raster with as many bands.',
        { missing: 'Every band counts as a raster here, and the result has one.' },
      ),
      ...percentiles(),
    ],
    forRasters,
  ),
  tool(
    'sa.Combine',
    'Combine',
    'Local',
    'Gives each combination of values in several rasters a number of its own.',
    [param('in_rasters', 'Input rasters', 'Raster Layer', 'The rasters of whole numbers.', { multiple: true }), output],
    forRasters,
  ),
  tool(
    'sa.WeightedSum',
    'Weighted Sum',
    'Overlay',
    'Adds up rasters, each times its weight.',
    [
      table('in_rasters', 'Input rasters', 'The rasters, the field of each to use, and what to multiply it by.', {
        columns: [
          { label: 'Raster', type: 'Raster' },
          { label: 'Field', type: 'Text' },
          { label: 'Weight', type: 'Text' },
        ],
      }),
      output,
    ],
    forRasters,
  ),
  tool(
    'sa.Curvature',
    'Curvature',
    'Surface',
    'Works out how much the ground bends: above 0 on a hump, below 0 in a hollow.',
    [
      raster('in_raster', 'Input raster', 'The heights.'),
      outRaster('out_curvature_raster', 'Output curvature raster'),
      factor,
      param(
        'out_profile_curve_raster',
        'Output profile curve raster',
        'Raster Dataset',
        'How it bends down the slope: below 0 on a hump.',
        { output: true, optional: true },
      ),
      param(
        'out_plan_curve_raster',
        'Output plan curve raster',
        'Raster Dataset',
        'How it bends across the slope: above 0 on a hump.',
        { output: true, optional: true },
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.RegionGroup',
    'Region Group',
    'Generalization',
    'Gives each patch of joined cells a number of its own.',
    [
      classes,
      output,
      param('number_neighbors', 'Number of neighbors to use', 'String', 'Whether cells join at their corners too.', {
        optional: true,
        default: 'FOUR',
        choices: choices('FOUR: Four', 'EIGHT: Eight'),
      }),
      param(
        'zone_connectivity',
        'Zone grouping method',
        'String',
        'Whether only cells of the same value join, or cells of any value but the excluded one.',
        { optional: true, default: 'WITHIN', choices: choices('WITHIN: Within', 'CROSS: Cross') },
      ),
      check(
        'add_link',
        'Add link field to output',
        ['ADD_LINK', 'NO_LINK'],
        true,
        'Keeps the value that each patch had, in the field LINK.',
      ),
      param('excluded_value', 'Excluded value', 'Long', 'Cells with this value get 0 and join nothing.', {
        optional: true,
      }),
    ],
    forRasters,
  ),
  tool(
    'sa.BoundaryClean',
    'Boundary Clean',
    'Generalization',
    'Smooths the edges between classes.',
    [
      classes,
      output,
      param('sort_type', 'Sort type', 'String', 'Which class moves into the others where they meet.', {
        optional: true,
        default: 'NO_SORT',
        choices: choices('NO_SORT: Do not sort', 'DESCEND: Descending', 'ASCEND: Ascending'),
      }),
      check(
        'number_of_runs',
        'Run expansion and shrinking twice',
        ['TWO_WAY', 'ONE_WAY'],
        true,
        'Does it again the other way round.',
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.MajorityFilter',
    'Majority Filter',
    'Generalization',
    'Gives a cell the class that most of the cells around it share, where those lie side by side.',
    [
      classes,
      output,
      param('number_neighbors', 'Number of neighbors to use', 'String', 'The cells around that count.', {
        optional: true,
        default: 'FOUR',
        choices: choices('FOUR: Four', 'EIGHT: Eight'),
      }),
      param('majority_definition', 'Replacement threshold', 'String', 'How many of them have to agree.', {
        optional: true,
        default: 'MAJORITY',
        choices: choices('MAJORITY: Majority', 'HALF: Half'),
      }),
    ],
    forRasters,
  ),
  tool(
    'sa.Expand',
    'Expand',
    'Generalization',
    'Grows chosen classes into the cells around them.',
    [
      classes,
      output,
      cellCount('How far the classes grow, in cells.'),
      zones('The classes that grow. Others give way, and so does NoData.'),
      method('expand_method', 'Expand method'),
    ],
    forRasters,
  ),
  tool(
    'sa.Shrink',
    'Shrink',
    'Generalization',
    'Draws chosen classes back, and gives what they leave to the classes around them.',
    [
      classes,
      output,
      cellCount('How far the classes draw back, in cells.'),
      zones('The classes that draw back. Where two of them meet, nothing changes.'),
      method('shrink_method', 'Shrink method'),
    ],
    forRasters,
  ),
  tool(
    'sa.Nibble',
    'Nibble',
    'Generalization',
    'Replaces the cells that are NoData in a mask with the value of the nearest cell that is not.',
    [
      input,
      raster('in_mask_raster', 'Input raster mask', 'Its cells of NoData are the ones replaced.'),
      output,
      check(
        'nibble_values',
        'Use NoData values if they are the nearest neighbor',
        ['ALL_VALUES', 'DATA_ONLY'],
        true,
        'A cell becomes NoData where that is nearest. Otherwise it takes the nearest value.',
      ),
      check(
        'nibble_nodata',
        'Nibble NoData cells',
        ['PROCESS_NODATA', 'PRESERVE_NODATA'],
        false,
        'Replaces cells that are NoData in the input as well.',
      ),
      raster('in_zone_raster', 'Input zone raster', 'A cell takes only values of its own zone.', { optional: true }),
    ],
    forRasters,
  ),
  tool(
    'sa.Aggregate',
    'Aggregate',
    'Generalization',
    'Makes a coarser raster, each cell a statistic of the cells it covers.',
    [
      input,
      output,
      param('cell_factor', 'Cell factor', 'Long', 'How many cells go into one, along a side.'),
      param('aggregation_type', 'Aggregation technique', 'String', 'What is worked out.', {
        optional: true,
        default: 'SUM',
        choices: choices('SUM: Sum', 'MAXIMUM: Maximum', 'MEAN: Mean', 'MEDIAN: Median', 'MINIMUM: Minimum'),
      }),
      check(
        'extent_handling',
        'Expand extent if needed',
        ['EXPAND', 'TRUNCATE'],
        true,
        'Adds a larger cell at the top and right for cells that are left. Otherwise they are dropped.',
      ),
      skip('Leaves out cells without a value. Otherwise a larger cell with one gets no value.'),
    ],
    forRasters,
  ),
  tool(
    'sa.RescaleByFunction',
    'Rescale by Function',
    'Reclass',
    'Puts values on a scale, such as 1 to 10, by a line or a curve.',
    [
      input,
      output,
      param(
        'transformation_function',
        'Transformation function',
        'Transformation Function',
        'The curve. What is left empty is worked out from the raster.',
        { optional: true, default: 'MSSMALL # # # # # #' },
      ),
      param('from_scale', 'From scale', 'Double', 'The scale’s value for the least of the function.', {
        optional: true,
        default: '1',
      }),
      param('to_scale', 'To scale', 'Double', 'The scale’s value for the most of the function.', {
        optional: true,
        default: '10',
      }),
    ],
    forRasters,
  ),
]
