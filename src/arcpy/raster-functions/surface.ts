import { choices, param } from '../system-tools/shared.js'
import { box, fn, number, raster } from './shared.js'

const z = (help = 'What turns heights into the unit of the ground: 0.3048 for feet on metres.') =>
  number('z_factor', 'Z Factor', help, 1)
const size = (scaling: string) => [
  number('pixel_size_power', 'Pixel Size Power', 'How fast the ground gets steeper as cells get larger.', 0.664, {
    when: { name: 'scaling', is: [scaling] },
  }),
  number('pixel_size_factor', 'Pixel Size Factor', 'How much the size of a cell counts.', 0.024, {
    when: { name: 'scaling', is: [scaling] },
  }),
]
const edge = box(
  'remove_edge_effect',
  'Disable default edge pixel interpolation',
  'Gives the cells beside the edge or a gap no value, in place of one worked out from the neighbours they have.',
)
const light = [
  number('azimuth', 'Azimuth', 'Where the light comes from, in degrees from north.', 315),
  number('altitude', 'Altitude', 'How high the light stands above the horizon, in degrees.', 45),
  param('scaling', 'Scaling', 'String', 'Whether the ground is made steeper where cells are large.', {
    default: 'NONE',
    choices: choices('NONE: None', 'ADJUSTED: Adjusted'),
  }),
  z(),
  ...size('ADJUSTED'),
  edge,
]
const Surface = 'Surface'
export const surface = [
  fn('Aspect', 'Aspect', Surface, 'Finds which way the ground faces, in degrees from north.', [
    raster('Heights of the ground.'),
  ]),
  fn(
    'AspectSlope',
    'Aspect-Slope',
    Surface,
    'Shows which way the ground faces as a hue, and how steep it is as its strength.',
    [raster('Heights of the ground.'), z()],
  ),
  fn('Curvature', 'Curvature', Surface, 'Finds how the ground bends: ridges above 0, valleys below.', [
    raster('Heights of the ground.'),
    param(
      'curvature_type',
      'Curvature Type',
      'String',
      'The bend of the ground in all, along the slope or across it.',
      {
        default: 'STANDARD',
        choices: choices('STANDARD: Standard', 'PROFILE: Profile', 'PLANFORM: Planform'),
      },
    ),
    z(),
  ]),
  fn('Hillshade', 'Hillshade', Surface, 'Shades the ground as if lit from one side.', [
    raster('Heights of the ground.'),
    param('hillshade_type', 'Hillshade Type', 'String', 'Light from one side, or from several.', {
      default: 'TRADITIONAL',
      choices: choices(
        'TRADITIONAL: Traditional',
        'MULTIDIRECTIONAL: Multidirectional !Esri does not say how it adds up its six lights.',
      ),
    }),
    ...light,
  ]),
  fn(
    'ShadedRelief',
    'Shaded Relief',
    Surface,
    'Colours the ground by its height and shades it, as red, green and blue.',
    [
      raster('Heights of the ground.'),
      param('color_scheme_type', 'Color Scheme Type', 'String', 'Where the colours come from.', {
        default: 'RAMP',
        choices: choices('RAMP: Color Ramp', 'COLORMAP: Colormap !Choose a color ramp here.'),
      }),
      param('color_ramp', 'Color Ramp', 'Color Ramp', 'The colours from the lowest height to the highest.'),
      ...light,
    ],
  ),
  fn('Slope', 'Slope', Surface, 'Finds how steep the ground is.', [
    raster('Heights of the ground.', { name: 'dem', label: 'DEM' }),
    param(
      'scaling',
      'Scaling',
      'String',
      'Degrees, or metres up for each 100 along. Scaled makes the ground steeper where cells are large.',
      {
        default: 'DEGREE',
        choices: choices('DEGREE: Degree', 'PERCENT_RISE: Percent Rise', 'SCALED: Scaled'),
      },
    ),
    z(),
    ...size('SCALED'),
    edge,
  ]),
]
