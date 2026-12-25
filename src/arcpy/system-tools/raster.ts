import { check, choices, forRasters, forShapes, outFeatures, outTable, param, tool } from './shared.js'
import { factor, forZones, onValues, outRaster, planarOnly, raster } from './shared-raster.js'
import type { SystemTool, ToolParameter } from './types.js'

/**
 * Spatial Analyst's tools. One is declared like any other: `Raster Layer` for what it reads and `Raster Dataset` for
 * what it makes. `sa.Name` is called as its form does in ArcGIS, with a path for the output, so the output has a
 * parameter: `out_raster`, or the name the function `gp.Name` of the stand-in has for it.
 */
const input = raster()
const output = outRaster()
const heights = raster('in_surface_raster', 'Input surface raster', 'Heights of the ground.')
const constant = (name: string, label: string, help: string, more: Partial<ToolParameter> = {}) =>
  param(name, label, 'Raster Layer; Constant', help, more)
const test = raster(
  'in_conditional_raster',
  'Input conditional raster',
  'The raster to test. Without an expression, every value but 0 is true.',
)
const D8 = choices(
  'D8: D8',
  'MFD: MFD !Water runs to one neighbour here.',
  'DINF: DINF !Water runs to one neighbour here.',
)

const surface: SystemTool[] = [
  tool(
    'sa.Aspect',
    'Aspect',
    'Surface',
    'Finds which way the ground faces, in degrees from north.',
    [input, output, planarOnly('Surfaces')],
    forRasters,
  ),
  tool(
    'sa.Contour',
    'Contour',
    'Surface',
    'Draws lines of equal height.',
    [
      input,
      outFeatures('out_polyline_features', 'Output feature class', 'The new lines.'),
      param('contour_interval', 'Contour interval', 'Double', 'The height from one line to the next.'),
      param('base_contour', 'Base contour', 'Double', 'A height that has a line. The others count from it.', {
        optional: true,
        default: '0',
      }),
      factor,
      param('contour_type', 'Contour type', 'String', 'Lines, or the areas between them.', {
        optional: true,
        default: 'CONTOUR',
        choices: choices(
          'CONTOUR: Contour',
          'CONTOUR_POLYGON: Contour polygon !Only lines are made here.',
          'CONTOUR_SHELL: Contour shell !Only lines are made here.',
          'CONTOUR_SHELL_UP: Contour shell up !Only lines are made here.',
        ),
      }),
    ],
    forShapes,
  ),
  tool(
    'sa.Hillshade',
    'Hillshade',
    'Surface',
    'Shades the ground as if lit from one side.',
    [
      input,
      output,
      param('azimuth', 'Azimuth', 'Double', 'Where the light comes from, in degrees from north.', {
        optional: true,
        default: '315',
      }),
      param('altitude', 'Altitude', 'Double', 'How high the light stands above the horizon, in degrees.', {
        optional: true,
        default: '45',
      }),
      check('model_shadows', 'Model shadows', ['SHADOWS', 'NO_SHADOWS'], false, 'Lets hills throw shadows on others.', {
        missing: 'Only the shade of a slope itself is worked out here.',
      }),
      factor,
    ],
    forRasters,
  ),
  tool(
    'sa.Slope',
    'Slope',
    'Surface',
    'Finds how steep the ground is.',
    [
      input,
      output,
      param('output_measurement', 'Output measurement', 'String', 'Degrees, or metres up for each 100 along.', {
        optional: true,
        default: 'DEGREE',
        choices: choices('DEGREE: Degree', 'PERCENT_RISE: Percent rise'),
      }),
      factor,
      planarOnly('Surfaces'),
    ],
    forRasters,
  ),
  tool(
    'sa.Viewshed',
    'Viewshed',
    'Surface',
    'Counts, for each cell, the observers that can see it.',
    [
      input,
      param(
        'in_observer_features',
        'Input point or polyline observer features',
        'Feature Layer',
        'Where the observers stand. A field OFFSETA has the height of their eyes; without it, 1 unit.',
        { geometry: ['Point', 'Polyline'] },
      ),
      output,
      factor,
      check(
        'curvature_correction',
        'Use earth curvature corrections',
        ['CURVED_EARTH', 'FLAT_EARTH'],
        false,
        'Lets far ground sink below the horizon.',
      ),
      param('refractivity_coefficient', 'Refractivity coefficient', 'Double', 'How much the air bends light.', {
        optional: true,
        default: '0.13',
        when: { name: 'curvature_correction', is: ['true'] },
      }),
    ],
    forRasters,
  ),
]

const conditional: SystemTool[] = [
  tool(
    'sa.Con',
    'Con',
    'Conditional',
    'Gives each cell one of two values, by a test.',
    [
      test,
      onValues('Such as VALUE > 100. Without it, every value but 0 is true.', 'in_conditional_raster', true),
      constant(
        'in_true_raster_or_constant',
        'Input true raster or constant value',
        'What a cell gets when it is true.',
      ),
      constant(
        'in_false_raster_or_constant',
        'Input false raster or constant value',
        'What the other cells get. Without it, they get no value.',
        { optional: true },
      ),
      output,
    ],
    forRasters,
    { page: 'con-' },
  ),
  tool(
    'sa.SetNull',
    'Set Null',
    'Conditional',
    'Takes the value from cells that meet a test, and gives the others one.',
    [
      test,
      onValues('Which cells lose their value, such as VALUE < 0.', 'in_conditional_raster', true),
      constant(
        'in_false_raster_or_constant',
        'Input false raster or constant value',
        'What the cells get that do not meet the test.',
      ),
      output,
    ],
    forRasters,
  ),
]

const cells: SystemTool[] = [
  tool(
    'sa.RasterCalculator',
    'Raster Calculator',
    'Map Algebra',
    'Works out a new raster from others, cell by cell.',
    [
      param(
        'expression',
        'Map algebra expression',
        'Raster Calculator Expression',
        'Rasters by their names in double quotes, with numbers, operators and tools: "slope" <= 10. A comparison gives 1 where it is true and 0 elsewhere. Put parentheses round each comparison that & or | joins.',
      ),
      outRaster('output_raster'),
    ],
    forRasters,
  ),
  tool(
    'sa.IsNull',
    'Is Null',
    'Math Logical',
    'Gives 1 to cells without a value and 0 to the others.',
    [input, output],
    forRasters,
  ),
  tool(
    'sa.Reclassify',
    'Reclassify',
    'Reclass',
    'Gives values, or ranges of them, new values.',
    [
      input,
      param('reclass_field', 'Reclass field', 'Field', 'The field with the values to change.', {
        from: ['in_raster'],
        default: 'Value',
      }),
      param(
        'remap',
        'Reclassification',
        'Remap',
        'The new value for each range, or for each value. A value on the end of two ranges belongs to the lower one.',
        { from: ['in_raster'] },
      ),
      output,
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
    'sa.Slice',
    'Slice',
    'Reclass',
    'Divides the values into zones, numbered from low to high.',
    [
      input,
      output,
      param('number_zones', 'Number of output zones', 'Long', 'How many zones there are.'),
      param('slice_type', 'Slice method', 'String', 'How the zones are divided.', {
        optional: true,
        default: 'EQUAL_INTERVAL',
        choices: choices(
          'EQUAL_INTERVAL: Equal interval',
          'EQUAL_AREA: Equal area',
          ...[
            'NATURAL_BREAKS: Natural breaks',
            'STANDARD_DEVIATION: Standard deviation (mean-centered)',
            'STANDARD_DEVIATION_MEAN_BREAK: Standard deviation (mean as a break)',
            'DEFINED_INTERVAL: Defined interval',
            'GEOMETRIC_INTERVAL: Geometric interval',
          ].map((text) => text + ' !Use Classify in the Reclassify tool.'),
        ),
      }),
      param('base_output_zone', 'Starting value for output', 'Long', 'The number of the lowest zone.', {
        optional: true,
        default: '1',
      }),
      param('nodata_to_value', 'Change NoData to value for output', 'Long', 'A number for cells without a value.', {
        optional: true,
        missing: 'Cells without a value stay so here. Reclassify gives them one.',
      }),
    ],
    forRasters,
  ),
  tool(
    'sa.FocalStatistics',
    'Focal Statistics',
    'Neighborhood',
    'Gives each cell a statistic of the cells around it.',
    [
      input,
      output,
      param('neighborhood', 'Neighborhood', 'Neighborhood', 'The cells around each one that count.', {
        optional: true,
        default: 'Rectangle 3 3 CELL',
      }),
      param(
        'statistics_type',
        'Statistics type',
        'String',
        'What is worked out. Variety needs a raster of whole numbers.',
        {
          optional: true,
          default: 'MEAN',
          choices: choices(
            'MEAN: Mean',
            'MAJORITY: Majority !Not worked out here.',
            'MAXIMUM: Maximum',
            'MEDIAN: Median',
            'MINIMUM: Minimum',
            'MINORITY: Minority !Not worked out here.',
            'PERCENTILE: Percentile !Not worked out here.',
            'RANGE: Range',
            'STD: Standard deviation',
            'SUM: Sum',
            'VARIETY: Variety',
          ),
        },
      ),
      check(
        'ignore_nodata',
        'Ignore NoData in calculations',
        ['DATA', 'NODATA'],
        true,
        'Leaves out cells without a value. Otherwise a cell near one gets no value.',
      ),
    ],
    forRasters,
  ),
]

const extraction: SystemTool[] = [
  tool(
    'sa.ExtractByAttributes',
    'Extract by Attributes',
    'Extraction',
    'Keeps the cells whose values meet an expression.',
    [input, onValues('Which cells to keep, such as VALUE > 100.', 'in_raster'), output],
    forRasters,
  ),
  tool(
    'sa.ExtractByMask',
    'Extract by Mask',
    'Extraction',
    'Keeps the cells that a layer or another raster covers.',
    [
      input,
      param(
        'in_mask_data',
        'Input raster or feature mask data',
        'Raster Layer; Feature Layer',
        'What covers the cells to keep. A cell counts where its centre does.',
      ),
      output,
      param('extraction_area', 'Extraction Area', 'String', 'The cells under the mask, or the others.', {
        optional: true,
        default: 'INSIDE',
        choices: choices('INSIDE: Inside', 'OUTSIDE: Outside'),
      }),
    ],
    forRasters,
  ),
]

const zonalStatistics = choices(
  'MEAN: Mean',
  'MAJORITY: Majority',
  'MAXIMUM: Maximum',
  'MEDIAN: Median',
  'MINIMUM: Minimum',
  'MINORITY: Minority',
  'PERCENTILE: Percentile !Not worked out here.',
  'RANGE: Range',
  'STD: Standard deviation',
  'SUM: Sum',
  'VARIETY: Variety',
)
const moreZonal = choices(
  'MIN_MAX: Minimum and Maximum',
  'MEAN_STD: Mean and Standard deviation',
  'MIN_MAX_MEAN: Minimum, Maximum, and Mean',
)
const zonal = tool(
  'sa.ZonalStatisticsAsTable',
  'Zonal Statistics as Table',
  'Zonal',
  'Summarizes the values of a raster in each zone, as a table.',
  [
    param(
      'in_zone_data',
      'Input Raster or Feature Zone Data',
      'Raster Layer; Feature Layer',
      'The areas to summarize in: features, or a raster of whole numbers.',
    ),
    param('zone_field', 'Zone Field', 'Field', 'The field that names the zones. Equal values are one zone.', {
      from: ['in_zone_data'],
    }),
    raster('in_value_raster', 'Input Value Raster', 'The values to summarize.'),
    outTable('The new table, with a row for each zone.'),
    check(
      'ignore_nodata',
      'Ignore NoData in Calculations',
      ['DATA', 'NODATA'],
      true,
      'Leaves out cells without a value. Otherwise a zone with one gets no row.',
    ),
    param('statistics_type', 'Statistics Type', 'String', 'What is worked out.', {
      optional: true,
      default: 'ALL',
      choices: [...choices('ALL: All'), ...zonalStatistics, ...moreZonal],
    }),
    check(
      'process_as_multidimensional',
      'Process as Multidimensional',
      ['ALL_SLICES', 'CURRENT_SLICE'],
      false,
      'Takes every slice of a multidimensional raster.',
      { missing: 'Rasters here have one slice.' },
    ),
    check(
      'circular_calculation',
      'Calculate Circular Statistics',
      ['CIRCULAR', 'ARITHMETIC'],
      false,
      'Treats values as directions, where 359 is next to 0.',
      { missing: 'Values here are plain numbers.' },
    ),
  ],
  forZones,
)

const zonalRaster = tool(
  'sa.ZonalStatistics',
  'Zonal Statistics',
  'Zonal',
  'Summarizes the values of a raster in each zone, and gives every cell of the zone the result.',
  [
    param(
      'in_zone_data',
      'Input Raster or Feature Zone Data',
      'Raster Layer; Feature Layer',
      'The areas to summarize in: features, or a raster of whole numbers.',
    ),
    param('zone_field', 'Zone Field', 'Field', 'The field that names the zones. Equal values are one zone.', {
      from: ['in_zone_data'],
    }),
    raster('in_value_raster', 'Input Value Raster', 'The values to summarize.'),
    outRaster('out_raster', 'Output Raster'),
    param('statistics_type', 'Statistics Type', 'String', 'What is worked out.', {
      optional: true,
      default: 'MEAN',
      choices: zonalStatistics,
    }),
    check(
      'ignore_nodata',
      'Ignore NoData in Calculations',
      ['DATA', 'NODATA'],
      true,
      'Leaves out cells without a value. Otherwise a zone with one is NoData.',
    ),
  ],
  forRasters,
)

const weighted = tool(
  'sa.WeightedOverlay',
  'Weighted Overlay',
  'Overlay',
  'Puts rasters of classes on one scale and adds them up, each by its influence.',
  [
    param(
      'in_weighted_overlay_table',
      'Weighted overlay table',
      'Weighted Overlay Table',
      'The rasters, how much each counts in percent, and the place of its values on the scale. Restricted keeps a cell out, whatever the other rasters say.',
    ),
    output,
  ],
  forRasters,
)

const least = { optional: true, group: 'Advanced' } as const
const topo = (call: string, toolset: string) =>
  tool(
    call,
    'Topo to Raster',
    toolset,
    'Makes a raster of heights from points, contours and water, on which water runs off.',
    [
      param(
        'in_topo_features',
        'Input feature data',
        'Topo Features',
        'The layers to use, what each is, and the field with its heights. A stream runs the way it is drawn.',
      ),
      outRaster('out_surface_raster', 'Output surface raster'),
      param('cell_size', 'Output cell size', 'Double', 'The side of a cell. Left empty, a 250th of the shorter side.', {
        optional: true,
      }),
      param('extent', 'Output extent', 'Extent', 'The area of the raster. Left empty, that of all inputs.', {
        optional: true,
      }),
      param('Margin', 'Margin in cells', 'Long', 'How far past the output heights still count.', {
        optional: true,
        default: '20',
      }),
      param(
        'minimum_z_value',
        'Smallest z value to be used in interpolation',
        'Double',
        'The surface goes no lower. Left empty, 20 percent under the lowest height.',
        { optional: true },
      ),
      param(
        'maximum_z_value',
        'Largest z value to be used in interpolation',
        'Double',
        'The surface goes no higher. Left empty, 20 percent over the highest height.',
        { optional: true },
      ),
      param('enforce', 'Drainage enforcement', 'String', 'Whether sinks are opened, so that water runs off.', {
        optional: true,
        default: 'ENFORCE',
        choices: choices('ENFORCE: Enforce', 'NO_ENFORCE: Do not enforce', 'ENFORCE_WITH_SINK: Enforce with sink'),
      }),
      param('data_type', 'Primary type of input data', 'String', 'What most heights come from.', {
        optional: true,
        default: 'CONTOUR',
        choices: choices('CONTOUR: Contour', 'SPOT: Spot'),
      }),
      param('maximum_iterations', 'Maximum number of iterations', 'Long', 'How often sinks are looked for.', {
        ...least,
        default: '20',
      }),
      param('roughness_penalty', 'Roughness penalty', 'Double', 'How much steep ground is avoided.', {
        ...least,
        missing: 'The surface here bends as little as it can.',
      }),
      param(
        'discrete_error_factor',
        'Discretisation error factor',
        'Double',
        'More makes the surface smoother and lets it miss the heights by more.',
        { ...least, default: '1' },
      ),
      param('vertical_standard_error', 'Vertical standard error', 'Double', 'How far the heights may be off.', {
        ...least,
        default: '0',
      }),
      param('tolerance_1', 'Tolerance 1', 'Double', 'How far a height may be moved to let water out.', least),
      param('tolerance_2', 'Tolerance 2', 'Double', 'How high a ridge may be cut to let water out.', least),
      param('out_stream_features', 'Output stream polyline features', 'Feature Class', 'The ways of the water.', {
        optional: true,
        output: true,
        group: 'Optional outputs',
      }),
      param('out_sink_features', 'Output remaining sink point features', 'Feature Class', 'The sinks that are left.', {
        optional: true,
        output: true,
        group: 'Optional outputs',
      }),
    ],
    forRasters,
  )

const distance = tool(
  'sa.EucDistance',
  'Euclidean Distance',
  'Distance',
  'Finds how far each cell is from the nearest source.',
  [
    param(
      'in_source_data',
      'Input raster or feature source data',
      'Raster Layer; Feature Layer',
      'What to measure from: features, or the cells of a raster that have a value.',
    ),
    outRaster('out_distance_raster', 'Output distance raster'),
    param('maximum_distance', 'Maximum distance', 'Double', 'Cells further away get no value.', { optional: true }),
    param(
      'cell_size',
      'Output cell size',
      'Double',
      'The size of the new cells. Without it: that of the source raster, or the shorter side of the features’ extent divided by 250.',
      { optional: true },
    ),
    param('out_direction_raster', 'Output direction raster', 'Raster Dataset', 'The direction to the nearest source.', {
      output: true,
      optional: true,
      missing: 'Only the distance is worked out here.',
    }),
    planarOnly('Distances', 'distance_method', 'Distance Method'),
    param(
      'in_barrier_data',
      'Input raster or feature barrier data',
      'Raster Layer; Feature Layer',
      'What to go round.',
      {
        optional: true,
        missing: 'Distances here go straight.',
      },
    ),
    param(
      'out_back_direction_raster',
      'Out back direction raster',
      'Raster Dataset',
      'The direction to the next cell on the way.',
      { output: true, optional: true, missing: 'Only the distance is worked out here.' },
    ),
  ],
  forRasters,
)

const hydrology: SystemTool[] = [
  tool(
    'sa.Fill',
    'Fill',
    'Hydrology',
    'Fills hollows, so water can run off every cell.',
    [
      heights,
      outRaster('out_surface_raster', 'Output surface raster'),
      param('z_limit', 'Z limit', 'Double', 'The deepest hollow to fill.', {
        optional: true,
        missing: 'Every hollow is filled here.',
      }),
    ],
    forRasters,
  ),
  tool(
    'sa.FlowDirection',
    'Flow Direction',
    'Hydrology',
    'Finds which neighbour each cell drains to.',
    [
      heights,
      outRaster('out_flow_direction_raster', 'Output flow direction raster'),
      check(
        'force_flow',
        'Force all edge cells to flow outward',
        ['FORCE', 'NORMAL'],
        false,
        'Lets water leave at the edge everywhere.',
      ),
      param('out_drop_raster', 'Output drop raster', 'Raster Dataset', 'How steep the way down is, in percent.', {
        output: true,
        optional: true,
      }),
      param('flow_direction_type', 'Flow direction type', 'String', 'How water is shared among neighbours.', {
        optional: true,
        default: 'D8',
        choices: D8,
      }),
    ],
    forRasters,
  ),
  tool(
    'sa.FlowAccumulation',
    'Flow Accumulation',
    'Hydrology',
    'Counts the cells that drain through each cell.',
    [
      raster('in_flow_direction_raster', 'Input flow direction raster', 'What Flow Direction made.'),
      outRaster('out_accumulation_raster', 'Output accumulation raster'),
      raster('in_weight_raster', 'Input weight raster', 'How much each cell counts for. Without it, 1.', {
        optional: true,
      }),
      param('data_type', 'Output data type', 'String', 'The kind of numbers.', {
        optional: true,
        default: 'FLOAT',
        choices: choices('FLOAT: Float', 'INTEGER: Integer', 'DOUBLE: Double !Use Float.'),
      }),
      param('flow_direction_type', 'Input flow direction type', 'String', 'The kind of flow direction raster.', {
        optional: true,
        default: 'D8',
        choices: D8,
      }),
    ],
    forRasters,
  ),
]

export const rasterTools: SystemTool[] = [
  ...surface,
  ...conditional,
  ...cells,
  ...extraction,
  zonal,
  zonalRaster,
  weighted,
  topo('sa.TopoToRaster', 'Interpolation'),
  distance,
  ...hydrology,
]
