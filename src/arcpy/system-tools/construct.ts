import { check, choices, features, forShapes, outFeatures, outTable, param, table, tolerance, tool } from './shared.js'
import type { SystemTool, ToolParameter } from './types.js'

const linesOrAreas = (help: string) =>
  features('in_features', 'Input Features', help, { multiple: true, geometry: ['Polyline', 'Polygon'] })
const output = outFeatures()
const compared = (name: string): ToolParameter =>
  param(name, 'Field(s)', 'Field', 'Records are identical when all of these are. Shape compares where features are.', {
    multiple: true,
    from: ['in_dataset'],
    shape: true,
  })
const near = param(
  'xy_tolerance',
  'XY Tolerance',
  'Linear Unit',
  'How far corners may be apart and still count as the same. Without it, a millimeter.',
  { optional: true },
)
const height = param('z_tolerance', 'Z Tolerance', 'Double', 'The same for heights.', {
  optional: true,
  default: '0',
  missing: 'Heights are compared as corners are, by the XY Tolerance.',
})
const corner = (name: string, label: string, help: string) => param(name, label, 'String', help, { optional: true })
const attributes = check(
  'attributes',
  'Preserve attributes',
  ['ATTRIBUTES', 'NO_ATTRIBUTES'],
  true,
  'Gives the output the fields of the inputs.',
)

/** Data Management's tools that make shapes from an extent or from other shapes, and those for identical records. */
export const constructTools: SystemTool[] = [
  tool(
    'management.CreateFishnet',
    'Create Fishnet',
    'Sampling',
    'Makes a grid of rectangles, as lines or as polygons.',
    [
      output,
      corner(
        'origin_coord',
        'Fishnet Origin Coordinate',
        'Its lower left corner, as x and y with a space between. Without it, that of the template extent.',
      ),
      corner(
        'y_axis_coord',
        'Y-Axis Coordinate',
        'A place that its left side points to, as x and y, which turns the grid. Without it, straight up.',
      ),
      param(
        'cell_width',
        'Cell Size Width',
        'Double',
        'How wide a cell is, in the units of the map. Without it, the number of columns decides.',
        {
          optional: true,
        },
      ),
      param(
        'cell_height',
        'Cell Size Height',
        'Double',
        'How tall a cell is. Without it, the number of rows decides.',
        {
          optional: true,
        },
      ),
      param('number_rows', 'Number of Rows', 'Long', 'Without it, as many as the height of a cell needs.', {
        optional: true,
      }),
      param('number_columns', 'Number of Columns', 'Long', 'Without it, as many as the width of a cell needs.', {
        optional: true,
      }),
      corner(
        'corner_coord',
        'Opposite corner of Fishnet',
        'Its upper right corner, as x and y. Without it, that of the template extent.',
      ),
      check(
        'labels',
        'Create Label Points',
        ['LABELS', 'NO_LABELS'],
        true,
        'Also makes a layer with a point in each cell, named like the output with _label after it.',
      ),
      param('template', 'Template Extent', 'Extent', 'What the grid covers where its corners are left empty.', {
        optional: true,
      }),
      param('geometry_type', 'Geometry Type', 'String', 'What the grid is made of.', {
        optional: true,
        default: 'POLYLINE',
        choices: choices('POLYLINE: Polyline', 'POLYGON: Polygon'),
      }),
    ],
    ['outputCoordinateSystem'],
  ),
  tool(
    'management.GenerateTessellation',
    'Generate Tessellation',
    'Sampling',
    'Covers an area with hexagons, squares, diamonds or triangles of one size.',
    [
      outFeatures(
        'Output_Feature_Class',
        'Output Feature Class',
        'The new polygons, each with its column and row in GRID_ID.',
      ),
      param('Extent', 'Extent', 'Extent', 'The area to cover.'),
      param('Shape_Type', 'Shape Type', 'String', 'What it is covered with.', {
        optional: true,
        default: 'HEXAGON',
        choices: choices(
          'HEXAGON: Hexagon',
          'TRANSVERSE_HEXAGON: Transverse hexagon',
          'SQUARE: Square',
          'DIAMOND: Diamond',
          'TRIANGLE: Triangle',
          'H3_HEXAGON: H3 hexagon !The H3 system is not here.',
        ),
      }),
      param('Size', 'Size', 'Areal Unit', 'The area of each shape. Without it, a hundredth of the extent.', {
        optional: true,
      }),
      param(
        'Spatial_Reference',
        'Spatial Reference',
        'Coordinate System',
        'The coordinate system the shapes are even in. Without it, that of the extent.',
        {
          optional: true,
        },
      ),
      param('H3_Resolution', 'H3 Resolution', 'Long', 'How small H3 hexagons are.', {
        optional: true,
        default: '7',
        missing: 'The H3 system is not here.',
        when: { name: 'Shape_Type', is: ['H3_HEXAGON'] },
      }),
    ],
    ['outputCoordinateSystem'],
    { page: 'generatetesellation' },
  ),
  tool(
    'management.CreateRandomPoints',
    'Create Random Points',
    'Sampling',
    'Puts points anywhere within an extent or within features.',
    [
      param('out_path', 'Output Location', 'Workspace', 'The geodatabase it goes into.'),
      param('out_name', 'Output Point Feature Class', 'String', 'The name of the new points.'),
      features(
        'constraining_feature_class',
        'Constraining Feature Class',
        'Polygons to put points in, lines to put them on, or points to choose from.',
        {
          optional: true,
        },
      ),
      param(
        'constraining_extent',
        'Constraining Extent',
        'Extent',
        'Where the points go without constraining features.',
        {
          optional: true,
        },
      ),
      param(
        'number_of_points_or_field',
        'Number of Points [value or field]',
        'String',
        'How many for each feature: a number, or the name of a field that has it.',
        { optional: true, default: '100' },
      ),
      param(
        'minimum_allowed_distance',
        'Minimum Allowed Distance [value or field]',
        'Linear Unit',
        'How far apart the points of a feature are at least.',
        { optional: true, from: ['constraining_feature_class'] },
      ),
      check(
        'create_multipoint_output',
        'Create Multipoint Output',
        ['MULTIPOINT', 'POINT'],
        false,
        'Makes one feature out of several points.',
      ),
      param(
        'multipoint_size',
        'Maximum Number of Points per Multipoint',
        'Long',
        'Without it, all points of a feature.',
        {
          optional: true,
          when: { name: 'create_multipoint_output', is: ['true'] },
        },
      ),
    ],
    ['outputCoordinateSystem'],
  ),
  tool(
    'management.FeatureToPolygon',
    'Feature To Polygon',
    'Features',
    'Makes a polygon of each area that lines or the edges of polygons enclose.',
    [
      linesOrAreas('The lines and polygons.'),
      output,
      tolerance(),
      attributes,
      features('label_features', 'Label Features', 'Points whose values go to the polygons they lie in.', {
        optional: true,
        geometry: ['Point'],
      }),
      param('polygon_construction_source', 'Polygon Construction Source', 'String', 'What becomes a polygon.', {
        optional: true,
        default: 'PER_ENCLOSED_AREA',
        choices: choices('PER_ENCLOSED_AREA: Per enclosed area', 'PER_ENCLOSED_LINE: Per enclosed line'),
      }),
    ],
    forShapes,
  ),
  tool(
    'management.FeatureToLine',
    'Feature To Line',
    'Features',
    'Makes lines of lines and of the edges of polygons, cut where they touch or cross.',
    [linesOrAreas('The lines and polygons.'), output, tolerance(), attributes],
    forShapes,
  ),
  tool(
    'management.FeatureVerticesToPoints',
    'Feature Vertices To Points',
    'Features',
    'Makes points at the corners, the ends or the middle of lines and polygons.',
    [
      features('in_features', 'Input Features', 'The lines or polygons.', { geometry: ['Polyline', 'Polygon'] }),
      output,
      param('point_location', 'Point Type', 'String', 'Where the points go.', {
        optional: true,
        default: 'ALL',
        choices: choices(
          'ALL: All vertices',
          'MID: Midpoint',
          'START: Start vertex',
          'END: End vertex',
          'BOTH_ENDS: Both start and end vertex',
          'DANGLE: Dangling vertex',
        ),
      }),
    ],
    forShapes,
  ),
  tool(
    'management.PointsToLine',
    'Points To Line',
    'Features',
    'Joins points into lines.',
    [
      features('Input_Features', 'Input Features', 'The points.', { geometry: ['Point'] }),
      outFeatures('Output_Feature_Class', 'Output Feature Class', 'The new lines.'),
      param('Line_Field', 'Line Field', 'Field', 'Points with equal values here make a line of their own.', {
        optional: true,
        from: ['Input_Features'],
      }),
      param('Sort_Field', 'Sort Field', 'Field', 'The order of the points. Without it, that of the table.', {
        optional: true,
        from: ['Input_Features'],
      }),
      check('Close_Line', 'Close Line', ['CLOSE', 'NO_CLOSE'], false, 'Goes back to the first point.'),
      param(
        'Line_Construction_Method',
        'Line Construction Method',
        'String',
        'One line through all points, or one from each to the next.',
        {
          optional: true,
          default: 'CONTINUOUS',
          choices: choices('CONTINUOUS: Construct continuous line', 'TWO_POINT: Construct two-point line'),
        },
      ),
      param('Attribute_Source', 'Attribute Source', 'String', 'Which points of a line give it their values.', {
        optional: true,
        default: 'NONE',
        choices: choices('NONE: None', 'BOTH_ENDS: Both start and end points', 'START: Start point', 'END: End point'),
      }),
      param('Transfer_Fields', 'Transfer Fields', 'Field', 'The fields that the lines get.', {
        optional: true,
        multiple: true,
        from: ['Input_Features'],
        when: { name: 'Attribute_Source', is: ['BOTH_ENDS', 'START', 'END'] },
      }),
    ],
    forShapes,
  ),
  tool(
    'edit.FlipLine',
    'Flip Line',
    'Shapes',
    'Turns lines round, so that they start where they ended.',
    [features('in_features', 'Input Features', 'The lines. They change themselves.', { geometry: ['Polyline'] })],
    [],
    { effect: 'rows' },
  ),
  tool(
    'management.FindIdentical',
    'Find Identical',
    'General',
    'Lists the records that have the same values as others.',
    [
      table('in_dataset', 'Input Dataset', 'The layer or table.'),
      param(
        'out_dataset',
        'Output Dataset',
        'Table',
        'The new table: identical records have the same number in FEAT_SEQ.',
        {
          output: true,
        },
      ),
      compared('fields'),
      near,
      height,
      check(
        'output_record_option',
        'Output only duplicated records',
        ['ONLY_DUPLICATES', 'ALL'],
        false,
        'Leaves out records that are the only one of their kind.',
      ),
    ],
    [],
  ),
  tool(
    'management.DeleteIdentical',
    'Delete Identical',
    'General',
    'Deletes records that have the same values as an earlier one.',
    [
      table('in_dataset', 'Input Dataset', 'The layer or table. It changes itself.'),
      { ...compared('fields'), label: 'Fields' },
      near,
      height,
      {
        ...outTable('Lists each deleted record with the one that was kept.'),
        name: 'out_mapping_table',
        label: 'Output Duplicate IDs Mapping Table',
        optional: true,
      },
    ],
    [],
    { effect: 'rows' },
  ),
]
