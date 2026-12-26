import { check, choices, forRasters, forShapes, outFeatures, param, tool } from './shared.js'
import { extra, outRaster, planarOnly, raster } from './shared-raster.js'
import type { SystemTool, ToolParameter } from './types.js'

const either = (name: string, label: string, help: string, more: Partial<ToolParameter> = {}) =>
  param(name, label, 'Raster Layer; Feature Layer', help, more)
const from = 'What to measure from: features, or the cells of a raster that have a value.'
const source = either('in_source_data', 'Input raster or feature source data', from)
const most = param('maximum_distance', 'Maximum distance', 'Double', 'Cells further away get no value.', {
  optional: true,
})
const cellSize = param(
  'cell_size',
  'Output cell size',
  'Double',
  'The size of the new cells. Without it: that of the source raster, or the shorter side of the features’ extent divided by 250.',
  { optional: true },
)
const sourceField = (label = 'Source field') =>
  param(
    'source_field',
    label,
    'Field',
    'The whole numbers that name the sources. Without it, the first field of whole numbers counts, or else the row’s own number.',
    { optional: true, from: ['in_source_data'], numbers: true },
  )
const valueRaster = raster(
  'in_value_raster',
  'Input value raster',
  'Whole numbers that name the sources, instead of a field.',
  { optional: true },
)

const straight = (barrierWhy = 'Distances here go straight. Distance Accumulation goes round barriers.') => [
  planarOnly('Distances', 'distance_method', 'Distance Method'),
  either('in_barrier_data', 'Input raster or feature barrier data', 'What to go round.', {
    optional: true,
    missing: barrierWhy,
  }),
  extra('out_back_direction_raster', 'Out back direction raster', 'The direction to the next cell on the way.', {
    missing: barrierWhy,
  }),
]
const euclidean = (what: 'Distance' | 'Allocation' | 'Direction', about: string, params: ToolParameter[]) =>
  tool('sa.Euc' + what, 'Euclidean ' + what, 'Distance', about, params, forRasters)
const outDistance = extra('out_distance_raster', 'Output distance raster', 'How far the nearest source is.')
const outDirection = extra(
  'out_direction_raster',
  'Output direction raster',
  'The bearing to the nearest source: 90 is east, 360 north, and 0 the source itself.',
)

const reason = 'Cost is worked out here from the cost raster and barriers alone.'
const surface = raster('in_surface_raster', 'Input Surface Raster', 'Heights, to measure along the slope.', {
  optional: true,
  missing: reason,
})
const vertical = 'Costs Relative to Vertical Movement'
const horizontal = 'Costs Relative to Horizontal Movement'
const characteristics = 'Characteristics of the Sources'
const factors = [
  raster('in_vertical_raster', 'Input Vertical Raster', 'Heights, for what it costs to go up and down.', {
    optional: true,
    group: vertical,
    missing: reason,
  }),
  param('vertical_factor', 'Vertical Factor', 'String', 'What each angle up or down costs.', {
    optional: true,
    group: vertical,
    missing: reason,
  }),
  raster('in_horizontal_raster', 'Input Horizontal Raster', 'A direction in each cell, such as of the wind.', {
    optional: true,
    group: horizontal,
    missing: reason,
  }),
  param('horizontal_factor', 'Horizontal Factor', 'String', 'What each angle from that direction costs.', {
    optional: true,
    group: horizontal,
    missing: reason,
  }),
]
const nature = (multiplier: string) => [
  param('source_initial_accumulation', 'Initial Accumulation', 'Double', 'The cost that a source starts with.', {
    optional: true,
    group: characteristics,
    missing: 'Every source starts at 0 here.',
  }),
  param('source_maximum_accumulation', 'Maximum Accumulation', 'Double', 'The cost at which a source stops.', {
    optional: true,
    group: characteristics,
    missing: 'Sources go on to the edge here. Set Null takes out what costs too much.',
  }),
  param('source_cost_multiplier', multiplier, 'Double', 'What the costs are multiplied by.', {
    optional: true,
    group: characteristics,
    missing: 'Multiply the cost raster with Raster Calculator instead.',
  }),
  param('source_direction', 'Travel Direction', 'String', 'Whether the traveller goes from the sources or to them.', {
    optional: true,
    group: characteristics,
    missing: 'It only matters with vertical and horizontal factors.',
  }),
]
const sources = either('in_source_data', 'Input Raster or Feature Sources', from)
const barriers = either('in_barrier_data', 'Input Raster or Feature Barriers', 'What to go round.', { optional: true })
const cost = raster('in_cost_raster', 'Input Cost Raster', 'What a unit of length costs in each cell. Without it, 1.', {
  optional: true,
})
const outBack = extra(
  'out_back_direction_raster',
  'Output Back Direction Raster',
  'The bearing to go back by, for Optimal Path As Line.',
)
const outOrigin = [
  extra(
    'out_source_direction_raster',
    'Output Source Direction Raster',
    'The bearing to the source each cell belongs to.',
  ),
  extra('out_source_location_raster', 'Output Source Location Raster', 'The row and column of that source.', {
    missing: 'Distance Allocation says which source it is.',
  }),
]

const destination = (label: string) =>
  either('in_destination_data', label, 'Where the paths start: features, or cells with a value.')
const destinationField = (label: string) =>
  param('destination_field', label, 'Field', 'The whole numbers that name the destinations.', {
    optional: true,
    from: ['in_destination_data'],
    numbers: true,
  })
const pathType = (label: string, first: string) =>
  param(
    'path_type',
    label,
    'String',
    'A path from the cheapest cell of each destination, from the cheapest of all, or from every cell.',
    {
      optional: true,
      default: first,
      choices: choices('EACH_ZONE: Each zone', 'BEST_SINGLE: Best single', 'EACH_CELL: Each cell'),
    },
  )
const wayBack = [
  raster('in_distance_accumulation_raster', 'Input Distance Accumulation Raster', 'What Distance Accumulation made.'),
  raster(
    'in_back_direction_raster',
    'Input Back Direction or Flow Direction Raster',
    'The back directions made with it, or a flow direction raster.',
  ),
]

const older = [
  ['source_cost_multiplier', 'Multiplier to apply to costs'],
  ['source_start_cost', 'Start cost'],
  ['source_resistance_rate', 'Accumulative cost resistance rate'],
  ['source_capacity', 'Capacity'],
  ['source_direction', 'Travel direction'],
].map(([name, label]) =>
  param(name, label, 'String', 'How the sources differ from each other.', {
    optional: true,
    group: 'Source Characteristics',
    missing: 'Every source starts at 0 and travels alike here.',
  }),
)
const costRaster = raster(
  'in_cost_raster',
  'Input cost raster',
  'What a unit of length costs in each cell. It has to be more than 0.',
)
const outLink = extra(
  'out_backlink_raster',
  'Output backlink raster',
  'The neighbour that comes next on the way back, for Cost Path.',
)
const legacy = 'Distance/Legacy'

const regions = (label: string) =>
  either('in_regions', label, 'What to connect: features, or the zones of a raster of whole numbers.')
const outConnections = outFeatures('out_feature_class', 'Output Optimal Connection Lines', 'The least costly network.')
const outNeighbors = (label: string): ToolParameter => ({
  ...outFeatures('out_neighbor_paths', label, 'The cheapest way between every two regions that are neighbours.'),
  optional: true,
})

export const travelTools: SystemTool[] = [
  tool(
    'sa.DistanceAccumulation',
    'Distance Accumulation',
    'Distance',
    'Finds the least cost, or the distance, from each cell to a source, round barriers.',
    [
      sources,
      outRaster('out_distance_accumulation_raster', 'Output Distance Accumulation Raster'),
      barriers,
      surface,
      cost,
      outBack,
      ...outOrigin,
      ...factors,
      ...nature('Costs Multiplier'),
      planarOnly('Distances', 'distance_method', 'Distance Method'),
    ],
    forRasters,
  ),
  tool(
    'sa.DistanceAllocation',
    'Distance Allocation',
    'Distance',
    'Finds which source each cell reaches at the least cost.',
    [
      sources,
      outRaster('out_distance_allocation_raster', 'Output Distance Allocation Raster'),
      barriers,
      surface,
      cost,
      extra('out_distance_accumulation_raster', 'Output Distance Accumulation Raster', 'The cost to get there.'),
      outBack,
      ...outOrigin,
      sourceField('Source Field'),
      ...factors,
      ...nature('Multiplier to Apply to Costs'),
      planarOnly('Distances', 'distance_method', 'Distance Method'),
    ],
    forRasters,
  ),
  tool(
    'sa.OptimalPathAsLine',
    'Optimal Path As Line',
    'Distance',
    'Draws the cheapest way from each destination to a source.',
    [
      destination('Input Raster or Feature Destinations'),
      ...wayBack,
      outFeatures('out_polyline_features', 'Output Optimal Path as Line', 'The new lines.'),
      destinationField('Destination Field'),
      pathType('Path Type', 'EACH_ZONE'),
      check(
        'create_network_paths',
        'Create Network Paths',
        ['NETWORK_PATHS', 'DESTINATIONS_TO_SOURCES'],
        false,
        'Draws what paths share only once.',
        { missing: 'Each path here goes all the way to its source.' },
      ),
    ],
    forShapes,
  ),
  tool(
    'sa.OptimalPathAsRaster',
    'Optimal Path As Raster',
    'Distance',
    'Counts, for each cell, the cheapest ways that go through it.',
    [
      destination('Input Raster or Feature Destinations'),
      ...wayBack,
      outRaster('out_path_accumulation_raster', 'Output Optimal Path as Raster'),
      destinationField('Destination Field'),
      pathType('Path Type', 'EACH_ZONE'),
    ],
    forRasters,
  ),
  tool(
    'sa.OptimalRegionConnections',
    'Optimal Region Connections',
    'Distance',
    'Finds the least costly network of paths that joins all regions, such as patches of habitat.',
    [
      regions('Input Raster or Feature Regions'),
      outConnections,
      barriers,
      cost,
      outNeighbors('Output Neighboring Connection Lines'),
      planarOnly('Distances', 'distance_method', 'Distance Method'),
      param(
        'connections_within_regions',
        'Connections Within Regions',
        'String',
        'Whether paths go on inside a region to where the others enter it, or stop at its edge.',
        {
          optional: true,
          default: 'GENERATE_CONNECTIONS',
          choices: choices('GENERATE_CONNECTIONS: Generate connections', 'NO_CONNECTIONS: No connections'),
        },
      ),
    ],
    forShapes,
  ),
  euclidean('Distance', 'Finds how far each cell is from the nearest source.', [
    source,
    outRaster('out_distance_raster', 'Output distance raster'),
    most,
    cellSize,
    outDirection,
    ...straight(),
  ]),
  euclidean('Allocation', 'Finds which source is nearest to each cell.', [
    source,
    outRaster('out_allocation_raster', 'Output allocation raster'),
    most,
    valueRaster,
    cellSize,
    sourceField(),
    outDistance,
    outDirection,
    ...straight(),
  ]),
  euclidean('Direction', 'Finds the bearing from each cell to the nearest source.', [
    source,
    outRaster('out_direction_raster', 'Output direction raster'),
    most,
    cellSize,
    outDistance,
    ...straight(),
  ]),
  tool(
    'sa.CostDistance',
    'Cost Distance',
    legacy,
    'Finds the least cost to a source, going from cell to neighbouring cell.',
    [source, costRaster, outRaster('out_distance_raster', 'Output distance raster'), most, outLink, ...older],
    forRasters,
  ),
  tool(
    'sa.CostAllocation',
    'Cost Allocation',
    legacy,
    'Finds which source each cell reaches at the least cost, going from cell to neighbouring cell.',
    [
      source,
      costRaster,
      outRaster('out_allocation_raster', 'Output allocation raster'),
      most,
      valueRaster,
      sourceField(),
      extra('out_distance_raster', 'Output distance raster', 'The cost to get there.'),
      outLink,
      ...older,
    ],
    forRasters,
  ),
  tool(
    'sa.CostBackLink',
    'Cost Back Link',
    legacy,
    'Finds the neighbour that comes next on the cheapest way to a source.',
    [
      source,
      costRaster,
      outRaster('out_backlink_raster', 'Output backlink raster'),
      most,
      extra('out_distance_raster', 'Output distance raster', 'The cost to get there.'),
      ...older,
    ],
    forRasters,
  ),
  tool(
    'sa.CostPath',
    'Cost Path',
    legacy,
    'Marks the cells of the cheapest way from each destination to a source.',
    [
      destination('Input raster or feature destination data'),
      raster('in_cost_distance_raster', 'Input cost distance raster', 'What Cost Distance made.'),
      raster(
        'in_cost_backlink_raster',
        'Input cost backlink raster',
        'The backlink raster made with it, or a flow direction raster.',
      ),
      outRaster(),
      pathType('Path type', 'EACH_CELL'),
      destinationField('Destination field'),
      check(
        'force_flow_direction_convention',
        'Force flow direction convention for backlink raster',
        ['FLOW_DIRECTION', 'INPUT_RANGE'],
        false,
        'Reads the backlink raster as flow directions, though its values are 8 or less.',
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.CostConnectivity',
    'Cost Connectivity',
    legacy,
    'Finds the least costly network of paths that joins all regions. Optimal Region Connections does more.',
    [
      regions('Input raster or feature region data'),
      costRaster,
      { ...outConnections, label: 'Output feature class' },
      outNeighbors('Output feature class of neighboring connections'),
    ],
    forShapes,
  ),
]
