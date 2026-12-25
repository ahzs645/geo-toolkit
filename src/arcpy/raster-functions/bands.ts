import { choices, param } from '../system-tools/shared.js'
import { box, fn, number, raster, whole } from './shared.js'

const rasters = (help: string) => param('rasters', 'Rasters', 'Raster Layer', help, { multiple: true })
export const cellsize = param(
  'cellsize_type',
  'Cellsize Type',
  'String',
  'Whose cell size the result has, where they differ.',
  {
    default: 'MAXOF',
    choices: choices('FIRSTOF: First Of', 'MINOF: Min Of', 'MAXOF: Max Of', 'MEANOF: Mean Of', 'LASTOF: Last Of'),
  },
)
export const extent = param(
  'extent_type',
  'Extent Type',
  'String',
  'The area that all rasters share, or that any covers.',
  {
    default: 'INTERSECTION',
    choices: choices(
      'FIRSTOF: First Of !Choose Intersection Of or Union Of.',
      'INTERSECTION: Intersection Of',
      'UNION: Union Of',
      'LASTOF: Last Of !Choose Intersection Of or Union Of.',
    ),
  },
)

/** What the Band Indexes of each method are, in order. */
export const bandOrder: Record<string, string> = {
  USER_DEFINED: 'A formula with B1, B2 and so on, + - * / ^ and parentheses: (B5 - B4) / (B5 + B4).',
  BAI: 'Red NIR', CIG: 'NIR Green', CIRE: 'NIR RedEdge', CLAY_MINERALS: 'SWIR1 SWIR2', EVI: 'NIR Red Blue', FERROUS_MINERALS: 'SWIR NIR', GEMI: 'NIR Red', GNDVI: 'NIR Green',
  GVI: 'Landsat TM bands 1 2 3 4 5 7', IRON_OXIDE: 'Red Blue', MNDWI: 'Green SWIR', MSAVI: 'NIR Red', MTVI2: 'NIR Red Green', NBR: 'NIR SWIR', NDBI: 'SWIR NIR', NDMI: 'NIR SWIR1', NDSI: 'Green SWIR',
  NDVI: 'NIR Red', NDVIRE: 'NIR RedEdge', NDWI: 'NIR Green', PVI: 'NIR Red a b', RTVICORE: 'NIR RedEdge Green', SAVI: 'NIR Red L', SR: 'NIR Red', SRRE: 'NIR RedEdge', TSAVI: 'NIR Red s a X', VARI: 'Red Green Blue',
  WNDWI: 'Green NIR SWIR α',
} // prettier-ignore

const data = 'Data management'
export const bands = [
  fn('CompositeBands', 'Composite Bands', data, 'Puts the bands of several rasters into one, in their order.', [
    rasters('The rasters whose bands to take. The first three are shown as red, green and blue.'),
    cellsize,
    extent,
  ]),
  fn('ExtractBands', 'Extract Bands', data, 'Takes bands out of a raster, in any order.', [
    raster('A raster with several bands.'),
    param('method', 'Method', 'String', 'How the bands are named.', {
      default: 'BAND_IDS',
      choices: choices(
        'BAND_NAMES: Band Names !Choose Band IDs. It takes names too.',
        'BAND_WAVELENGTH: Band Wavelength !Rasters here do not say their wavelengths.',
        'BAND_IDS: Band IDs',
      ),
    }),
    param(
      'combination',
      'Combination',
      'String',
      'The numbers or names of the bands with spaces between them, such as 5 4 3. One can come twice.',
      { default: '1 2 3' },
    ),
    param(
      'missing_band_action',
      'Missing Band Action',
      'String',
      'What happens where the raster does not have a band.',
      {
        default: 'FAIL',
        choices: choices('BEST_MATCH: Best Match !A band that is missing stops the function here.', 'FAIL: Fail'),
      },
    ),
  ]),
  fn('Clip', 'Clip', data, 'Keeps the part of a raster under a layer or in an extent, or takes it away.', [
    raster(),
    param('clipping_type', 'Clipping Type', 'String', 'Whether what is outside goes, or what is inside.', {
      default: 'OUTSIDE',
      choices: choices('OUTSIDE: Outside', 'INSIDE: Inside'),
    }),
    param(
      'clipping_geometry',
      'Clipping Geometry',
      'Feature Layer',
      'Polygons to clip by. Without them, the extent counts.',
      {
        optional: true,
        geometry: ['Polygon'],
      },
    ),
    param('extent', 'Extent', 'Extent', 'The area to clip by, where no layer is chosen.', { optional: true }),
  ]),
  fn('Mask', 'Mask', data, 'Takes the value from cells that have a value you name, or that lie outside a range.', [
    raster(),
    param(
      'nodata_values',
      'NoData Values',
      'Value Table',
      'For a band, the values to leave out, with spaces between them.',
      {
        optional: true,
        columns: [
          { label: 'Band', type: 'Text' },
          { label: 'NoData Values', type: 'Text' },
        ],
      },
    ),
    param(
      'included_ranges',
      'Included Ranges',
      'Value Table',
      'For a band, the lowest and highest value to keep. A cell stays when one band is in its range.',
      {
        optional: true,
        columns: [
          { label: 'Band', type: 'Text' },
          { label: 'Minimum', type: 'Text' },
          { label: 'Maximum', type: 'Text' },
        ],
      },
    ),
    param(
      'nodata_interpretation',
      'NoData Interpretation',
      'String',
      'Whether one band with a NoData value is enough, or all have to have one.',
      {
        default: 'MATCH_ANY',
        choices: choices('MATCH_ANY: Match Any', 'MATCH_ALL: Match All'),
      },
    ),
  ]),
  fn('AttributeTable', 'Attribute Table', data, 'Gives the values of a raster names and colours.', [
    raster('A raster of whole numbers.'),
    param('table_type', 'Table Type', 'String', 'Where the names and colours come from.', {
      default: 'MANUAL',
      choices: choices('MANUAL: Manual', 'EXTERNAL: External !Type or generate the rows here.'),
    }),
    param('table', 'Table', 'Value Table', 'A row for each value, with its name and colour.', {
      columns: [
        { label: 'Value', type: 'Text' },
        { label: 'Class Name', type: 'Text' },
        { label: 'Color', type: 'Color' },
      ],
    }),
  ]),
  fn(
    'BandArithmetic',
    'Band Arithmetic',
    'Math',
    'Works out an index or a formula of your own from the bands of a raster.',
    [
      raster('A raster with several bands.'),
      param('method', 'Method', 'String', 'The index to work out, or a formula.', {
        default: 'USER_DEFINED',
        choices: choices(
        'USER_DEFINED: User Defined', 'BAI: BAI', 'CIG: CIg', 'CIRE: CIre', 'CLAY_MINERALS: Clay Minerals', 'EVI: EVI', 'FERROUS_MINERALS: Ferrous Minerals', 'GEMI: GEMI', 'GNDVI: GNDVI', 'GVI: GVI (Landsat TM)',
        'IRON_OXIDE: Iron Oxide', 'MNDWI: MNDWI', 'MSAVI: Modified SAVI', 'MTVI2: MTVI2', 'NBR: NBR', 'NDBI: NDBI', 'NDMI: NDMI', 'NDSI: NDSI', 'NDVI: NDVI', 'NDVIRE: NDVIre', 'NDWI: NDWI', 'PVI: PVI', 'RTVICORE: RTVICore', 'SAVI: SAVI', 'SR: SR', 'SRRE: SRre',
        'SULTAN: Sultan’s Formula !Use User Defined for each of its three bands.', 'TSAVI: Transformed SAVI', 'VARI: VARI', 'WNDWI: WNDWI',
      ), // prettier-ignore
      }),
      param(
        'band_indexes',
        'Band Indexes',
        'String',
        'The numbers of the bands the index needs, in its order, or the formula.',
        {},
      ),
    ],
  ),
  fn('NDVI', 'NDVI', 'Analysis', 'Shows how green the plants are, from red and near infrared light.', [
    raster('An image with a red and a near infrared band.'),
    whole('visible_band_id', 'Visible Band ID', 'The number of the red band.', 1),
    whole('infrared_band_id', 'Infrared Band ID', 'The number of the near infrared band.', 2),
    box(
      'scientific_output',
      'Scientific Output',
      'Gives values from -1 to 1. Otherwise they go from 0 to 200, where 100 stands for 0.',
    ),
  ]),
  fn(
    'CellStatistics',
    'Cell Statistics',
    'Statistical',
    'Gives each cell a statistic of its values in several rasters.',
    [
      rasters('The rasters to compare. Of a single one, its bands.'),
      param('operation', 'Operation', 'String', 'What is worked out.', {
        default: 'MEAN',
        choices: choices(
        'MAJORITY: Majority !Not worked out here.', 'MAXIMUM: Maximum', 'MEAN: Mean', 'MEDIAN: Median', 'MINIMUM: Minimum', 'MINORITY: Minority !Not worked out here.',
        'PERCENTILE: Percentile !Not worked out here.', 'RANGE: Range', 'STD: Standard Deviation', 'SUM: Sum', 'VARIETY: Variety',
      ), // prettier-ignore
      }),
      box(
        'ignore_nodata',
        'Ignore NoData',
        'Leaves out rasters that have no value at a cell. Otherwise the cell gets none.',
        { default: 'true' },
      ),
      extent,
      cellsize,
    ],
  ),
  fn('WeightedSum', 'Weighted Sum', 'Analysis', 'Adds up rasters, each times its weight.', [
    param('rasters', 'Rasters', 'Value Table', 'The rasters with the field to use and their weights.', {
      columns: [
        { label: 'Raster', type: 'Raster' },
        { label: 'Field', type: 'Text' },
        { label: 'Weight', type: 'Text' },
      ],
    }),
    extent,
    cellsize,
  ]),
  fn(
    'Arithmetic',
    'Arithmetic',
    'Math',
    'Adds, subtracts, multiplies or divides two rasters, or a raster and a number.',
    [
      param('raster', 'Raster', 'Raster Layer; Constant', 'The first raster or number.'),
      param('raster2', 'Raster2', 'Raster Layer; Constant', 'The second raster or number.'),
      param('operation', 'Operation', 'String', 'What is done with them.', {
        default: 'PLUS',
        choices: choices(
          'PLUS: Plus',
          'MINUS: Minus',
          'MULTIPLY: Multiply',
          'DIVIDE: Divide',
          'POWER: Power',
          'MODE: Mode',
        ),
      }),
      extent,
      cellsize,
    ],
  ),
]

const kinds = [
  'USER_DEFINED: User Defined', 'GRADIENT_EAST: Gradient East', 'GRADIENT_NORTH: Gradient North', 'GRADIENT_NORTH_EAST: Gradient North-East', 'GRADIENT_NORTH_WEST: Gradient North-West', 'GRADIENT_SOUTH: Gradient South',
  'GRADIENT_WEST: Gradient West', 'LAPLACIAN_3X3: Laplacian 3x3', 'LAPLACIAN_5X5: Laplacian 5x5', 'LINE_DETECTION_HORIZONTAL: Line Detection Horizontal', 'LINE_DETECTION_LEFT_DIAGONAL: Line Detection Left Diagonal',
  'LINE_DETECTION_RIGHT_DIAGONAL: Line Detection Right Diagonal', 'LINE_DETECTION_VERTICAL: Line Detection Vertical', 'POINT_SPREAD: Point Spread', 'SHARPEN: Sharpen', 'SHARPEN_MORE: Sharpen More', 'SHARPENING_3X3: Sharpening 3x3',
  'SHARPENING_5X5: Sharpening 5x5', 'SMOOTH_ARITHMETIC_MEAN: Smooth Arithmetic Mean', 'SMOOTHING_3X3: Smoothing 3x3', 'SMOOTHING_5X5: Smoothing 5x5', 'SOBEL_HORIZONTAL: Sobel Horizontal', 'SOBEL_VERTICAL: Sobel Vertical',
] // prettier-ignore
const only = (...is: string[]) => ({ when: { name: 'type', is } })
export const looks = [
  fn(
    'Convolution',
    'Convolution',
    'Appearance',
    'Sharpens, smooths or finds edges by weighing each cell with its neighbours.',
    [
      raster(),
      param('type', 'Type', 'String', 'What the weights do.', { default: 'SHARPEN', choices: choices(...kinds) }),
      param(
        'kernel',
        'Kernel',
        'String',
        'The weights by row, with / between rows: 0 -1 0 / -1 5 -1 / 0 -1 0.',
        only('USER_DEFINED'),
      ),
    ],
  ),
  fn('Stretch', 'Stretch', 'Appearance', 'Spreads the values of a raster over a range, such as 0 to 255.', [
    raster(),
    param('type', 'Type', 'String', 'Which values become the ends of the range.', {
      default: 'STDDEV',
      choices: choices(
        'NONE: None',
        'STDDEV: StdDev',
        'MINMAX: MinMax',
        'PERCENT_CLIP: PercentMinMax',
        'SIGMOID: Sigmoid !Esri does not say which curve it takes.',
      ),
    }),
    number('min', 'Output Minimum', 'The value of the lowest cells.', 0),
    number('max', 'Output Maximum', 'The value of the highest cells.', 255),
    number(
      'number_of_standard_deviations',
      'Standard Deviation n',
      'How many standard deviations from the mean the ends lie.',
      2,
      only('STDDEV'),
    ),
    number(
      'percent_min',
      'Percent Clip Minimum',
      'How much of the lowest values to leave out, in percent.',
      0.25,
      only('PERCENT_CLIP'),
    ),
    number(
      'percent_max',
      'Percent Clip Maximum',
      'How much of the highest values to leave out, in percent.',
      0.5,
      only('PERCENT_CLIP'),
    ),
    box('dra', 'Dynamic Range Adjustment', 'Takes the statistics of what the map shows.', {
      missing: 'The statistics are those of the whole raster here.',
    }),
    box('use_gamma', 'Use Gamma', 'Makes the middle values lighter or darker.'),
    number('gamma', 'Gamma', 'Above 1 the middle gets lighter, below 1 darker.', 1, {
      when: { name: 'use_gamma', is: ['true'] },
    }),
  ]),
  fn('Colormap', 'Colormap', 'Conversion', 'Gives a raster of one band colours.', [
    raster(),
    param(
      'color_scheme_type',
      'Color Scheme Type',
      'String',
      'A colour for each value, or a ramp from the lowest to the highest.',
      {
        default: 'COLORMAP',
        choices: choices('COLORMAP: Colormap', 'RAMP: Color Ramp'),
      },
    ),
    param('colormap', 'Colormap', 'String', 'A colour for each whole number.', {
      default: 'RANDOM',
      choices: choices(
        'RANDOM: Random',
        'GRAY: Gray',
        ...['ELEVATION: Elevation', 'HILLSHADE: Hillshade', 'NDVI: NDVI', 'NDVI2: NDVI2', 'NDVI3: NDVI3'].map(
          (t) => t + ' !These colours are Esri’s own. Choose a color ramp.',
        ),
      ),
      when: { name: 'color_scheme_type', is: ['COLORMAP'] },
    }),
    param('color_ramp', 'Color Ramp', 'Color Ramp', 'The colours from the lowest value to the highest.', {
      when: { name: 'color_scheme_type', is: ['RAMP'] },
    }),
  ]),
  fn('Remap', 'Remap', 'Reclass', 'Gives ranges of values new values.', [
    raster(),
    param('remap_definition_type', 'Remap Definition Type', 'String', 'Where the ranges come from.', {
      default: 'LIST',
      choices: choices('LIST: List', 'TABLE: Table !Type the rows here.'),
    }),
    param(
      'remap',
      'Remap',
      'Remap',
      'Rows of from, to and the new value. A range ends just before its second number. Two equal numbers stand for that value alone.',
      { from: ['raster'] },
    ),
    box(
      'change_missing_to_nodata',
      'Change missing values to NoData',
      'Takes the value from cells that no row covers. Otherwise they keep it.',
    ),
    number('replacement_value', 'Replacement Value', 'What cells get that no row covers.', undefined, {
      optional: true,
      when: { name: 'change_missing_to_nodata', is: ['false'] },
    }),
  ]),
  fn('Statistics', 'Statistics', 'Statistical', 'Gives each cell a statistic of the cells around it.', [
    raster(),
    param('statistics_type', 'Statistics Type', 'String', 'What is worked out.', {
      default: 'MEAN',
      choices: choices(
        'MINIMUM: Minimum',
        'MAXIMUM: Maximum',
        'MEAN: Mean',
        'STD: Standard Deviation',
        'MEDIAN: Median',
        'MAJORITY: Majority !Not worked out here.',
        'MINORITY: Minority !Not worked out here.',
      ),
    }),
    whole('kernel_rows', 'Number of Rows', 'How many rows of cells count.', 3),
    whole('kernel_columns', 'Number of Columns', 'How many columns of cells count.', 3),
    box(
      'fill_nodata_only',
      'Only fill NoData pixels',
      'Fills cells without a value and leaves the others as they are.',
    ),
  ]),
]
