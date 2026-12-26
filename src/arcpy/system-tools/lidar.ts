import { lasClasses } from '../../point-clouds/cloud.js'
import { check, choices, outFeatures, param, tool } from './shared.js'
import type { SystemTool, ToolColumn, ToolParameter } from './types.js'

type More = Partial<ToolParameter>
const cloud = (help = 'The LAS dataset to work on.', more: More = {}) =>
  param('in_las_dataset', 'Input LAS Dataset', 'LAS Dataset Layer', help, more)
const clouds = (name: string, label: string, help: string) =>
  param(name, label, 'LAS Dataset Layer', help, { multiple: true })
const outRaster = param('out_raster', 'Output Raster', 'Raster Dataset', 'The new raster.', { output: true })
const outCloud = (label = 'Output LAS Dataset', more: More = {}) =>
  param('out_las_dataset', label, 'LAS Dataset', 'The new LAS dataset.', { output: true, ...more })
const folders = check(
  'folder_recursion',
  'Include subfolders',
  ['RECURSION', 'NO_RECURSION'],
  false,
  'Whether folders inside a chosen folder count.',
  { missing: 'The inputs here are layers: add the files of a folder with Add Data first.' },
)
const target = param('target_folder', 'Target Folder', 'String', 'The folder of the new files.', {
  optional: true,
  missing: 'The points go into a new layer. Export it to a .las file from its menu.',
})
const compute = (on: boolean) =>
  check(
    'compute_stats',
    'Compute statistics',
    ['COMPUTE_STATS', 'NO_COMPUTE_STATS'],
    on,
    'Counts the points by class and by return.',
    { missing: 'The statistics are worked out whenever they are shown.' },
  )
const pyramid = check(
  'update_pyramid',
  'Update pyramid',
  ['UPDATE_PYRAMID', 'NO_UPDATE_PYRAMID'],
  true,
  'Keeps the thinned copies for display up to date.',
  { missing: 'A layer here is always drawn from its own points.' },
)
const area = (boundary = 'Processing Boundary', first = true): ToolParameter[] => {
  const extent = param('extent', 'Processing Extent', 'Extent', 'The area whose points count.', { optional: true })
  const inside = param('boundary', boundary, 'Feature Layer', 'Polygons whose points count.', {
    optional: true,
    geometry: ['Polygon'],
  })
  const entire = check(
    'process_entire_files',
    'Process entire LAS files that intersect extent',
    ['PROCESS_ENTIRE_FILES', 'PROCESS_EXTENT'],
    false,
    'Takes all points of a file when some of them lie in the extent or boundary.',
  )
  return first ? [extent, inside, entire] : [extent, entire, inside]
}
const sampling = (): ToolParameter[] => [
  param('sampling_type', 'Sampling Type', 'String', 'What the sampling value stands for.', {
    optional: true,
    default: 'CELLSIZE',
    choices: choices('OBSERVATIONS: Observations', 'CELLSIZE: Cell Size'),
  }),
  param(
    'sampling_value',
    'Sampling Value',
    'Double',
    'The size of a cell, or the number of cells along the longest side.',
    { optional: true, default: '10' },
  ),
]
const flags = ['Synthetic', 'Model Key', 'Withheld', 'Overlap'].map(
  (label): ToolColumn => ({
    label,
    type: 'Choice',
    choices: choices('NO_CHANGE: No Change', 'SET: Set', 'CLEAR: Clear'),
  }),
)
const classes = lasClasses.map(({ code, name }) => ({ value: String(code), label: `${code} - ${name}` }))
const linear = (name: string, label: string, help: string, more: More = {}) =>
  param(name, label, 'Linear Unit', help, { optional: true, ...more })
const noise = 'Noise Classification'
const keys = { group: 'Model Key Classification', missing: 'Model-key points are not picked here.' }

export const lidarTools: SystemTool[] = [
  tool(
    'conversion.LasDatasetToRaster',
    'LAS Dataset To Raster',
    'Point Cloud',
    'Makes a raster of the heights, intensities or colors of lidar points, such as a ground or a surface model.',
    [
      cloud('The LAS dataset. Only the points that the layer’s filter lets through are used.'),
      outRaster,
      param('value_field', 'Value Field', 'String', 'What the cells hold.', {
        optional: true,
        default: 'ELEVATION',
        choices: choices('ELEVATION: Elevation', 'INTENSITY: Intensity', 'RGB: RGB'),
      }),
      param(
        'interpolation_type',
        'Interpolation Type',
        'LAS Interpolation',
        'Binning gives a cell the value of the points in it; triangulation that of a surface through all points.',
        { optional: true, default: 'BINNING AVERAGE LINEAR' },
      ),
      param('data_type', 'Output Data Type', 'String', 'Whether the cells hold decimals.', {
        optional: true,
        default: 'FLOAT',
        choices: choices('FLOAT: Floating Point', 'INT: Integer'),
      }),
      ...sampling(),
      param('z_factor', 'Z Factor', 'Double', 'What heights are multiplied by, to change their unit.', {
        optional: true,
        default: '1',
      }),
    ],
    ['extent', 'snapRaster'],
    { page: 'las-dataset-to-raster' },
  ),
  tool(
    'management.LasPointStatsAsRaster',
    'LAS Point Statistics As Raster',
    'LAS Dataset',
    'Makes a raster with a statistic of the lidar points in each cell, such as how many there are.',
    [
      cloud(),
      outRaster,
      param('method', 'Method', 'String', 'What is worked out for each cell.', {
        optional: true,
        default: 'PULSE_COUNT',
        choices: choices(
          'PULSE_COUNT: Pulse Count',
          'POINT_COUNT: Point Count',
          'PREDOMINANT_LAST_RETURN: Most Frequent Last Return',
          'PREDOMINANT_CLASS: Most Frequent Class Code',
          'INTENSITY_RANGE: Range of Intensity Values',
          'Z_RANGE: Range of Elevation Values',
        ),
      }),
      ...sampling(),
    ],
    ['extent', 'snapRaster'],
  ),
  tool(
    'management.CreateLasDataset',
    'Create LAS Dataset',
    'LAS Dataset',
    'Puts the points of several LAS files into one LAS dataset.',
    [
      clouds('input', 'Input LAS Files', 'The LAS and LAZ files, as layers of the project.'),
      outCloud(),
      folders,
      param(
        'in_surface_constraints',
        'Surface Constraints',
        'Value Table',
        'Polygons outside or inside which rasters of the dataset have no value.',
        {
          optional: true,
          columns: [
            { label: 'Input Features', type: 'Layer', geometry: ['Polygon'] },
            { label: 'Height Field', type: 'Choice', choices: choices('<None>: <None>') },
            {
              label: 'Type',
              type: 'Choice',
              choices: choices(
                'Hard_Clip: Hard Clip',
                'Soft_Clip: Soft Clip',
                'Hard_Erase: Hard Erase',
                'Soft_Erase: Soft Erase',
                'Hard_Line: Hard Line !Breaklines are not worked into a surface here.',
                'Soft_Line: Soft Line !Breaklines are not worked into a surface here.',
                'Hard_Replace: Hard Replace !Areas of one height are not worked into a surface here.',
                'Soft_Replace: Soft Replace !Areas of one height are not worked into a surface here.',
                'Anchor_Points: Anchor Points !Points are not added to a surface here.',
              ),
            },
          ],
        },
      ),
      param('spatial_reference', 'Coordinate System', 'Coordinate System', 'That of the first file, if left empty.', {
        optional: true,
      }),
      compute(false),
      check(
        'relative_paths',
        'Store relative paths',
        ['RELATIVE_PATHS', 'ABSOLUTE_PATHS'],
        false,
        'How the dataset finds its files.',
        { missing: 'The dataset holds the points themselves.' },
      ),
      param('create_las_prj', 'Create PRJ For LAS Files', 'String', 'Writes a .prj file beside each file.', {
        optional: true,
        default: 'NO_FILES',
        choices: choices(
          'NO_FILES: No Files',
          'FILES_MISSING_PROJECTION: Files with Unknown Spatial Reference',
          'ALL_FILES: All Files',
        ),
        missing: 'The files themselves are left as they are.',
      }),
      param('extent', 'Processing Extent', 'Extent', 'Files outside it are left out.', { optional: true }),
      param('boundary', 'Processing Boundary', 'Feature Layer', 'Files outside these polygons are left out.', {
        optional: true,
        geometry: ['Polygon'],
      }),
      check(
        'add_only_contained_files',
        'Add only entirely contained files',
        ['CONTAINED_FILES', 'INTERSECTED_FILES'],
        false,
        'Leaves out files that lie partly outside the extent or boundary.',
      ),
    ],
    [],
  ),
  tool(
    'management.LasDatasetStatistics',
    'LAS Dataset Statistics',
    'LAS Dataset',
    'Counts the points of a LAS dataset by class and by return, and can write that to a text file.',
    [
      cloud(),
      check(
        'calculation_type',
        'Skip Existing',
        ['SKIP_EXISTING_STATS', 'OVERWRITE_EXISTING_STATS'],
        true,
        'Leaves out files that have statistics.',
        { missing: 'The statistics are worked out whenever they are shown.' },
      ),
      param('out_file', 'Output Statistics Report Text File', 'File', 'The text file to write.', {
        output: true,
        optional: true,
        ending: 'txt',
      }),
      param('summary_level', 'Summary Level', 'String', 'What the report has a line for.', {
        optional: true,
        default: 'DATASET',
        choices: choices('DATASET: Aggregate Statistics for All Files', 'LAS_FILES: Statistics for Each LAS File'),
      }),
      param('delimiter', 'Delimiter', 'String', 'What stands between the columns.', {
        optional: true,
        default: 'SPACE',
        choices: choices('SPACE: Space', 'COMMA: Comma'),
      }),
      param('decimal_separator', 'Decimal Separator', 'String', 'What stands before decimals.', {
        optional: true,
        default: 'DECIMAL_POINT',
        choices: choices('DECIMAL_POINT: Point', 'DECIMAL_COMMA: Comma'),
      }),
    ],
    [],
    { grids: true },
  ),
  tool(
    'management.MakeLasDatasetLayer',
    'Make LAS Dataset Layer',
    'Layers and Table Views',
    'Makes a layer of a LAS dataset that shows, and gives to tools, only points of some classes, returns or heights.',
    [
      cloud(),
      param('out_layer', 'Output Layer', 'LAS Dataset', 'The new layer.', { output: true }),
      param('class_code', 'Class Codes', 'String', 'The classes that count. All of them, if none is chosen.', {
        optional: true,
        multiple: true,
        choices: classes,
      }),
      param('return_values', 'Return Values', 'String', 'The returns that count. All of them, if none is chosen.', {
        optional: true,
        multiple: true,
        choices: choices(
          'LAST: Last Return',
          'FIRST_OF_MANY: First of Many Returns',
          'LAST_OF_MANY: Last of Many Returns',
          'SINGLE: Single Return',
          ...Array.from({ length: 15 }, (_, i) => `${i + 1}: ${i + 1}${['st', 'nd', 'rd'][i] ?? 'th'} Return`),
        ),
      }),
      check('no_flag', 'Unflagged Points', ['INCLUDE_UNFLAGGED', 'EXCLUDE_UNFLAGGED'], true, 'Points without a flag.'),
      check('synthetic', 'Synthetic Points', ['INCLUDE_SYNTHETIC', 'EXCLUDE_SYNTHETIC'], true, 'Points that did not come from the scanner.'), // prettier-ignore
      check('keypoint', 'Model Key-Point', ['INCLUDE_KEYPOINT', 'EXCLUDE_KEYPOINT'], true, 'Points that a model of the ground needs.'), // prettier-ignore
      check('withheld', 'Withheld Points', ['INCLUDE_WITHHELD', 'EXCLUDE_WITHHELD'], false, 'Points that are marked as wrong.'), // prettier-ignore
      param('surface_constraints', 'Surface Constraints', 'String', 'The constraints that count.', {
        optional: true,
        missing: 'All constraints of a dataset count.',
      }),
      check('overlap', 'Overlap Points', ['INCLUDE_OVERLAP', 'EXCLUDE_OVERLAP'], true, 'Points where flight lines lie over each other.'), // prettier-ignore
      linear('min_height', 'Minimum Height', 'Points below it are left out.'),
      linear('max_height', 'Maximum Height', 'Points above it are left out.'),
    ],
    [],
    { grids: true },
  ),
  tool(
    'conversion.ConvertLas',
    'Convert LAS',
    'Point Cloud',
    'Copies LAZ or LAS files to a LAS dataset of uncompressed files.',
    [
      clouds('in_las', 'Input LAS', 'The files, as layers of the project.'),
      target,
      param('file_version', 'File Version', 'String', 'The version of the new files.', {
        optional: true,
        default: 'SAME_AS_INPUT',
        choices: choices('SAME_AS_INPUT: Same As Input'),
        missing: 'Files are written as LAS 1.4.',
      }),
      param('compression', 'Compression', 'String', 'Whether the new files are compressed.', {
        optional: true,
        default: 'NO_COMPRESSION',
        choices: choices(
          'NO_COMPRESSION: No Compression',
          'ZLAS: zLAS Compression !Esri’s own format is not published.',
          'LAZ: LAZ Compression !LAZ files can be read here, not written.',
        ),
      }),
      param('las_options', 'LAS Options', 'String', 'What is changed to make the files smaller or faster.', {
        optional: true,
        missing: 'What only the scanner’s maker knows about a point is not kept.',
      }),
      outCloud(),
    ],
    [],
    { grids: true },
  ),
  tool(
    'ddd.ExtractLas',
    'Extract LAS',
    'Point Cloud',
    'Copies the points of an area, or those the layer’s filter lets through, to a new LAS dataset.',
    [
      cloud('The LAS dataset. Only the points that the layer’s filter lets through are copied.', { label: 'Input Point Cloud' }), // prettier-ignore
      target,
      ...area('Extraction Boundary'),
      param('name_suffix', 'Output File Name Suffix', 'String', 'What is put after the names of the files.', {
        optional: true,
      }),
      check('remove_vlr', 'Remove Variable Length Records', ['REMOVE_VLR', 'MAINTAIN_VLR'], false, 'Leaves out what the maker of a file added to it.', { missing: 'Only the coordinate system is kept of these records.' }), // prettier-ignore
      check('rearrange_points', 'Rearrange points', ['REARRANGE_POINTS', 'MAINTAIN_POINTS'], true, 'Puts points that lie together after each other.', { missing: 'The points keep their order.' }), // prettier-ignore
      compute(true),
      outCloud(),
      param('compression', 'Compression', 'String', 'Whether the new files are compressed.', {
        optional: true,
        default: 'SAME_AS_INPUT',
        choices: choices('SAME_AS_INPUT: Same As Input'),
        missing: 'Files are written without compression.',
      }),
    ],
    ['outputCoordinateSystem'],
    { grids: true },
  ),
  tool(
    'ddd.ClassifyLasGround',
    'Classify LAS Ground',
    'Point Cloud',
    'Finds the points on the ground among last returns of the classes 0, 1 and 2. It changes the LAS dataset.',
    [
      cloud('The LAS dataset whose classes change.'),
      param('method', 'Ground Detection Method', 'String', 'How steep and uneven the ground may be.', {
        optional: true,
        default: 'STANDARD',
        choices: choices(
          'STANDARD: Standard Classification',
          'CONSERVATIVE: Conservative Classification',
          'AGGRESSIVE: Aggressive Classification',
          'RECOVER_RIDGES: Recover Ridges !Use Aggressive Classification with Reuse existing ground.',
          'MODEL_KEY: Model Key Classification !Model-key points are not picked here.',
        ),
      }),
      check('reuse_ground', 'Reuse existing ground', ['REUSE_GROUND', 'RECLASSIFY_GROUND'], false, 'Leaves the points that are classified as ground.'), // prettier-ignore
      linear('dem_resolution', 'DEM Resolution', 'Keeps only one ground point in each square of this size.'),
      compute(true),
      ...area(),
      pyramid,
      param('algorithm', 'Detection Algorithm', 'String', 'The version of the method.', {
        optional: true,
        default: 'LATEST',
        choices: choices('LATEST: Latest', 'FIRST: First Generation'),
        missing: 'Esri’s methods are not published. This one is a simple morphological filter (SMRF).',
      }),
      check('classify_low_noise', 'Classify low-noise points', ['CLASSIFY_LOW_NOISE', 'NO_CLASSIFY_LOW_NOISE'], false, 'Gives points far below the ground the class 7.', { group: noise }), // prettier-ignore
      linear('minimum_depth_below_ground', 'Minimum Depth Below Ground', 'How far below the ground noise starts.', { group: noise, when: { name: 'classify_low_noise', is: ['true'] } }), // prettier-ignore
      check('preserve_low_noise', 'Preserve existing low noise', ['PRESERVE_LOW_NOISE', 'RECLASSIFY_LOW_NOISE'], true, 'Leaves points that have the class 7.', { group: noise, when: { name: 'classify_low_noise', is: ['true'] } }), // prettier-ignore
      check('classify_high_noise', 'Classify high-noise points', ['CLASSIFY_HIGH_NOISE', 'NO_CLASSIFY_HIGH_NOISE'], false, 'Gives points far above the ground the class 18.', { group: noise }), // prettier-ignore
      linear('minimum_height_above_ground', 'Minimum Height Above Ground', 'How far above the ground noise starts.', { group: noise, when: { name: 'classify_high_noise', is: ['true'] } }), // prettier-ignore
      check('preserve_high_noise', 'Preserve existing high noise', ['PRESERVE_HIGH_NOISE', 'RECLASSIFY_HIGH_NOISE'], true, 'Leaves points that have the class 18.', { group: noise, when: { name: 'classify_high_noise', is: ['true'] } }), // prettier-ignore
      check('classify_key_points', 'Classify model-key points', ['CLASSIFY_KEY_POINTS', 'NO_CLASSIFY_KEY_POINTS'], false, 'Marks the points that a model of the ground needs.', keys), // prettier-ignore
    ],
    [],
    { grids: true, effect: 'rows' },
  ),
  tool(
    'ddd.ClassifyLasByHeight',
    'Classify LAS By Height',
    'Point Cloud',
    'Gives points of the classes 0 and 1 a class by their height above the ground. It changes the LAS dataset.',
    [
      cloud('The LAS dataset whose classes change.'),
      param('ground_source', 'Ground Source', 'String', 'Where the height of the ground comes from.', {
        default: 'GROUND',
        choices: choices('GROUND: All Ground Points', 'MODEL_KEY: Model Key Points', 'SURFACE: Raster Surface'),
      }),
      param(
        'height_classification',
        'Height Classification',
        'Value Table',
        'The class of the points up to each height above the ground, from the lowest.',
        {
          columns: [
            { label: 'Class Code', type: 'Choice', choices: classes },
            { label: 'Height', type: 'Text' },
          ],
        },
      ),
      param('noise', 'Noise Classification', 'String', 'Which points become noise.', {
        optional: true,
        default: 'NONE',
        choices: choices(
          'ALL_NOISE: Low and High Noise',
          'HIGH_NOISE: High Noise',
          'LOW_NOISE: Low Noise',
          'NONE: None',
        ),
      }),
      compute(true),
      ...area('Processing Boundary', false),
      pyramid,
      param('in_surface', 'Input Raster Surface', 'Raster Layer', 'The height of the ground.', {
        when: { name: 'ground_source', is: ['SURFACE'] },
      }),
    ],
    [],
    { grids: true, effect: 'rows' },
  ),
  tool(
    'ddd.ChangeLasClassCodes',
    'Change LAS Class Codes',
    'Point Cloud',
    'Gives all points of a class another one, or other flags. It changes the LAS dataset.',
    [
      cloud('The LAS dataset whose classes change. Its filter does not count.'),
      param('class_codes', 'Class Codes', 'Value Table', 'What each class becomes. -1 stands for every class.', {
        columns: [{ label: 'Current Class', type: 'Text' }, { label: 'New Class', type: 'Text' }, ...flags],
      }),
      compute(true),
      ...area(),
      pyramid,
    ],
    [],
    { grids: true, effect: 'rows' },
  ),
  tool(
    'ddd.SetLasClassCodesUsingFeatures',
    'Set LAS Class Codes Using Features',
    'Point Cloud',
    'Gives points a class by the features they lie in or near. It changes the LAS dataset.',
    [
      cloud('The LAS dataset whose classes change. Only points that its filter lets through do.'),
      param('feature_class', 'Input Feature Class', 'Value Table', 'What the points in or near features become.', {
        columns: [
          { label: 'Features', type: 'Layer' },
          { label: 'Buffer Distance', type: 'Text' },
          {
            label: 'New Class',
            type: 'Choice',
            choices: [...choices('NO_CHANGE: No Change'), ...classes],
          },
          ...flags,
        ],
      }),
      compute(true),
      pyramid,
    ],
    [],
    { grids: true, effect: 'rows' },
  ),
  tool(
    'ddd.PointFileInformation',
    'Point File Information',
    'Statistics',
    'Makes a polygon for each LAS file with its number of points, their spacing and their lowest and highest elevation.',
    [
      clouds('input', 'Input Point Data', 'The files, as layers of the project.'),
      outFeatures(),
      param('in_file_type', 'File Format', 'String', 'What the files are.', {
        default: 'LAS',
        choices: choices(
          'LAS: LAS format lidar',
          'XYZ: ASCII file with XYZ !The inputs are layers of LAS files.',
          'XYZI: ASCII file with XYZI !The inputs are layers of LAS files.',
          'GENERATE: ASCII file in Generate format !The inputs are layers of LAS files.',
        ),
      }),
      folders,
      check('extrude_geometry', 'Extrude Geometry Shapes', ['EXTRUSION', 'NO_EXTRUSION'], false, 'Makes boxes as high as the points.', { missing: 'Layers here hold no multipatches.' }), // prettier-ignore
      check('summarize_by_class_code', 'Summarize by class code', ['SUMMARIZE', 'NO_SUMMARIZE'], false, 'Makes a polygon for each class of each file.'), // prettier-ignore
    ],
    [],
    { grids: true },
  ),
  tool(
    'ddd.LASToMultipoint',
    'LAS To Multipoint',
    'Point Cloud',
    'Copies lidar points to a feature class of multipoints with heights.',
    [
      clouds('input', 'Input', 'The files, as layers of the project.'),
      outFeatures(),
      param('average_point_spacing', 'Average Point Spacing', 'Double', 'How far the points are from each other.'),
      param('class_code', 'Input Class Codes', 'String', 'The classes to copy. All of them, if none is chosen.', {
        optional: true,
        multiple: true,
        choices: classes,
      }),
      param('_return', 'Input Return Values', 'String', 'The returns to copy. All of them, if none is chosen.', {
        optional: true,
        multiple: true,
        choices: choices(
          'ANY_RETURNS: All Returns',
          ...Array.from({ length: 8 }, (_, i) => `${i + 1}: ${i + 1}${['st', 'nd', 'rd'][i] ?? 'th'} Return`),
          'LAST_RETURNS: Last Return',
        ),
      }),
      param('attribute', 'Input Attribute Names', 'String', 'What is kept of each point.', {
        optional: true,
        missing: 'Tables here hold no binary data.',
      }),
      param('z_factor', 'Z Factor', 'Double', 'What heights are multiplied by, to change their unit.', {
        optional: true,
        default: '1',
      }),
    ],
    [],
    { grids: true },
  ),
]
