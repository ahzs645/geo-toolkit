import { systemTool, systemTools, type SystemTool, type ToolParameter, type ToolType } from '../system-tools/index.js'

/*
 * The tools a model can have: those of every form, and those that only ModelBuilder has. The latter have the names ArcGIS
 * keeps in a model where one was seen (Iterate Multivalue, Parse Path), and the names of its help for the others.
 */
/** A result that a tool gives back without being told a name for it: the layer it changed, or a value. */
export type Derived = { name: string; label: string; type: string }
export type ModelTool = SystemTool & {
  /** It repeats the other steps for each of its values. A model has one at most. */
  iterator?: true
  /** What it gives. Those of other tools follow from what they do. */
  gives?: Derived[]
}

const page = (name: string) =>
  'https://pro.arcgis.com/en/pro-app/latest/tool-reference/modelbuilder-toolbox/' + name + '.htm'
const toolbox = 'Model Tools'
type Parts = [call: string, title: string, about: string, params: ToolParameter[], gives: Derived[]]
const made = (toolset: string, iterator: boolean) => ([call, title, about, params, gives]: Parts): ModelTool => ({
  call: 'model.' + call, title, toolbox, toolset, about, params, gives, settings: [], page: page(title.toLowerCase().replace(/ /g, '-')), ...(iterator ? { iterator } : {}),
}) // prettier-ignore
const value = (type = 'GPString'): Derived => ({ name: 'value', label: 'Value', type })
const workspace: ToolParameter = {
  name: 'in_workspace', label: 'Workspace', type: 'Workspace', default: 'project.gdb', help: 'The geodatabase whose data it goes through: that of the project.',
} // prettier-ignore
const wildcard: ToolParameter = {
  name: 'wildcard', label: 'Wildcard', type: 'String', optional: true, help: 'Only names that fit this, where * stands for any letters: “block*”.',
} // prettier-ignore
const field = (name: string, label: string, from: string): ToolParameter => ({
  name, label, type: 'Field', from: [from], help: 'The field whose values it goes by.',
}) // prettier-ignore
const types: ToolParameter = {
  name: 'data_type', label: 'Data Type', type: 'String', optional: true, default: 'Any value', help: 'What kind of value it gives.',
  choices: ['Any value', 'Double', 'Long', 'String', 'Boolean', 'Linear Unit'].map((v) => ({ value: v, label: v })),
} // prettier-ignore
const flag = (name: string, label: string, help: string): ToolParameter => ({
  name, label, type: 'Boolean', optional: true, default: 'false', help,
}) // prettier-ignore
const table = (name = 'in_table', label = 'Input Table'): ToolParameter => ({
  name, label, type: 'Table View', help: 'The layer or table it reads.',
}) // prettier-ignore
const features: ToolParameter = {
  name: 'in_features',
  label: 'In Features',
  type: 'Feature Layer',
  help: 'The layer whose features it goes through.',
}
const by = (from: string): ToolParameter => ({
  name: 'group_by_fields', label: 'Group By Fields', type: 'Field', from: [from], multiple: true, optional: true, help: 'Features with the same values here go together. Without any, each goes by itself.',
}) // prettier-ignore

const iterators = ([
  ['For', 'For', 'Counts from one number to another, and runs the model for each.', [
    { name: 'from_value', label: 'From Value', type: 'Double', default: '0', help: 'The first number.' },
    { name: 'to_value', label: 'To Value', type: 'Double', help: 'The last number.' },
    { name: 'by_value', label: 'By Value', type: 'Double', default: '1', help: 'How much is added each time.' },
  ], [value('GPDouble')]],
  ['IterateFeatureSelection', 'Iterate Feature Selection', 'Goes through the features of a layer, or groups of them.', [
    features, by('in_features'), flag('skip_nulls', 'Skip Null Values', 'Leaves out features without a value in those fields.'),
  ], [{ name: 'out_feature', label: 'Selected Features', type: 'GPFeatureLayer' }, value()]],
  ['IterateRowSelection', 'Iterate Row Selection', 'Goes through the rows of a table, or groups of them.', [
    table(), by('in_table'), flag('skip_nulls', 'Skip Null Values', 'Leaves out rows without a value in those fields.'),
  ], [{ name: 'out_table', label: 'Selected Rows', type: 'GPTableView' }, value()]],
  ['IterateFieldValues', 'Iterate Field Values', 'Goes through the values of a field.', [
    table(), field('field', 'Field', 'in_table'), types,
    { ...flag('unique_values', 'Unique Values', 'Takes each value once.'), default: 'true' },
    flag('skip_nulls', 'Skip Null Values', 'Leaves out rows without a value.'),
  ], [value()]],
  ['IterateMultivalue', 'Iterate Multivalue', 'Goes through a list of values.', [
    { name: 'in_values', label: 'Input Values', type: 'String', help: 'The values, with a semicolon between each two.' },
  ], [value()]],
  ['IterateFeatureClasses', 'Iterate Feature Classes', 'Goes through the feature classes of a geodatabase.', [
    workspace, wildcard,
    { name: 'feature_type', label: 'Feature Type', type: 'String', optional: true, default: 'ALL', help: 'Only those with these shapes.', choices: [{ value: 'ALL', label: 'All' }, { value: 'POINT', label: 'Point' }, { value: 'LINE', label: 'Line' }, { value: 'POLYGON', label: 'Polygon' }] },
  ], [{ name: 'feature_class', label: 'Feature Class', type: 'DEFeatureClass' }, { name: 'name', label: 'Name', type: 'GPString' }]],
  ['IterateRasters', 'Iterate Rasters', 'Goes through the rasters of a geodatabase.', [workspace, wildcard],
    [{ name: 'raster', label: 'Raster', type: 'DERasterDataset' }, { name: 'name', label: 'Name', type: 'GPString' }]],
  ['IterateTables', 'Iterate Tables', 'Goes through the tables of a geodatabase.', [workspace, wildcard],
    [{ name: 'table', label: 'Table', type: 'DETable' }, { name: 'name', label: 'Name', type: 'GPString' }]],
] satisfies Parts[]).map(made('Iterators', true)) // prettier-ignore
const utilities = ([
  ['CalculateValue', 'Calculate Value', 'Works out a line of Python and gives what it is.', [
    { name: 'expression', label: 'Expression', type: 'String', help: 'The line of Python. A variable of the model stands between percent signs: "%Name%".' },
    { name: 'code_block', label: 'Code Block', type: 'Python Code', optional: true, help: 'Functions that the expression uses.' },
    types,
  ], [value()]],
  ['GetFieldValue', 'Get Field Value', 'Gives the value that the first row has in a field.', [
    table(), field('field', 'Field', 'in_table'), types,
    { name: 'null_value', label: 'Null Value', type: 'String', optional: true, default: '0', help: 'What it gives when there is no value.' },
  ], [value()]],
  ['ParsePathExt', 'Parse Path', 'Takes the path of data apart.', [
    { name: 'in_data_element', label: 'Input Values', type: 'String', help: 'The path or the name, as “%Name%” or typed.' },
    flag('format', 'Format value', 'Puts an underscore for everything but letters and digits.'),
  ], [
    { name: 'path', label: 'Path', type: 'GPString' }, { name: 'name', label: 'Name', type: 'GPString' },
    { name: 'extension_type', label: 'Extension', type: 'GPString' }, { name: 'workspace_name', label: 'Workspace Name', type: 'GPString' },
  ]],
] satisfies Parts[]).map(made('Utilities', false)) // prettier-ignore

/** Tools that make a layer for the steps after them. Outside a model it would be gone at once. */
const view = (call: string, title: string, about: string, input: ToolParameter, output: ToolParameter): ModelTool => ({
  call: 'management.' + call, title, toolbox: 'Data Management Tools', toolset: 'Layers and Table Views', about, settings: [],
  page: `https://pro.arcgis.com/en/pro-app/latest/tool-reference/data-management/${title.toLowerCase().replace(/ /g, '-')}.htm`,
  params: [input, output, { name: 'where_clause', label: 'Expression', type: 'SQL Expression', from: [input.name], optional: true, help: 'Which rows the layer has.' }],
}) // prettier-ignore
const layerTools = [
  view('MakeFeatureLayer', 'Make Feature Layer', 'Makes a layer of features, or of some of them, for the other steps.', { ...features, label: 'Input Features' }, {
    name: 'out_layer', label: 'Output Layer', type: 'Feature Layer', output: true, help: 'What the layer is called.',
  }),
  view('MakeTableView', 'Make Table View', 'Makes a view of a table, or of some of its rows, for the other steps.', table(), {
    name: 'out_view', label: 'Table Name', type: 'Table View', output: true, help: 'What the view is called.',
  }),
] // prettier-ignore

/** The iterators and utilities of ModelBuilder. */
export const modelTools: readonly ModelTool[] = [...iterators, ...utilities, ...layerTools]
/** Those that are not here, for a menu that lists all. */
export const missingModelTools: readonly { title: string; toolset: 'Iterators' | 'Utilities' | 'Logical'; why: string }[] = [
  ...['While', 'Iterate Datasets', 'Iterate Fields', 'Iterate Files', 'Iterate Layers', 'Iterate Time', 'Iterate Workspaces'].map((title) => ({ title, toolset: 'Iterators' as const, why: `${title} is not here yet.` })),
  { title: 'Collect Values', toolset: 'Utilities', why: 'It hands the values of an iterator to another model, and a model cannot run another one here.' },
  ...['Custom Message', 'Select Data'].map((title) => ({ title, toolset: 'Utilities' as const, why: `${title} is not here yet.` })),
  ...['If Data Exists', 'If Field Exists', 'If Row Count Is', 'If Value Is', 'Merge Branch', 'Stop'].map((title) => ({ title, toolset: 'Logical' as const, why: 'A model has no branches here: all its steps run.' })),
] // prettier-ignore

const own = new Map(modelTools.map((tool) => [tool.call.toLowerCase(), tool]))
/** A tool by the name Python or a model has for it. */
export const modelTool = (call: string): ModelTool | undefined => systemTool(call) ?? own.get(call.toLowerCase())
/** Whether a model can have a tool. Those that the application runs itself cannot be steps. */
export const inModels = (tool: SystemTool) => !tool.host
export const toolsForModels: readonly ModelTool[] = [...systemTools.filter(inModels), ...modelTools]

const kinds: Partial<Record<ToolType, string>> = {
  'Feature Layer': 'GPFeatureLayer', 'Table View': 'GPTableView', 'Table View; Raster Layer': 'GPTableView', 'Raster Layer': 'GPRasterLayer',
  'Raster Layer; Constant': 'GPRasterLayer', 'Raster Layer; Feature Layer': 'GPRasterLayer', 'Data Element': 'GPTableView', 'Feature Class': 'DEFeatureClass',
  Table: 'DETable', 'Raster Dataset': 'DERasterDataset', Workspace: 'DEWorkspace', Field: 'Field', 'SQL Expression': 'GPSQLExpression',
  Remap: 'GPSARemap', Neighborhood: 'GPSANeighborhood', 'Linear Unit': 'GPLinearUnit', 'Areal Unit': 'GPArealUnit', 'Coordinate System': 'GPCoordinateSystem',
  'LAS Dataset Layer': 'GPLasDatasetLayer', 'LAS Dataset': 'DELasDataset', Extent: 'GPExtent', File: 'DEFile', Boolean: 'GPBoolean', Double: 'GPDouble', Long: 'GPLong',
} // prettier-ignore
/** ArcGIS's name of the data type a parameter has: that of the variable that stands for it. */
export const variableType = (p: ToolParameter) => kinds[p.type] ?? 'GPString'
/** Whether a variable holds data, and not a value such as a number. */
export const holdsData = (type: string) => /^DE(?!Workspace|Folder|File|Text)|Layer$|TableView$/.test(type)

/** What a step gives back besides the outputs it is told a name for. */
export function derivedOf(tool: ModelTool | undefined): Derived[] {
  if (!tool) return []
  if (tool.gives) return tool.gives
  const p = tool.params.find((one) => /^(Feature|Table|Raster|Data)/.test(one.type) && !one.output)
  if (!p || !tool.effect) return []
  const name = p.name.replace(/^in_/, 'out_')
  const type = variableType(p)
  if (tool.effect === 'count') return [{ name: 'row_count', label: 'Row Count', type: 'GPLong' }]
  if (tool.effect === 'delete') return [{ name: 'out_results', label: 'Delete Succeeded', type: 'GPBoolean' }]
  const same = { name, label: 'Updated ' + p.label.replace(/^Input /, ''), type }
  return tool.effect === 'selection' ? [same, { name: 'count', label: 'Count', type: 'GPLong' }] : [same]
}
