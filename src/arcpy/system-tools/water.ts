import { check, choices, forRasters, forShapes, outFeatures, param, tool } from './shared.js'
import { outRaster, raster } from './shared-raster.js'
import type { SystemTool } from './types.js'

const directions = raster(
  'in_flow_direction_raster',
  'Input flow direction raster',
  'What Flow Direction made of the filled heights.',
)
const d8 = { ...directions, label: 'Input D8 flow direction raster' }
const stream = raster(
  'in_stream_raster',
  'Input stream raster',
  'Cells of 1 or more where there is a stream, and no value elsewhere.',
)
const pourPoints = param(
  'in_pour_point_data',
  'Input raster or feature pour point data',
  'Raster Layer; Feature Layer',
  'Where the water comes together: points, or a raster with values at them.',
  { geometry: ['Point'] },
)
const pourField = param(
  'pour_point_field',
  'Pour point field',
  'Field',
  'The numbers that name the pour points. Without it, the first field of numbers counts, or else the row’s own number.',
  { optional: true, from: ['in_pour_point_data'], numbers: true },
)
/** Hydrology, after Fill, Flow Direction and Flow Accumulation in `raster.ts`. */
export const waterTools: SystemTool[] = [
  tool(
    'sa.FlowLength',
    'Flow Length',
    'Hydrology',
    'Measures how far the water of each cell runs, or how far it is up to the divide.',
    [
      directions,
      outRaster(),
      param(
        'direction_measurement',
        'Direction of measurement',
        'String',
        'Down to the outlet or sink, or up to the furthest cell that drains here.',
        {
          optional: true,
          default: 'DOWNSTREAM',
          choices: choices('DOWNSTREAM: Downstream', 'UPSTREAM: Upstream'),
        },
      ),
      raster(
        'in_weight_raster',
        'Input weight raster',
        'What a unit of length costs in each cell. With 1 divided by the speed, the result is the time.',
        { optional: true },
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.SnapPourPoint',
    'Snap Pour Point',
    'Hydrology',
    'Moves pour points to the cell nearby that the most water runs through.',
    [
      pourPoints,
      raster('in_accumulation_raster', 'Input accumulation raster', 'What Flow Accumulation made.'),
      outRaster(),
      param('snap_distance', 'Snap distance', 'Double', 'How far a point may move, in the unit of the map.'),
      pourField,
    ],
    forRasters,
  ),
  tool(
    'sa.Watershed',
    'Watershed',
    'Hydrology',
    'Finds the cells whose water runs through each pour point.',
    [d8, pourPoints, outRaster(), pourField],
    forRasters,
  ),
  tool(
    'sa.Basin',
    'Basin',
    'Hydrology',
    'Divides the ground into areas that each drain to one place at the edge or in a sink.',
    [
      d8,
      outRaster(),
      param(
        'analysis_target_device',
        'Target device for analysis',
        'String',
        'The part of the computer that does the work.',
        {
          optional: true,
          missing: 'This app always works on the processor.',
        },
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.StreamLink',
    'Stream Link',
    'Hydrology',
    'Gives each piece of stream between two meeting points its own number.',
    [stream, directions, outRaster()],
    forRasters,
  ),
  tool(
    'sa.StreamOrder',
    'Stream Order',
    'Hydrology',
    'Ranks streams by how many others run into them.',
    [
      stream,
      directions,
      outRaster(),
      param(
        'order_method',
        'Method of stream ordering',
        'String',
        'Strahler: the order rises where two streams of the same order meet. Shreve: the orders of the streams that meet are added.',
        {
          optional: true,
          default: 'STRAHLER',
          choices: choices('STRAHLER: Strahler', 'SHREVE: Shreve'),
        },
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.StreamToFeature',
    'Stream to Feature',
    'Hydrology',
    'Draws streams as lines that point downstream.',
    [
      stream,
      directions,
      outFeatures('out_polyline_features', 'Output polyline features', 'The new lines.'),
      check(
        'simplify',
        'Simplify polylines',
        ['SIMPLIFY', 'NO_SIMPLIFY'],
        true,
        'Leaves out corners that hardly matter.',
      ),
    ],
    forShapes,
  ),
]
