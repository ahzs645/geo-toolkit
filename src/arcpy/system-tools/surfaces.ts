import { check, choices, features, forRasters, forShapes, outFeatures, outTable, param, tool } from './shared.js'
import { factor, outRaster, raster } from './shared-raster.js'
import type { SystemTool, ToolParameter } from './types.js'

/** 3D Analyst's tools: heights from a raster for features, and what the ground between them is like. */
const surface = raster('in_surface', 'Input Surface', 'The raster with the heights of the ground.')
const pyramid = param(
  'pyramid_level_resolution',
  'Pyramid Level Resolution',
  'Double',
  'How coarse a terrain dataset is read.',
  { optional: true, default: '0', missing: 'Only terrain datasets have pyramid levels.' },
)
const distance = param(
  'sample_distance',
  'Sampling Distance',
  'Double',
  'How far apart heights are read along lines, in the units of the map. Without it, the size of a cell.',
  { optional: true },
)
const forTins = 'Works on TIN surfaces, which are not here.'
const method = (nearest?: string) =>
  param('method', 'Interpolation Method', 'String', 'How a height is worked out between the centres of cells.', {
    optional: true,
    default: 'BILINEAR',
    choices: choices(
      'BILINEAR: Bilinear',
      ...(nearest ? ['NEAREST: Nearest Neighbor !' + nearest] : []),
      'LINEAR: Linear !' + forTins,
      'NATURAL_NEIGHBORS: Natural Neighbors !' + forTins,
    ),
  })
const slopes = [
  'MIN_SLOPE: Minimum Slope (lines and polygons)',
  'MAX_SLOPE: Maximum Slope (lines and polygons)',
  'AVG_SLOPE: Average Slope (lines and polygons)',
]
const properties = (help: string, ...all: string[]): ToolParameter =>
  param('out_property', 'Output Property', 'String', help, { multiple: true, choices: choices(...all) })
const height = (name: string, label: string, from: string) =>
  param(
    name,
    label,
    'Field',
    'Where the heights are. Left empty, they come from the shapes, or from a field called Spot, Z, Z_Value, Height, Elev, Elevation or Contour.',
    { optional: true, from: [from], numbers: true },
  )

export const surfaceTools: SystemTool[] = [
  tool(
    'ddd.InterpolateShape',
    'Interpolate Shape',
    '3D Features',
    'Gives features the heights of the ground under them.',
    [
      surface,
      features('in_feature_class', 'Input Features', 'The points, lines or polygons to put on the surface.'),
      outFeatures('out_feature_class', 'Output Feature Class', 'The new layer, whose shapes have heights.'),
      distance,
      factor,
      method('Heights here are worked out between the centres of cells.'),
      check(
        'vertices_only',
        'Interpolate Vertices Only',
        ['VERTICES_ONLY', 'DENSIFY'],
        false,
        'Heights only at the corners that are there, without new ones between them.',
      ),
      pyramid,
    ],
    forShapes,
  ),
  tool(
    'ddd.FeatureTo3DByAttribute',
    'Feature To 3D By Attribute',
    '3D Features',
    'Gives features the heights that are in a field.',
    [
      features('in_features', 'Input Features', 'The features that get heights.'),
      outFeatures('out_feature_class', 'Output Feature Class', 'The new layer, whose shapes have heights.'),
      param('height_field', 'Height Field', 'Field', 'The height of each feature.', {
        from: ['in_features'],
        numbers: true,
      }),
      param(
        'to_height_field',
        'To Height Field',
        'Field',
        'For lines: the height they end at. They start at the first.',
        { optional: true, from: ['in_features'], numbers: true },
      ),
    ],
    forShapes,
  ),
  tool(
    'ddd.SurfaceVolume',
    'Surface Volume',
    'Area and Volume',
    'Works out the area and the volume between the ground and a level plane.',
    [
      surface,
      param('out_text_file', 'Output Text File', 'File', 'The numbers as text. Each run adds a line.', {
        output: true,
        optional: true,
        ending: 'txt',
      }),
      param(
        'reference_plane',
        'Reference Plane',
        'String',
        'Whether the ground over the plane counts, or that under it.',
        {
          optional: true,
          default: 'ABOVE',
          choices: choices('ABOVE: Above the Plane', 'BELOW: Below the Plane'),
        },
      ),
      param(
        'base_z',
        'Plane Height',
        'Double',
        'How high the plane lies. Without it, at the lowest ground, or at the highest for what is below.',
        { optional: true },
      ),
      factor,
      pyramid,
    ],
    ['extent'],
  ),
  tool(
    'ddd.CutFill',
    'Cut Fill',
    'Area and Volume',
    'Finds where ground was taken away and where it was added, and how much. In the table of the output, a volume above 0 was cut and one below 0 filled.',
    [
      raster('in_before_surface', 'Input before raster surface', 'The ground as it was.'),
      raster('in_after_surface', 'Input after raster surface', 'The ground as it is afterwards.'),
      outRaster(),
      factor,
    ],
    forRasters,
  ),
  tool(
    'ddd.StackProfile',
    'Stack Profile',
    '3D Intersections',
    'Makes a table of the heights along lines, for a profile chart.',
    [
      features('in_line_features', 'Input Line Features', 'The lines to follow.', { geometry: ['Polyline'] }),
      raster('profile_targets', 'Profile Targets', 'The rasters whose heights are read.', { multiple: true }),
      outTable('Distances and heights: a row for each step.'),
      param('out_graph', 'Output Graph Name', 'String', 'The name of a chart.', {
        optional: true,
        missing: 'Make a line chart from the table instead.',
      }),
    ],
    ['extent'],
  ),
  tool(
    'ddd.AddSurfaceInformation',
    'Add Surface Information',
    'Statistics',
    'Adds fields to a layer for the height, length, area and slope of the ground under each feature.',
    [
      features('in_feature_class', 'Input Features', 'The layer that gets the fields.'),
      surface,
      properties(
        'What to add. Slopes are in percent. Lengths and areas are measured along the ground.',
        'Z: Z (points)',
        'Z_MIN: Minimum Z',
        'Z_MAX: Maximum Z',
        'Z_MEAN: Mean Z',
        'SURFACE_AREA: Surface Area (polygons)',
        'SURFACE_LENGTH: Surface Length (lines)',
        ...slopes,
      ),
      method(),
      distance,
      factor,
      pyramid,
      param(
        'noise_filtering',
        'Noise Filtering',
        'Double',
        'Parts of a line that are shorter than this, or of an area that are smaller, do not count for slopes.',
        { optional: true },
      ),
    ],
    ['extent'],
    { effect: 'rows' },
  ),
  tool(
    'ddd.AddZInformation',
    'Add Z Information',
    'Statistics',
    'Adds fields to a layer for the heights of its own shapes.',
    [
      features('in_feature_class', 'Input Features', 'A layer whose shapes have heights.'),
      properties(
        'What to add. Slopes are in percent, along lines and round the edge of polygons.',
        'Z: Spot Z (points)',
        'POINT_COUNT: Point Count (multipoints)',
        'Z_MIN: Lowest Z',
        'Z_MAX: Highest Z',
        'Z_MEAN: Average Z',
        'LENGTH_3D: 3-Dimensional Length (lines and polygons)',
        'VERTEX_COUNT: Vertex Count (lines and polygons)',
        ...slopes,
      ),
      param('noise_filtering', 'Noise Filtering', 'Double', 'Parts shorter than this do not count for slopes.', {
        optional: true,
      }),
    ],
    ['extent'],
    { effect: 'rows' },
  ),
  tool(
    'ddd.ConstructSightLines',
    'Construct Sight Lines',
    'Visibility',
    'Draws a line from each observer to each target, for Line Of Sight.',
    [
      features('in_observer_points', 'Observer Points', 'Where the observers stand.', { geometry: ['Point'] }),
      features(
        'in_target_features',
        'Target Features',
        'What they look at. Lines and edges get a target at each step.',
      ),
      outFeatures('out_line_feature_class', 'Output', 'The new lines.'),
      height('observer_height_field', 'Observer Height Field', 'in_observer_points'),
      height('target_height_field', 'Target Height Field', 'in_target_features'),
      param(
        'join_field',
        'Join Field',
        'Field',
        'Only observers and targets with the same value here belong together.',
        {
          optional: true,
          from: ['in_observer_points', 'in_target_features'],
        },
      ),
      param(
        'sample_distance',
        'Sampling Distance',
        'Double',
        'How far apart targets are along a line or an edge, in the units of the map.',
        { optional: true, default: '1' },
      ),
      check(
        'output_the_direction',
        'Output The Direction',
        ['OUTPUT_THE_DIRECTION', 'NOT_OUTPUT_THE_DIRECTION'],
        false,
        'Adds fields for the direction from north and the angle up or down.',
      ),
      param('sampling_method', 'Sampling Method', 'String', 'How the distance between targets is measured.', {
        optional: true,
        default: '2D_DISTANCE',
        choices: choices(
          '2D_DISTANCE: 2D distance',
          '3D_DISTANCE: 3D distance !Distances here are measured on the flat map.',
        ),
      }),
    ],
    forShapes,
  ),
  tool(
    'ddd.LineOfSight',
    'Line Of Sight',
    'Visibility',
    'Finds which parts of the ground along a line can be seen from its start, and whether its end can.',
    [
      surface,
      features(
        'in_line_feature_class',
        'Input Line Features',
        'Lines from an observer to a target. Lines without heights start 1 unit over the ground. The fields OffsetA and OffsetB raise the observer and the target.',
        { geometry: ['Polyline'] },
      ),
      outFeatures(
        'out_los_feature_class',
        'Output Feature Class',
        'The ground along the lines: VisCode is 1 where it is seen and 2 where it is not, TarIsVis 1 where the end is seen.',
      ),
      {
        ...outFeatures(
          'out_obstruction_feature_class',
          'Output Obstruction Point Feature Class',
          'Where the ground first hides the target.',
        ),
        optional: true,
      },
      check(
        'use_curvature',
        'Use Curvature',
        ['CURVATURE', 'NO_CURVATURE'],
        false,
        'Lets far ground sink below the horizon. Heights have to be in metres.',
      ),
      check(
        'use_refraction',
        'Use Refraction',
        ['REFRACTION', 'NO_REFRACTION'],
        false,
        'Lets the air bend the look down.',
        {
          when: { name: 'use_curvature', is: ['true'] },
        },
      ),
      param('refraction_factor', 'Refraction Factor', 'Double', 'How much the air bends light.', {
        optional: true,
        default: '0.13',
        when: { name: 'use_refraction', is: ['true'] },
      }),
      pyramid,
      check(
        'output_graphing_attributes',
        'Output graphing attributes',
        ['OUTPUT_GRAPHING_ATTRIBUTES', 'NO_OUTPUT_GRAPHING_ATTRIBUTES'],
        true,
        'Adds the heights of both ends and the distance to what hides the target.',
      ),
    ],
    forShapes,
  ),
]
