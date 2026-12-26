import { check, choices, features, forRasters, forShapes, outFeatures, param, tool } from './shared.js'
import { outRaster, raster, resampling } from './shared-raster.js'
import type { SystemTool } from './types.js'

const input = raster('in_raster', 'Input Raster')
const technique = (more = '') =>
  param(
    'resampling_type',
    'Resampling Technique',
    'String',
    'Nearest keeps the values as they are, for classes. The others blend them, for heights and the like.' + more,
    { optional: true, default: 'NEAREST', choices: resampling },
  )
const field = param('raster_field', 'Field', 'Field', 'The field that gives the shapes their value.', {
  optional: true,
  from: ['in_raster'],
  default: 'Value',
})
const valueField = (name = 'value_field', label = 'Value field') =>
  param(name, label, 'Field', 'The field with the values. Text gets a number for each word.', { from: ['in_features'] })
const priority = (help: string) =>
  param('priority_field', 'Priority field', 'Field', help, { optional: true, from: ['in_features'], numbers: true })
const newCells = (name: string, label: string) =>
  param(
    name,
    label,
    'Double',
    'The size of the new cells. Without it, the shorter side of the extent divided by 250.',
    { optional: true },
  )
const rasterTable = check(
  'build_rat',
  'Build raster attribute table',
  ['BUILD', 'DO_NOT_BUILD'],
  true,
  'Lists the values of the raster in a table.',
  { missing: 'A raster of whole numbers always gets its table here.' },
)
const operator = param('mosaic_method', 'Mosaic Operator', 'String', 'What counts where rasters overlap.', {
  optional: true,
  default: 'LAST',
  choices: choices(
    'FIRST: First',
    'LAST: Last',
    'BLEND: Blend !Take Mean, or cut the rasters where they meet.',
    'MEAN: Mean',
    'MINIMUM: Minimum',
    'MAXIMUM: Maximum',
    'SUM: Sum',
  ),
})
const colormap = param('mosaic_colormap_mode', 'Mosaic Colormap Mode', 'String', 'Whose colours the new raster has.', {
  optional: true,
  default: 'FIRST',
  choices: choices('FIRST: First', 'LAST: Last', 'MATCH: Match', 'REJECT: Reject'),
  missing: 'A layer here has its colours in its symbology.',
})
const pixelTypes = choices(
  '1_BIT: 1 bit',
  '2_BIT: 2 bit',
  '4_BIT: 4 bit',
  '8_BIT_UNSIGNED: 8 bit unsigned',
  '8_BIT_SIGNED: 8 bit signed',
  '16_BIT_UNSIGNED: 16 bit unsigned',
  '16_BIT_SIGNED: 16 bit signed',
  '32_BIT_UNSIGNED: 32 bit unsigned',
  '32_BIT_SIGNED: 32 bit signed',
  '32_BIT_FLOAT: 32 bit float',
  '64_BIT: 64 bit',
)
/** The raster tools of Conversion Tools and Data Management Tools. */
export const rasterDataTools: SystemTool[] = [
  tool(
    'conversion.RasterToPoint',
    'Raster to Point',
    'From Raster',
    'Makes a point in the middle of each cell that has a value.',
    [raster(), outFeatures('out_point_features', 'Output point features', 'The new points.'), field],
    forShapes,
  ),
  tool(
    'conversion.RasterToPolygon',
    'Raster to Polygon',
    'From Raster',
    'Makes a polygon of each patch of cells with the same value.',
    [
      raster('in_raster', 'Input raster', 'A raster of whole numbers, such as classes.'),
      outFeatures('out_polygon_features', 'Output polygon features', 'The new polygons.'),
      check(
        'simplify',
        'Simplify polygons',
        ['SIMPLIFY', 'NO_SIMPLIFY'],
        true,
        'Smooths the outlines. Otherwise they follow the edges of the cells.',
      ),
      field,
      check(
        'create_multipart_features',
        'Create multipart features',
        ['MULTIPLE_OUTER_PART', 'SINGLE_OUTER_PART'],
        false,
        'Puts all patches with the same value in one feature.',
      ),
      param(
        'max_vertices_per_feature',
        'Maximum vertices per polygon feature',
        'Long',
        'The most corners a polygon may have before it is divided.',
        { optional: true, missing: 'Polygons here are not divided.' },
      ),
    ],
    forShapes,
  ),
  tool(
    'conversion.PolygonToRaster',
    'Polygon to Raster',
    'To Raster',
    'Makes a raster whose cells take the value of the polygon they lie in.',
    [
      features('in_features', 'Input Features', 'The polygons.', { geometry: ['Polygon'] }),
      valueField(),
      outRaster('out_rasterdataset', 'Output Raster Dataset'),
      param('cell_assignment', 'Cell assignment type', 'String', 'Which polygon a cell takes when it has several.', {
        optional: true,
        default: 'CELL_CENTER',
        choices: choices(
          'CELL_CENTER: Cell center',
          'MAXIMUM_AREA: Maximum area',
          'MAXIMUM_COMBINED_AREA: Maximum combined area',
        ),
      }),
      param(
        'priority_field',
        'Priority field',
        'Field',
        'Where polygons overlap, the one with the highest number counts.',
        {
          optional: true,
          from: ['in_features'],
          numbers: true,
          when: { name: 'cell_assignment', is: ['CELL_CENTER'] },
        },
      ),
      newCells('cellsize', 'Cellsize'),
      rasterTable,
    ],
    forRasters,
  ),
  tool(
    'conversion.PolylineToRaster',
    'Polyline to Raster',
    'To Raster',
    'Makes a raster whose cells take the value of the line that runs through them.',
    [
      features('in_features', 'Input Features', 'The lines.', { geometry: ['Polyline'] }),
      valueField(),
      outRaster('out_rasterdataset', 'Output Raster Dataset'),
      param('cell_assignment', 'Cell assignment type', 'String', 'Which line a cell takes when it has several.', {
        optional: true,
        default: 'MAXIMUM_LENGTH',
        choices: choices('MAXIMUM_LENGTH: Maximum length', 'MAXIMUM_COMBINED_LENGTH: Maximum combined length'),
      }),
      priority('The line with the highest number above 0 counts first.'),
      newCells('cellsize', 'Cellsize'),
      rasterTable,
    ],
    forRasters,
  ),
  tool(
    'conversion.PointToRaster',
    'Point to Raster',
    'To Raster',
    'Makes a raster whose cells take the value of the points in them.',
    [
      features('in_features', 'Input Features', 'The points.', { geometry: ['Point'] }),
      valueField(),
      outRaster('out_rasterdataset', 'Output Raster Dataset'),
      param('cell_assignment', 'Cell assignment type', 'String', 'What a cell with several points gets.', {
        optional: true,
        default: 'MOST_FREQUENT',
        choices: choices(
          'MOST_FREQUENT: Most frequent',
          'SUM: Sum',
          'MEAN: Mean',
          'STANDARD_DEVIATION: Standard deviation !Point Statistics does not run here.',
          'MAXIMUM: Maximum',
          'MINIMUM: Minimum',
          'RANGE: Range',
          'COUNT: Count',
        ),
      }),
      { ...priority('Which of the points counts.'), missing: 'The most frequent value counts here.' },
      newCells('cellsize', 'Cellsize'),
      rasterTable,
    ],
    forRasters,
  ),
  tool(
    'conversion.FeatureToRaster',
    'Feature to Raster',
    'To Raster',
    'Makes a raster whose cells take the value of the features in them.',
    [
      features('in_features', 'Input features', 'The points, lines or polygons.'),
      valueField('field', 'Field'),
      outRaster('out_raster', 'Output raster'),
      newCells('cell_size', 'Output cell size'),
    ],
    forRasters,
  ),
  tool(
    'management.MosaicToNewRaster',
    'Mosaic To New Raster',
    'Raster Dataset',
    'Puts rasters together into a new one.',
    [
      param('input_rasters', 'Input Rasters', 'Raster Layer', 'The rasters, with equally many bands.', {
        multiple: true,
      }),
      param('output_location', 'Output Location', 'Workspace', 'The geodatabase it goes into.'),
      param(
        'raster_dataset_name_with_extension',
        'Raster Dataset Name with Extension',
        'String',
        'The name of the new raster. In a geodatabase it has no extension.',
      ),
      param(
        'coordinate_system_for_the_raster',
        'Spatial Reference for Raster',
        'Coordinate System',
        'The coordinate system of the new raster. Without it: that of the first one.',
        { optional: true },
      ),
      param('pixel_type', 'Pixel Type', 'String', 'The numbers it can hold. Values that do not fit get lost.', {
        optional: true,
        default: '8_BIT_UNSIGNED',
        choices: pixelTypes,
      }),
      param('cellsize', 'Cellsize', 'Double', 'The size of its cells. Without it: that of the first raster.', {
        optional: true,
      }),
      param('number_of_bands', 'Number of Bands', 'Long', 'How many bands each of the rasters has.', { default: '1' }),
      operator,
      colormap,
    ],
    ['extent'],
  ),
  tool(
    'management.Mosaic',
    'Mosaic',
    'Raster Dataset',
    'Adds rasters to one that is there, which grows to hold them.',
    [
      param('inputs', 'Input Rasters', 'Raster Layer', 'The rasters to add.', { multiple: true }),
      raster('target', 'Target Raster', 'The raster that changes.'),
      { ...operator, name: 'mosaic_type' },
      { ...colormap, name: 'colormap' },
      param('background_value', 'Ignore Background Value', 'Double', 'A value that becomes NoData.', {
        optional: true,
        missing: 'Set Null takes a value out first.',
      }),
      param('nodata_value', 'NoData Value', 'Double', 'A value that becomes NoData.', {
        optional: true,
        missing: 'Set Null takes a value out first.',
      }),
      check(
        'onebit_to_eightbit',
        'Convert 1 bit data to 8 bit',
        ['OneBitTo8Bit', 'NONE'],
        false,
        'Turns the 1 of rasters of 1 bit into 255.',
        { missing: 'Values here stay as they are.' },
      ),
      param('mosaicking_tolerance', 'Mosaicking Tolerance', 'Double', 'How far cells may be off without resampling.', {
        optional: true,
        missing: 'Cells here take the nearest cell of the raster that is added.',
      }),
      param('MatchingMethod', 'Color Matching Method', 'String', 'Whether the colours are made alike first.', {
        optional: true,
        default: 'NONE',
        choices: choices('NONE: None'),
        missing: 'Colours here stay as they are.',
      }),
    ],
    ['extent'],
    { effect: 'rows' },
  ),
  tool(
    'management.Clip',
    'Clip Raster',
    'Raster Processing',
    'Cuts a raster to a rectangle, or to the shapes of a layer.',
    [
      raster('in_raster', 'Input Raster', 'The raster to cut.'),
      param(
        'in_template_dataset',
        'Output Extent',
        'Raster Layer; Feature Layer',
        'The layer whose extent to cut to.',
        { optional: true },
      ),
      param(
        'rectangle',
        'Rectangle',
        'String',
        'Without an output extent: the left, bottom, right and top, with spaces between, in the raster’s coordinates.',
        { optional: true },
      ),
      check(
        'clipping_geometry',
        'Use Input Features for Clipping Geometry',
        ['ClippingGeometry', 'NONE'],
        false,
        'Cuts along the shapes of the layer, not only to its extent.',
      ),
      outRaster('out_raster', 'Output Raster Dataset'),
      param('nodata_value', 'NoData Value', 'String', 'The number that stands for no value in the file.', {
        optional: true,
        missing: 'A new raster here has a number of its own for that.',
      }),
      check(
        'maintain_clipping_extent',
        'Maintain Clipping Extent',
        ['MAINTAIN_EXTENT', 'NO_MAINTAIN_EXTENT'],
        false,
        'Moves the cells to fit the extent exactly. Otherwise they stay where they are.',
      ),
    ],
    [],
    { page: 'clip' },
  ),
  tool(
    'management.Resample',
    'Resample',
    'Raster Processing',
    'Changes the size of the cells.',
    [
      input,
      outRaster('out_raster', 'Output Raster Dataset'),
      param('cell_size', 'Output Cell Size', 'Double', 'The size of the new cells. Without it, the size they have.', {
        optional: true,
      }),
      technique(),
    ],
    forRasters.filter((name) => name !== 'cellSize' && name !== 'mask'),
  ),
  tool(
    'management.ProjectRaster',
    'Project Raster',
    'Projections and Transformations',
    'Moves a raster to another coordinate system.',
    [
      input,
      outRaster('out_raster', 'Output Raster Dataset'),
      param('out_coor_system', 'Output Coordinate System', 'Coordinate System', 'The system of the new raster.'),
      technique(),
      param(
        'cell_size',
        'Output Cell Size',
        'Double',
        'The size of the new cells, in the unit of the new system. ArcGIS Pro works one out; here it has to be given.',
      ),
      param('geographic_transform', 'Geographic Transformation', 'String', 'How to go from one datum to another.', {
        optional: true,
        missing: 'The best one for the area is taken.',
      }),
      param('Registration_Point', 'Registration Point', 'String', 'A point that a corner of a cell falls on.', {
        optional: true,
        missing: 'Use the Snap Raster environment.',
      }),
    ],
    ['extent', 'snapRaster'],
  ),
]
