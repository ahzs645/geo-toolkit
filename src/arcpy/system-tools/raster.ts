import { check, choices, forRasters, forShapes, outFeatures, param, tool } from './shared.js'
import type { SystemTool, ToolParameter } from './types.js'

/**
 * Tools on rasters. One is declared like any other: `Raster Layer` for what it reads and `Raster Dataset` for what it
 * makes. `sa.Name` is called as its form does in ArcGIS, with a path for the output, so the output has a parameter:
 * `out_raster`, or the name the function `gp.Name` of the stand-in has for it.
 */
const input = param('in_raster', 'Input raster', 'Raster Layer', 'The raster to read, such as heights of the ground.')
const output = param('out_raster', 'Output raster', 'Raster Dataset', 'The new raster.', { output: true })
const factor = param(
  'z_factor',
  'Z factor',
  'Double',
  'What turns heights into the unit of the ground: 0.3048 for feet on metres.',
  {
    optional: true,
    default: '1',
  },
)
const method = param(
  'method',
  'Method',
  'String',
  'Whether the slope is worked out on the flat map or on the curved Earth.',
  {
    optional: true,
    default: 'PLANAR',
    choices: choices('PLANAR: Planar', 'GEODESIC: Geodesic !Surfaces here are worked out on the flat map.'),
  },
)
const contour: ToolParameter[] = [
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
]
export const rasterTools: SystemTool[] = [
  tool(
    'sa.Aspect',
    'Aspect',
    'Surface',
    'Finds which way the ground faces, in degrees from north.',
    [input, output, method],
    forRasters,
  ),
  tool('sa.Contour', 'Contour', 'Surface', 'Draws lines of equal height.', contour, forShapes),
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
      method,
    ],
    forRasters,
  ),
]
