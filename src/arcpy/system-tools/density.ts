import { choices, features, forRasters, param, tool } from './shared.js'
import { outRaster } from './shared-raster.js'
import type { SystemTool, ToolParameter } from './types.js'

const output = outRaster()
const population = (from: string) =>
  param('population_field', 'Population field', 'Field', 'How often each one counts. Without it, once.', {
    optional: true,
    from: [from],
    numbers: true,
  })
const cells = param(
  'cell_size',
  'Output cell size',
  'Double',
  'The size of the new cells. Without it, the shorter side of the extent divided by 250.',
  { optional: true },
)
const units = param(
  'area_unit_scale_factor',
  'Area units',
  'String',
  'The area the density is for. Without it: square kilometers for a map in meters, square miles for one in feet.',
  {
    optional: true,
    choices: choices(
      'SQUARE_MAP_UNITS: Square map units',
      'SQUARE_MILES: Square miles',
      'SQUARE_KILOMETERS: Square kilometers',
      'ACRES: Acres',
      'HECTARES: Hectares',
      'SQUARE_YARDS: Square yards',
      'SQUARE_FEET: Square feet',
      'SQUARE_INCHES: Square inches',
      'SQUARE_METERS: Square meters',
      'SQUARE_CENTIMETERS: Square centimeters',
      'SQUARE_MILLIMETERS: Square millimeters',
    ),
  },
)
const radius = (help: string): ToolParameter =>
  param('search_radius', 'Search radius', 'Double', help, { optional: true })
const about = (name: string) =>
  `Works out how close together ${name} are: how much of them lies round each cell, for an area.`

/** Spatial Analyst's Density tools, and those that work out a surface between points. */
export const densityTools: SystemTool[] = [
  tool(
    'sa.KernelDensity',
    'Kernel Density',
    'Density',
    'Spreads each point or line over the ground round it, most where it lies, and adds that up to a smooth density.',
    [
      features('in_features', 'Input point or polyline features', 'The points or lines.', {
        geometry: ['Point', 'Polyline'],
      }),
      population('in_features'),
      output,
      cells,
      radius(
        'How far each one is spread, in the units of the map. Without it, a radius that suits how the points lie, by Silverman’s rule.',
      ),
      units,
      param('out_cell_values', 'Output cell values', 'String', 'Whether the values are for an area or for a cell.', {
        optional: true,
        default: 'DENSITIES',
        choices: choices('DENSITIES: Densities', 'EXPECTED_COUNTS: Expected counts'),
      }),
      param('method', 'Method', 'String', 'How distances are measured.', {
        optional: true,
        default: 'PLANAR',
        choices: choices('PLANAR: Planar', 'GEODESIC: Geodesic !Project the points first.'),
      }),
      param(
        'in_barriers',
        'Input barrier features',
        'Feature Layer',
        'Lines or polygons that nothing spreads across.',
        {
          optional: true,
          missing: 'Barriers are not worked out here.',
        },
      ),
    ],
    forRasters,
  ),
  tool(
    'sa.PointDensity',
    'Point Density',
    'Density',
    about('points'),
    [
      features('in_point_features', 'Input point features', 'The points.', { geometry: ['Point'] }),
      population('in_point_features'),
      output,
      cells,
      param(
        'neighborhood',
        'Neighborhood',
        'Neighborhood',
        'The area round each cell that is counted. Without it, a circle of a thirtieth of the shorter side of the extent.',
        { optional: true },
      ),
      units,
    ],
    forRasters,
  ),
  tool(
    'sa.LineDensity',
    'Line Density',
    'Density',
    about('lines'),
    [
      features('in_polyline_features', 'Input polyline features', 'The lines.', { geometry: ['Polyline'] }),
      population('in_polyline_features'),
      output,
      cells,
      radius(
        'The circle round each cell that is counted, in the units of the map. Without it, a thirtieth of the shorter side of the extent.',
      ),
      units,
    ],
    forRasters,
  ),
  tool(
    'sa.Idw',
    'IDW',
    'Interpolation',
    'Works out a surface from values at points. Nearer points count for more.',
    [
      features('in_point_features', 'Input point features', 'The points.', { geometry: ['Point'] }),
      param('z_field', 'Z value field', 'Field', 'The values, such as heights.', {
        from: ['in_point_features'],
        numbers: true,
      }),
      output,
      cells,
      param('power', 'Power', 'Double', 'The higher, the more the nearest points count.', {
        optional: true,
        default: '2',
      }),
      param(
        'search_radius',
        'Search radius',
        'Search Radius',
        'Which points count for a cell: a number of the nearest, or all within a distance.',
        { optional: true, default: 'VARIABLE 12' },
      ),
      param(
        'in_barrier_polyline_features',
        'Input barrier polyline features',
        'Feature Layer',
        'Lines that no point counts across.',
        { optional: true, missing: 'Barriers are not worked out here.' },
      ),
    ],
    forRasters,
  ),
]
