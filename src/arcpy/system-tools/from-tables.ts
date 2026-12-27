import { check, choices, features, forShapes, outFeatures, param, table, tool } from './shared.js'
import type { SystemTool, ToolParameter } from './types.js'

const number = (name: string, label: string, help: string, more: Partial<ToolParameter> = {}) =>
  param(name, label, 'Field', help, { from: ['in_table'], numbers: true, ...more })
const units = param('distance_units', 'Distance Units', 'String', 'What the lengths in the table are in.', {
  default: 'METERS',
  choices: choices(
    'METERS: Meters',
    'KILOMETERS: Kilometers',
    'MILES: Miles',
    'NAUTICAL_MILES: Nautical miles',
    'FEET: Feet',
    'US_SURVEY_FEET: U.S. survey feet',
  ),
})
const angles = (name: string, label: string) =>
  param(name, label, 'String', 'What the angles in the table are in.', {
    default: 'DEGREES',
    choices: choices('DEGREES: Decimal degrees', 'MILS: Mils', 'RADS: Radians', 'GRADS: Gradians'),
  })
const other = 'Geodesic and planar lines can be drawn here.'
const lineType = param('line_type', 'Line Type', 'String', 'Over the ground, or straight in the plane of the map.', {
  optional: true,
  default: 'GEODESIC',
  choices: choices(
    'GEODESIC: Geodesic',
    'GREAT_CIRCLE: Great circle !' + other,
    'RHUMB_LINE: Rhumb line !' + other,
    'NORMAL_SECTION: Normal section !' + other,
    'PLANAR: Planar line',
  ),
})
const rest = [
  param('id_field', 'ID', 'Field', 'A field to find the rows of the table again by.', {
    optional: true,
    from: ['in_table'],
  }),
  param(
    'spatial_reference',
    'Spatial Reference',
    'Coordinate System',
    'What the coordinates mean: that of the input, or WGS 1984 for a table.',
    {
      optional: true,
    },
  ),
  check(
    'attributes',
    'Preserve attributes',
    ['ATTRIBUTES', 'NO_ATTRIBUTES'],
    false,
    'Whether the output gets the other fields of the table too, with the number of the row.',
  ),
]
const from = table('in_table', 'Input Table', 'The table with the coordinates.')
const output = outFeatures('out_featureclass')

/** Data Management tools that draw features from the numbers of a table, or place points along lines. */
export const drawnTools: SystemTool[] = [
  tool(
    'management.XYToLine',
    'XY To Line',
    'Features',
    'Draws a line for each row of a table with the coordinates of two ends.',
    [
      from,
      output,
      number('startx_field', 'Start X Field', 'The field with x, or longitude, of the start.'),
      number('starty_field', 'Start Y Field', 'The field with y, or latitude, of the start.'),
      number('endx_field', 'End X Field', 'The field with x, or longitude, of the end.'),
      number('endy_field', 'End Y Field', 'The field with y, or latitude, of the end.'),
      lineType,
      ...rest,
    ],
    forShapes,
  ),
  tool(
    'management.BearingDistanceToLine',
    'Bearing Distance To Line',
    'Features',
    'Draws a line for each row of a table with a start, a bearing and a distance.',
    [
      from,
      output,
      number('x_field', 'X Field', 'The field with x, or longitude, of the start.'),
      number('y_field', 'Y Field', 'The field with y, or latitude, of the start.'),
      number('distance_field', 'Distance Field', 'The field with how long the line is.'),
      units,
      number('bearing_field', 'Bearing Field', 'The field with its bearing, clockwise from north.'),
      angles('bearing_units', 'Bearing Units'),
      lineType,
      ...rest,
    ],
    forShapes,
  ),
  tool(
    'management.TableToEllipse',
    'Table To Ellipse',
    'Features',
    'Draws an ellipse for each row of a table with a centre and two axes.',
    [
      from,
      output,
      number('x_field', 'X Field', 'The field with x, or longitude, of the centre.'),
      number('y_field', 'Y Field', 'The field with y, or latitude, of the centre.'),
      number('major_field', 'Major Field', 'The field with the whole length of the long axis.'),
      number(
        'minor_field',
        'Minor Field',
        'The field with the whole length of the short axis. The same field gives circles.',
      ),
      units,
      number('azimuth_field', 'Azimuth Field', 'The field with the way the long axis points, clockwise from north.', {
        optional: true,
      }),
      { ...angles('azimuth_units', 'Azimuth Units'), optional: true },
      ...rest,
      param('geometry_type', 'Geometry Type', 'String', 'What the output holds.', {
        optional: true,
        default: 'LINE',
        choices: choices('LINE: Line', 'POLYGON: Polygon'),
      }),
      param('method', 'Method', 'String', 'Over the ground, or in the plane of the map.', {
        optional: true,
        default: 'GEODESIC',
        choices: choices('GEODESIC: Geodesic', 'PLANAR: Planar'),
      }),
    ],
    forShapes,
  ),
  tool(
    'management.GeneratePointsAlongLines',
    'Generate Points Along Lines',
    'Sampling',
    'Places points along lines, or round polygons, at a distance or a share of their length.',
    [
      features('Input_Features', 'Input Features', 'The lines or polygons.', { geometry: ['Polyline', 'Polygon'] }),
      outFeatures('Output_Feature_Class', 'Output Feature Class', 'The new points.'),
      param('Point_Placement', 'Point Placement', 'String', 'What says where the points go.', {
        default: 'DISTANCE',
        choices: choices('PERCENTAGE: By Percentage', 'DISTANCE: By Distance', 'DISTANCE_FIELD: By Distance Field'),
      }),
      param('Distance', 'Distance', 'Linear Unit', 'How far apart the points are, from the start of the line on.', {
        optional: true,
        when: { name: 'Point_Placement', is: ['DISTANCE'] },
      }),
      param('Percentage', 'Percentage', 'Double', 'The share of the line between them: 40 gives 40 and 80 percent.', {
        optional: true,
        when: { name: 'Point_Placement', is: ['PERCENTAGE'] },
      }),
      check('Include_End_Points', 'Include end points', ['END_POINTS', 'NO_END_POINTS'], false, 'Also at both ends.'),
      check(
        'Add_Chainage_Fields',
        'Add accumulated distance and sequence fields',
        ['ADD_CHAINAGE', 'NO_CHAINAGE'],
        false,
        'ORIG_LEN is how far along the line a point lies, ORIG_SEQ its number.',
      ),
      param('Distance_Field', 'Distance Field', 'Field', 'A distance for each line, or text such as 10;25;80.', {
        optional: true,
        from: ['Input_Features'],
        when: { name: 'Point_Placement', is: ['DISTANCE_FIELD'] },
      }),
      param('Distance_Method', 'Distance Method', 'String', 'How the distance is measured.', {
        optional: true,
        default: 'PLANAR',
        choices: choices('PLANAR: Planar', 'GEODESIC: Geodesic !Distances here are in the plane of the map.'),
        when: { name: 'Point_Placement', is: ['DISTANCE'] },
      }),
    ],
    forShapes,
  ),
]
