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
      param('value_field', 'Value field', 'Field', 'The field with the values. Text gets a number for each word.', {
        from: ['in_features'],
      }),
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
      param(
        'cellsize',
        'Cellsize',
        'Double',
        'The size of the new cells. Without it, the shorter side of the extent divided by 250.',
        { optional: true },
      ),
      check(
        'build_rat',
        'Build raster attribute table',
        ['BUILD', 'DO_NOT_BUILD'],
        true,
        'Lists the values of the raster in a table.',
        { missing: 'A raster of whole numbers always gets its table here.' },
      ),
    ],
    forRasters,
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
