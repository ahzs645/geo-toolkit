import type { SystemTool, ToolChoice, ToolColumn, ToolParameter, ToolType } from './types.js'

/** Choices written as "KEYWORD: Label", or "KEYWORD: Label !why not" for one the stand-in lacks. */
export const choices = (...all: string[]): ToolChoice[] =>
  all.map((text) => {
    const [, value, label, missing] = /^(\S+): (.*?)(?: !(.+))?$/.exec(text)!
    return { value, label, ...(missing ? { missing } : {}) }
  })
type More = Partial<ToolParameter>
export const param = (name: string, label: string, type: ToolType, help: string, more: More = {}): ToolParameter => ({
  name,
  label,
  type,
  help,
  ...more,
})
/** A check box. It starts as `on` says. */
export const check = (
  name: string,
  label: string,
  keywords: [on: string, off: string],
  on: boolean,
  help: string,
  more: More = {},
) => param(name, label, 'Boolean', help, { optional: true, keywords, default: String(on), ...more })
export const features = (
  name = 'in_features',
  label = 'Input Features',
  help = 'The layer to work on.',
  more: More = {},
) => param(name, label, 'Feature Layer', help, more)
export const outFeatures = (name = 'out_feature_class', label = 'Output Feature Class', help = 'The new layer.') =>
  param(name, label, 'Feature Class', help, { output: true })
export const outTable = (help = 'The new table.', more: More = {}) =>
  param('out_table', 'Output Table', 'Table', help, { output: true, ...more })
export const tool = (
  call: string,
  title: string,
  toolset: string,
  about: string,
  params: ToolParameter[],
  settings: string[],
  more: { effect?: SystemTool['effect']; grids?: true; page?: string } = {},
): SystemTool => {
  const box = call.split('.')[0]
  const [folder, toolbox] = boxes[box]
  const page = more.page ?? title.toLowerCase().replace(/ /g, '-')
  return {
    call,
    title,
    toolbox,
    toolset,
    about,
    params,
    settings,
    page: `https://doc.esri.com/en/arcgis-pro/latest/tool-reference/${folder}/${page}.html`,
    ...(more.effect ? { effect: more.effect } : {}),
    ...(more.grids ? { grids: more.grids } : {}),
  }
}
const boxes: Record<string, [folder: string, toolbox: string]> = {
  cartography: ['cartography', 'Cartography Tools'],
  analysis: ['analysis', 'Analysis Tools'],
  management: ['data-management', 'Data Management Tools'],
  conversion: ['conversion', 'Conversion Tools'],
  sa: ['spatial-analyst', 'Spatial Analyst Tools'],
  ddd: ['3d-analyst', '3D Analyst Tools'],
  stats: ['spatial-statistics', 'Spatial Statistics Tools'],
  edit: ['editing', 'Editing Tools'],
}

/** The settings of tools that write shapes, in the order of ArcGIS Pro's Environments tab. */
export const forShapes = [
  'outputCoordinateSystem',
  'geographicTransformations',
  'extent',
  'XYResolution',
  'XYTolerance',
  'configKeyword',
]
export const forOverlays = [...forShapes, 'qualifiedFieldNames', 'parallelProcessingFactor']
export const forRasters = [
  'outputCoordinateSystem',
  'geographicTransformations',
  'extent',
  'snapRaster',
  'cellSize',
  'mask',
]

const flat = 'Shapes here have no heights.'
export const relations = (...more: string[]) =>
  choices(
    'INTERSECT: Intersect',
    'INTERSECT_3D: Intersect 3D !' + flat,
    'WITHIN_A_DISTANCE: Within a distance',
    'WITHIN_A_DISTANCE_GEODESIC: Within a distance geodesic !Use Within a distance in a coordinate system in metres.',
    'WITHIN_A_DISTANCE_3D: Within a distance 3D !' + flat,
    'CONTAINS: Contains',
    'COMPLETELY_CONTAINS: Completely contains',
    'CONTAINS_CLEMENTINI: Contains Clementini',
    'WITHIN: Within',
    'COMPLETELY_WITHIN: Completely within',
    'WITHIN_CLEMENTINI: Within Clementini',
    'ARE_IDENTICAL_TO: Are identical to',
    'BOUNDARY_TOUCHES: Boundary touches',
    'SHARE_A_LINE_SEGMENT_WITH: Share a line segment with',
    'CROSSED_BY_THE_OUTLINE_OF: Crossed by the outline of',
    'HAVE_THEIR_CENTER_IN: Have their center in',
    ...more,
  )
export const matches = relations(
  'CLOSEST: Closest',
  'CLOSEST_GEODESIC: Closest geodesic !Use Closest in a coordinate system in metres.',
  'LARGEST_OVERLAP: Largest overlap',
)
const statistics = choices(
  'SUM: Sum',
  'MEAN: Mean',
  'MIN: Minimum',
  'MAX: Maximum',
  'RANGE: Range',
  'STD: Standard deviation',
  'COUNT: Count',
  'FIRST: First',
  'LAST: Last',
  'MEDIAN: Median',
  'VARIANCE: Variance',
  'UNIQUE: Unique',
  'CONCATENATE: Concatenate',
  'MODE: Mode',
)
export const statisticColumns: ToolColumn[] = [
  { label: 'Field', type: 'Field' },
  { label: 'Statistic Type', type: 'Choice', choices: statistics },
]
export const sortColumns: ToolColumn[] = [
  { label: 'Field', type: 'Field' },
  { label: 'Sort Method', type: 'Choice', choices: choices('ASCENDING: Ascending', 'DESCENDING: Descending') },
]
export const separator = param(
  'concatenation_separator',
  'Concatenation Separator',
  'String',
  'What stands between values that the Concatenate statistic joins.',
  { optional: true },
)
export const tolerance = (name = 'cluster_tolerance') =>
  param(name, 'XY Tolerance', 'Linear Unit', 'How close corners may be to count as the same.', {
    optional: true,
    missing: 'Overlays here use the exact coordinates.',
  })
export const precision = check(
  'precision',
  'Use maximum precision',
  ['MAX_PRECISION', 'DEFAULT_PRECISION'],
  true,
  'Works with every digit of the coordinates.',
  { missing: 'Overlays here always use the exact coordinates.' },
)
export const planar = (more: More = {}, geodesic = '') =>
  param('method', 'Method', 'String', 'Whether distances are measured on the flat map or on the curved Earth.', {
    optional: true,
    default: 'PLANAR',
    choices: choices('PLANAR: Planar', 'GEODESIC: Geodesic' + geodesic),
    ...more,
  })
/** The units of a distance, by the keyword a tool's text has: "20 Meters". */
export const areaUnits = choices(
  'SquareKilometers: Square Kilometers',
  'Hectares: Hectares',
  'Ares: Ares',
  'SquareMeters: Square Meters',
  'SquareCentimeters: Square Centimeters',
  'SquareMillimeters: Square Millimeters',
  'SquareMilesInt: Square Statute Miles',
  'Acres: International Acres',
  'SquareYardsInt: Square International Yards',
  'SquareFeetInt: Square International Feet',
  'SquareInches: Square Inches',
)
export const distanceUnits = choices(
  'Kilometers: Kilometers',
  'Meters: Meters',
  'Centimeters: Centimeters',
  'Millimeters: Millimeters',
  'NauticalMilesInt: International Nautical Miles',
  'MilesInt: Statute Miles',
  'YardsInt: International Yards',
  'FeetInt: International Feet',
  'Inches: Inches',
  'DecimalDegrees: Decimal Degrees',
)
export const outUnits = choices(
  'Kilometers: Kilometers',
  'Meters: Meters',
  'NauticalMilesInt: International Nautical Miles',
  'MilesInt: Statute Miles',
  'YardsInt: International Yards',
  'FeetInt: International Feet',
)
export const fieldTypes = choices(
  'SHORT: Short (16-bit integer)',
  'LONG: Long (32-bit integer)',
  'BIGINTEGER: Big integer (64-bit integer)',
  'FLOAT: Float (32-bit floating point)',
  'DOUBLE: Double (64-bit floating point)',
  'TEXT: Text',
  'DATE: Date',
  'BLOB: BLOB (binary data) !A table here holds no files.',
  'GUID: GUID (globally unique identifier) !A table here has no such fields.',
  'RASTER: Raster !A table here holds no pictures.',
)
export const matchFields = (from: string[], group: string) =>
  param('match_fields', 'Match Fields', 'Value Table', 'Pairs of fields whose values also have to be equal.', {
    optional: true,
    group,
    from,
    missing: 'Joins here go by place only.',
  })
export const fieldMap = (from: string[], more: More = { group: 'Fields' }, name = 'field_mapping') =>
  param(
    name,
    'Field Map',
    'Field Mappings',
    'The fields of the output, in order: where each takes its values from, and what becomes of several.',
    { optional: true, from, ...more },
  )

export const table = (name = 'in_table', label = 'Input Table', help = 'The table, or layer, to work on.') =>
  param(name, label, 'Table View', help)
export const domains = check(
  'enforce_domains',
  'Enforce Domains',
  ['ENFORCE_DOMAINS', 'NO_ENFORCE_DOMAINS'],
  false,
  'Refuses values that a field’s rules do not allow.',
  { missing: 'Fields here have no domains.' },
)
export const keyword = (more: More = {}) =>
  param('config_keyword', 'Configuration Keyword', 'String', 'How a database stores the data.', {
    optional: true,
    missing: 'Geodatabases here have no storage settings.',
    ...more,
  })
