import type { Job } from '../engine.js'
import { isEmpty, layersIn, systemTool, toolJob, type ToolValues } from '../system-tools/index.js'
import type { ToolParameter } from '../system-tools/types.js'
import { bands, looks } from './bands.js'
import { fn, type RasterFunction } from './shared.js'
import { surface } from './surface.js'

export { bandOrder } from './bands.js'
export {
  readFunctionTemplate,
  renameInput,
  withoutLayers,
  writeFunctionTemplate,
  type FunctionTemplate,
} from './template.js'
export type { RasterFunction } from './shared.js'

const constant = (name: string, label = 'Raster'): ToolParameter => ({
  name,
  label,
  type: 'Raster Layer; Constant',
  help: 'A raster, or one number for every cell.',
})
const math = 'Math'
const logical = 'Math: Logical'
const turns = 'Math: Trigonometric'
/** Functions of one or two rasters: as the stand-in calls them, as Pro does, and what they give. */
const plain: [category: string, call: string, title: string, about: string, inputs?: 2][] = [
  [math, 'Abs', 'Abs', 'Leaves out the minus sign.'],
  [math, 'Divide', 'Divide', 'Divides the first by the second. Whole numbers give whole numbers.', 2],
  [math, 'Exp', 'Exp', 'Raises e to the power of each value.'],
  [math, 'Exp10', 'Exp10', 'Raises 10 to the power of each value.'],
  [math, 'Exp2', 'Exp2', 'Raises 2 to the power of each value.'],
  [math, 'Float', 'Float', 'Makes decimal numbers of whole ones.'],
  [math, 'Int', 'Int', 'Cuts the decimals off.'],
  [math, 'Ln', 'Ln', 'Finds the natural logarithm.'],
  [math, 'Log10', 'Log10', 'Finds the logarithm to base 10.'],
  [math, 'Log2', 'Log2', 'Finds the logarithm to base 2.'],
  [math, 'Minus', 'Minus', 'Subtracts the second from the first.', 2],
  [math, 'Mod', 'Mod', 'Finds what is left when the first is divided by the second.', 2],
  [math, 'Negate', 'Negate', 'Changes the sign.'],
  [math, 'Plus', 'Plus', 'Adds two rasters, or a number to one.', 2],
  [math, 'Power', 'Power', 'Raises the first to the power of the second.', 2],
  [math, 'RoundDown', 'Round Down', 'Gives the next lower whole number.'],
  [math, 'RoundUp', 'Round Up', 'Gives the next higher whole number.'],
  [math, 'Square', 'Square', 'Multiplies each value by itself.'],
  [math, 'SquareRoot', 'Square Root', 'Finds the square root.'],
  [math, 'Times', 'Times', 'Multiplies two rasters, or one by a number.', 2],
  [logical, 'BooleanAnd', 'Boolean And', 'Gives 1 where both are not 0.', 2],
  [logical, 'BooleanNot', 'Boolean Not', 'Gives 1 where the value is 0, and 0 elsewhere.'],
  [logical, 'BooleanOr', 'Boolean Or', 'Gives 1 where one of them is not 0.', 2],
  [logical, 'BooleanXOr', 'Boolean Xor', 'Gives 1 where just one of them is not 0.', 2],
  [logical, 'EqualTo', 'Equal To', 'Gives 1 where both are the same.', 2],
  [logical, 'GreaterThan', 'Greater Than', 'Gives 1 where the first is more.', 2],
  [logical, 'GreaterThanEqual', 'Greater Than Equal', 'Gives 1 where the first is as much or more.', 2],
  [logical, 'LessThan', 'Less Than', 'Gives 1 where the first is less.', 2],
  [logical, 'LessThanEqual', 'Less Than Equal', 'Gives 1 where the first is as much or less.', 2],
  [logical, 'NotEqual', 'Not Equal', 'Gives 1 where they differ.', 2],
  [turns, 'ACos', 'ACos', 'Finds the angle of a cosine, in radians.'],
  [turns, 'ACosH', 'ACosH', 'Finds the inverse of the hyperbolic cosine.'],
  [turns, 'ASin', 'ASin', 'Finds the angle of a sine, in radians.'],
  [turns, 'ASinH', 'ASinH', 'Finds the inverse of the hyperbolic sine.'],
  [turns, 'ATan', 'ATan', 'Finds the angle of a tangent, in radians.'],
  [turns, 'ATan2', 'ATan2', 'Finds the angle of the first over the second, in radians.', 2],
  [turns, 'ATanH', 'ATanH', 'Finds the inverse of the hyperbolic tangent.'],
  [turns, 'Cos', 'Cos', 'Finds the cosine of an angle in radians.'],
  [turns, 'CosH', 'CosH', 'Finds the hyperbolic cosine.'],
  [turns, 'Sin', 'Sin', 'Finds the sine of an angle in radians.'],
  [turns, 'SinH', 'SinH', 'Finds the hyperbolic sine.'],
  [turns, 'Tan', 'Tan', 'Finds the tangent of an angle in radians.'],
  [turns, 'TanH', 'TanH', 'Finds the hyperbolic tangent.'],
]
/** Spatial Analyst tools that are functions too: the same form, but for the output. */
const tools: [call: string, category: string, title?: string][] = [
  ['sa.WeightedOverlay', 'Analysis'],
  ['sa.SegmentMeanShift', 'Classification'],
  ['sa.EucDistance', 'Distance (Legacy)'],
  ['sa.Fill', 'Hydrology'],
  ['sa.FlowAccumulation', 'Hydrology'],
  ['sa.FlowDirection', 'Hydrology'],
  ['sa.RasterCalculator', math, 'Calculator'],
  ['sa.Con', 'Math: Conditional'],
  ['sa.SetNull', 'Math: Conditional'],
  ['sa.IsNull', logical],
  ['sa.FocalStatistics', 'Statistical'],
  ['sa.ZonalStatistics', 'Statistical'],
  ['sa.Viewshed', 'Surface'],
]
/** The functions that can be run, by heading and title. */
export const rasterFunctions: readonly RasterFunction[] = [
  ...surface,
  ...bands,
  ...looks,
  ...plain.map(([category, call, title, about, inputs]) => {
    const name = 'in_raster_or_constant'
    return fn('sa.' + call, title, category, about, inputs ? [constant(name + '1'), constant(name + '2', 'Raster2')] : [constant(name)])
  }), // prettier-ignore
  ...tools.map(([call, category, title]) => {
    const tool = systemTool(call)!
    // The pane fills in a raster's own field of values, which the tool leaves empty.
    const params = tool.params
      .filter((p) => !p.output)
      .map((p) => (call === 'sa.ZonalStatistics' && p.name === 'zone_field' ? { ...p, default: 'Value' } : p))
    return fn(call, title ?? tool.title, category, tool.about, params)
  }),
]
const byCall = new Map(rasterFunctions.map((f) => [f.call.toLowerCase(), f]))
/** By its call: "functions.Slope", "sa.Fill". */
export const rasterFunction = (call: string) => byCall.get(call.toLowerCase())

const none = 'This function is not worked out here.'
const times = 'Rasters here have no dimensions such as time.'
const lidar = 'LAS data and terrain datasets are not here.'
const radar = 'Radar images are not here.'
const withTool = (tool: string) => `Use the ${tool} tool.`
/** ArcGIS Pro's pane, heading by heading. A name with a reason is one that is not here. */
const pane: [category: string, items: (string | [title: string, missing: string])[]][] = [
  [
    'Analysis',
    [
      ['Binary Thresholding', none], ['CCDC Analysis', times], ['Compute Change', none], ['Detect Change Using Change Analysis', times], ['Generate Trend', times], ['Gradient', none], ['Heat Index', none], ['Kernel Density', none], ['LandTrendr Analysis', times],
      'NDVI', ['NDVI Colorized', 'Its colours are Esri’s own. Use NDVI, then Colormap.'], ['Predict Using Trend', times], ['Process Raster Collection', times], ['Tasseled Cap Transformation', none], 'Weighted Overlay', 'Weighted Sum', ['Wind Chill', none],
    ],
  ],
  ['Appearance', [['Contrast and Brightness', none], 'Convolution', ['Pansharpen', none], ['Statistics and Histogram', none], 'Stretch']],
  [
    'Classification',
    [
      ['Classify', withTool('Classify Raster')], ['Linear Spectral Unmixing', none], ['ML Classify', withTool('Maximum Likelihood Classification')], ['Predict Using Regression', none], ['Region Grow', none], ['Region Pixel Count', withTool('Region Group')], 'Segment Mean Shift',
    ],
  ],
  [
    'Conversion',
    [
      ['Color Model Conversion', none], 'Colormap', ['Colormap To RGB', none], ['Grayscale', none], ['LAS Dataset To Raster', lidar], ['LAS to Raster', lidar], ['Rasterize Attributes', withTool('Feature to Raster')], ['Rasterize Features', withTool('Feature to Raster')],
      ['Spectral Conversion', none], ['Terrain To Raster', lidar], ['Trend to RGB', times], ['Unit Conversion', 'Use Times with the factor.'], ['Vector Field', none],
    ],
  ],
  ['Correction', [['Apparent Reflectance', 'Rasters here do not say how their sensor was set.'], ['Geometric', none]]],
  [
    'Data management',
    [
      ['Aggregate', none], ['Aggregate Multidimensional Raster', times], 'Attribute Table', ['Boundary Clean', none], ['Buffered', 'Every step here keeps its cells in memory.'], ['Cached Raster', 'Every step here keeps its cells in memory.'], 'Clip', 'Composite Bands',
      ['Constant', 'Use Times with 0, then Plus.'], ['Create Color Composite', 'Use Extract Bands.'], ['Expand', none], 'Extract Bands', ['Geometric Median', none], ['Interpolate Irregular Data', none], ['Interpolate Raster By Dimension', times], ['Key Metadata', none],
      ['Label Bad Bands', none], 'Mask', ['Merge Raster', withTool('Mosaic To New Raster')], ['Mosaic Rasters By Band Indices', none], ['Mosaic Rasters', withTool('Mosaic To New Raster')], ['Multidimensional Filter', times], ['Multidimensional Raster', times], ['Nibble', none],
      ['Random', none], ['Raster Info', none], ['Recast', 'Choose an Output Pixel Type on the General tab.'], ['Region Group', none], ['Reproject', withTool('Project Raster')], ['Resample', withTool('Resample')], ['Shrink', none], ['Subset Bands', 'Use Extract Bands.'], ['Swath', none],
      ['Transpose Bits', none],
    ],
  ],
  ['Distance', ['Distance Accumulation', 'Distance Allocation', 'Least Cost Corridor', 'Optimal Path As Raster'].map((t) => [t, none])],
  [
    'Distance (Legacy)',
    [
      ...['Corridor', 'Cost Allocation', 'Cost Back Link', 'Cost Distance', 'Cost Path', 'Euclidean Allocation', 'Euclidean Back Direction', 'Euclidean Direction'].map((t): [string, string] => [t, none]), 'Euclidean Distance',
      ...['Least Cost Path', 'Path Distance', 'Path Distance Allocation', 'Path Distance Back Link'].map((t): [string, string] => [t, none]),
    ],
  ],
  ['Hydrology', ['Fill', 'Flow Accumulation', 'Flow Direction', ...['Flow Distance', 'Flow Length', 'Sink', 'Snap Pour Point', 'Stream Link', 'Stream Order', 'Watershed'].map((t): [string, string] => [t, none])]],
  ['Math', ['Abs', 'Arithmetic', 'Band Arithmetic', 'Calculator', 'Divide', 'Exp', 'Exp10', 'Exp2', 'Float', 'Int', 'Ln', 'Log10', 'Log2', 'Minus', 'Mod', 'Negate', 'Plus', 'Power', 'Round Down', 'Round Up', 'Square', 'Square Root', 'Times']],
  ['Math: Conditional', ['Con', 'Set Null']],
  [
    'Math: Logical',
    [
      ...['Bitwise And', 'Bitwise Left Shift', 'Bitwise Not', 'Bitwise Or', 'Bitwise Right Shift', 'Bitwise Xor'].map((t): [string, string] => [t, none]), 'Boolean And', 'Boolean Not', 'Boolean Or', 'Boolean Xor', 'Equal To', 'Greater Than', 'Greater Than Equal',
      'Is Null', 'Less Than', 'Less Than Equal', 'Not Equal',
    ],
  ],
  ['Math: Trigonometric', ['ACos', 'ACosH', 'ASin', 'ASinH', 'ATan', 'ATan2', 'ATanH', 'Cos', 'CosH', 'Sin', 'SinH', 'Tan', 'TanH']],
  ['Reclass', [['Lookup', none], 'Remap', ['Zonal Remap', 'Use Remap, or Zonal Statistics.']]],
  ['SAR', ['Complex', 'Radar Calibration', 'SAR Indices', 'Sentinel-1 Radiometric Correction', 'Sentinel-1 Thermal Noise Removal', 'Speckle', 'Terrain Flatten', 'Thermal Noise Removal'].map((t) => [t, radar])],
  ['Statistical', [['ArgStatistics', none], 'Cell Statistics', ['Dimensional Moving Statistics', times], 'Focal Statistics', 'Statistics', 'Zonal Statistics']],
  ['Surface', ['Aspect', 'Aspect-Slope', ['Contour', withTool('Contour')], 'Curvature', ['Elevation Void Fill', 'Use Statistics with Only fill NoData pixels.'], 'Hillshade', 'Shaded Relief', 'Slope', ['Surface Parameters', none], 'Viewshed']],
] // prettier-ignore
export type FunctionEntry = { title: string; call: string } | { title: string; missing: string }
/** What the Raster Functions pane lists, in ArcGIS Pro's order: functions to open, and those that are not here with why. */
export const rasterFunctionList: { category: string; items: FunctionEntry[] }[] = pane.map(([category, items]) => ({
  category,
  items: items.map((item) =>
    typeof item === 'string'
      ? { title: item, call: rasterFunctions.find((f) => f.title === item && f.toolset === category)!.call }
      : { title: item[0], missing: item[1] },
  ),
}))

/** What stands behind a name: another step, or a layer of another name. A name without one is a layer. */
export type FunctionInput = FunctionStep | { layer: string }
/** One function with its form filled in, and what its rasters are made of: plain data, to keep with a project. */
export type FunctionStep = {
  /** "functions.Slope" */
  function: string
  values: ToolValues
  /** What its results are called, where it has a name of its own. */
  name?: string
  description?: string
  /** "U8", "F32"... The function's own, when left out. */
  pixel?: string
  /** For the names of layers in `values`. */
  inputs?: Record<string, FunctionInput>
}
/** The choices of Output Pixel Type. */
export const pixelTypes = [
  ['UNKNOWN', 'Unknown'], ['U1', '1 Bit'], ['U2', '2 Bit'], ['U4', '4 Bit'], ['U8', '8 Bit Unsigned'], ['S8', '8 Bit Signed'], ['U16', '16 Bit Unsigned'], ['S16', '16 Bit Signed'], ['U32', '32 Bit Unsigned'], ['S32', '32 Bit Signed'],
  ['F32', '32 Bit Float'], ['F64', '64 Bit Double'],
].map(([value, label]) => ({ value, label })) // prettier-ignore

const isStep = (input: FunctionInput): input is FunctionStep => 'function' in input
const named = (p: ToolParameter, values: ToolValues): string[] => {
  const value = values[p.name]
  if (isEmpty(value)) return []
  if (/Layer|Table View/.test(p.type) && !p.output) {
    const all = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && !!v)
    return p.type.endsWith('Constant') ? all.filter((v) => !Number.isFinite(Number(v))) : all
  }
  return layersIn(p, value)
}
/** The names in a step's own values that stand for layers or other steps. */
export const functionNames = (step: FunctionStep): string[] => [
  ...new Set((rasterFunction(step.function)?.params ?? []).flatMap((p) => named(p, step.values))),
]
/** The layers a chain reads. */
export const functionLayers = (step: FunctionStep): string[] => [
  ...new Set(
    functionNames(step).flatMap((name) => {
      const input = step.inputs?.[name]
      return !input ? [name] : isStep(input) ? functionLayers(input) : [input.layer]
    }),
  ),
]
type Told = { tool: string; params: unknown[]; inputs: Record<string, unknown>; pixel?: string }
function told(step: FunctionStep): Told {
  const f = rasterFunction(step.function)
  if (!f) throw Error(`The raster function ${step.function} is not here.`)
  // Where there is only one choice, it is the only thing the stand-in does.
  const sent = f.params.filter((p) => !p.choices || p.choices.filter((c) => !c.missing).length > 1)
  const params = toolJob({ ...f, params: sent }, step.values).params.map(({ name, type, value }) => ({
    name,
    type,
    value,
  }))
  const inputs = Object.fromEntries(
    functionNames(step).flatMap((name) => {
      const input = step.inputs?.[name]
      return input ? [[name, isStep(input) ? told(input) : input]] : []
    }),
  )
  return { tool: f.call, params, inputs, ...(step.pixel ? { pixel: step.pixel } : {}) }
}
/** The parts of a job that works a chain out as the raster `output`. The layers are for the host to add. */
export const functionJob = (step: FunctionStep, output: string) =>
  ({
    live: true,
    grids: true,
    call: { tool: 'functions.Chain', settings: {} },
    params: [
      { name: 'raster_function', type: 'String', direction: 'Input', value: JSON.stringify(told(step)) },
      { name: 'out_raster_dataset', type: 'Raster Dataset', direction: 'Output', value: output },
    ],
  }) satisfies Partial<Job>
