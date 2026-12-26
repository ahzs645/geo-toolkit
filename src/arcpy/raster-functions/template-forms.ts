/*
 * How the functions of a .rft.xml file go with those here. The numbers of choices are those of Esri's page "Raster
 * function objects", and the names of the arguments those of templates that ArcGIS Pro wrote.
 */
type Choice = Record<string, number>
/** Which raster of a step an argument of the file is. `many`: a list, of which one parameter or several take their share. */
type Inputs = { of: [ours: string, theirs: string][] } | { list: string[] | string }
export type FunctionForm = {
  /** "Slope", for SlopeFunction. */
  type: string
  call: string
  inputs: Inputs
  /** The other arguments: a number, a check box, or a choice with its numbers. */
  args: [ours: string, theirs: string, kind: 'double' | 'int' | 'boolean' | 'string' | Choice][]
  /** Arguments with one value for this function, such as the operation. */
  fixed?: [theirs: string, value: number][]
  /** Parameters that the file has no place for: with one of them filled in, the step cannot be written as Esri's. */
  without?: string[]
}
const count = (all: string, from = 0): Choice => Object.fromEntries(all.split(' ').map((name, i) => [name, i + from]))
const extent: FunctionForm['args'][number] = ['extent_type', 'ExtentType', count('FIRSTOF INTERSECTION UNION LASTOF')]
const cells: FunctionForm['args'][number] = [
  'cellsize_type',
  'CellsizeType',
  count('FIRSTOF MINOF MAXOF MEANOF LASTOF'),
]
const sizes: FunctionForm['args'] = [
  ['z_factor', 'ZFactor', 'double'],
  ['pixel_size_power', 'PSPower', 'double'],
  ['pixel_size_factor', 'PSZFactor', 'double'],
  ['remove_edge_effect', 'RemoveEdgeEffect', 'boolean'],
]
export const methods: Choice = {
  ...count('USER_DEFINED NDVI SAVI TSAVI MSAVI GEMI PVI GVI SULTAN VARI GNDVI SR NDVIRE SRRE MTVI2 RTVICORE CIRE CIG NDWI EVI IRON_OXIDE FERROUS_MINERALS CLAY_MINERALS WNDWI BAI NBR NDBI NDMI NDSI MNDWI'),
} // prettier-ignore
const kinds: Choice = count(
  'USER_DEFINED LINE_DETECTION_HORIZONTAL LINE_DETECTION_VERTICAL LINE_DETECTION_LEFT_DIAGONAL LINE_DETECTION_RIGHT_DIAGONAL GRADIENT_NORTH GRADIENT_WEST GRADIENT_EAST GRADIENT_SOUTH GRADIENT_NORTH_EAST GRADIENT_NORTH_WEST SMOOTH_ARITHMETIC_MEAN SMOOTHING_3X3 SMOOTHING_5X5 SHARPENING_3X3 SHARPENING_5X5 LAPLACIAN_3X3 LAPLACIAN_5X5 SOBEL_HORIZONTAL SOBEL_VERTICAL SHARPEN SHARPEN_MORE POINT_SPREAD', -1,
) // prettier-ignore
/** The operations of a LocalFunction on one or two rasters. */
const local: [code: number, name: string, inputs?: 2][] = [
  [1, 'Plus', 2], [2, 'Minus', 2], [3, 'Times', 2], [4, 'SquareRoot'], [5, 'Power', 2], [6, 'ACos'], [7, 'ASin'], [8, 'ATan'], [9, 'ATanH'], [10, 'Abs'], [17, 'BooleanAnd', 2], [18, 'BooleanNot'], [19, 'BooleanOr', 2],
  [20, 'BooleanXOr', 2], [21, 'Cos'], [22, 'CosH'], [23, 'Divide', 2], [24, 'EqualTo', 2], [25, 'Exp'], [26, 'Exp10'], [27, 'Exp2'], [28, 'GreaterThan', 2], [29, 'GreaterThanEqual', 2], [30, 'Int'], [32, 'Float'],
  [33, 'LessThan', 2], [34, 'LessThanEqual', 2], [35, 'Ln'], [36, 'Log10'], [37, 'Log2'], [44, 'Mod', 2], [45, 'Negate'], [46, 'NotEqual', 2], [48, 'RoundDown'], [49, 'RoundUp'], [51, 'Sin'], [52, 'SinH'], [53, 'Square'],
  [56, 'Tan'], [57, 'TanH'], [59, 'ACosH'], [60, 'ASinH'], [61, 'ATan2', 2],
] // prettier-ignore
const operation = (code: number, name: string, list: string[], without?: string[]): FunctionForm => ({
  type: 'Local',
  call: 'sa.' + name,
  inputs: { list },
  args: [],
  fixed: [['Operation', code]],
  ...(without ? { without } : {}),
})
const plain = 'in_raster_or_constant'
export const functionForms: readonly FunctionForm[] = [
  {
    type: 'Slope',
    call: 'functions.Slope',
    inputs: { of: [['dem', 'DEM']] },
    args: [['scaling', 'SlopeType', count('DEGREE PERCENT_RISE SCALED', 1)], ...sizes],
  },
  { type: 'Aspect', call: 'functions.Aspect', inputs: { of: [['raster', 'Raster']] }, args: [] },
  {
    type: 'Curvature',
    call: 'functions.Curvature',
    inputs: { of: [['raster', 'Raster']] },
    args: [
      ['curvature_type', 'Type', count('STANDARD PLANFORM PROFILE')],
      ['z_factor', 'ZFactor', 'double'],
    ],
  },
  {
    type: 'Hillshade',
    call: 'functions.Hillshade',
    inputs: { of: [['raster', 'DEM']] },
    args: [
      ['hillshade_type', 'HillshadeType', count('TRADITIONAL MULTIDIRECTIONAL')],
      ['azimuth', 'Azimuth', 'double'],
      ['altitude', 'Altitude', 'double'],
      ['scaling', 'SlopeType', { NONE: 1, ADJUSTED: 3 }],
      ...sizes,
    ],
  },
  { type: 'CompositeBand', call: 'functions.CompositeBands', inputs: { list: 'rasters' }, args: [cells, extent] },
  {
    type: 'BandArithmetic',
    call: 'functions.BandArithmetic',
    inputs: { of: [['raster', 'Raster']] },
    args: [
      ['method', 'Method', methods],
      ['band_indexes', 'BandIndexes', 'string'],
    ],
  },
  {
    type: 'Convolution',
    call: 'functions.Convolution',
    inputs: { of: [['raster', 'Raster']] },
    args: [['type', 'Type', kinds]],
    without: ['kernel'],
  },
  {
    type: 'Statistics',
    call: 'functions.Statistics',
    inputs: { of: [['raster', 'Raster']] },
    args: [
      ['statistics_type', 'Type', count('MINIMUM MAXIMUM MEAN STD MEDIAN MAJORITY MINORITY', 1)],
      ['kernel_columns', 'KernelColumns', 'int'],
      ['kernel_rows', 'KernelRows', 'int'],
      ['fill_nodata_only', 'FillNoDataOnly', 'boolean'],
    ],
  },
  {
    type: 'Arithmetic',
    call: 'functions.Arithmetic',
    inputs: {
      of: [
        ['raster', 'Raster'],
        ['raster2', 'Raster2'],
      ],
    },
    args: [['operation', 'Operation', count('PLUS MINUS MULTIPLY DIVIDE POWER MODE', 1)], extent, cells],
  },
  ...local.map(([code, name, two]) => operation(code, name, two ? [plain + '1', plain + '2'] : [plain])),
  operation(31, 'IsNull', ['in_raster']),
  operation(50, 'SetNull', ['in_conditional_raster', 'in_false_raster_or_constant'], ['where_clause']),
  operation(
    78,
    'Con',
    ['in_conditional_raster', 'in_true_raster_or_constant', 'in_false_raster_or_constant'],
    ['where_clause'],
  ),
]
