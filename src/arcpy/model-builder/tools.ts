import { currentCall } from './old-names.js'
import { relations } from '../system-tools/shared.js'
import { systemTool, systemTools, type SystemTool, type ToolParameter, type ToolType } from '../system-tools/index.js'

/*
 * The tools a model can have: those of every form, those that only ModelBuilder has, and tools of the person's own, such as
 * another model. ModelBuilder's own have the names, parameters and values that ArcGIS keeps in a model ("mb.IterateCount").
 */
/** A result that a tool gives back without being told a name for it: the layer it changed, or a value. */
export type Derived = { name: string; label: string; type: string }
export type ModelTool = SystemTool & {
  /** It repeats the other steps. A model has one at most. */
  iterator?: true
  /** It runs also when what goes into it has no value, or was not made. */
  always?: true
  /** What it gives. Those of other tools follow from what they do. */
  gives?: Derived[]
}

const page = (name: string) =>
  'https://pro.arcgis.com/en/pro-app/latest/tool-reference/modelbuilder-toolbox/' + name + '.htm'
const toolbox = 'Model Tools'
type Parts = [
  call: string,
  title: string,
  about: string,
  params: ToolParameter[],
  gives: Derived[],
  more?: { always?: true; iterator?: true },
]
const made = (toolset: string) => ([call, title, about, params, gives, more]: Parts): ModelTool => ({
  call: 'mb.' + call, title, toolbox, toolset, about, params, gives, settings: [], page: page(title.toLowerCase().replace(/ /g, '-')), ...more,
}) // prettier-ignore
const give = (name: string, label: string, type = 'GPString'): Derived => ({ name, label, type })
const value = (type?: string) => give('value', 'Value', type)
const goesOn = [give('continue', 'Continue', 'GPBoolean')]
const either = [give('true', 'True', 'GPBoolean'), give('false', 'False', 'GPBoolean')]

type More = Partial<ToolParameter>
const param = (name: string, label: string, type: ToolParameter['type'], help: string, more: More = {}): ToolParameter => ({ name, label, type, help, ...more }) // prettier-ignore
const optional = { optional: true } as const
/** "POINT: Point" as a choice. */
const choices = (...all: string[]) => all.map((one) => { const [value, label] = one.split(': '); return { value, label: label ?? value } }) // prettier-ignore
const flag = (name: string, label: string, help: string, on = false) => param(name, label, 'Boolean', help, { ...optional, default: String(on) }) // prettier-ignore
const workspace = param('in_workspace', 'Workspace or Feature Dataset', 'Workspace', 'The geodatabase whose data it goes through: that of the project.', { default: 'project.gdb' }) // prettier-ignore
const folder = (name: string, label: string) =>
  param(name, label, 'Any Value', 'The folder whose content it goes through.')
const wildcard = param('wildcard', 'Wildcard', 'String', 'Only names that fit this, where * stands for any letters: “block*”.', optional) // prettier-ignore
const recursive = flag('recursive', 'Recursive', 'Goes through the folders and feature datasets inside it, too.')
const field = (name: string, label: string, from: string) => param(name, label, 'Field', 'The field whose values it goes by.', { from: [from] }) // prettier-ignore
const table = param('in_table', 'Input Table', 'Table View', 'The layer or table it reads.')
const features = (label = 'In Features') =>
  param('in_features', label, 'Feature Layer', 'The layer whose features it goes by.')
const by = (from: string) => param('fields', 'Group By Fields', 'Value Table', 'Rows with the same values here go together. Without any, each goes by itself. Null Value is what stands for a missing one.', {
  ...optional, from: [from], columns: [{ label: 'Field', type: 'Field' }, { label: 'Null Value', type: 'Text' }],
}) // prettier-ignore
const nulls = (what: string) =>
  flag('skip_nulls', 'Skip Null Values', `Leaves out ${what} without a value in the field.`)
const types = (first = 'GPVariant') => param('data_type', 'Data Type', 'String', 'What kind of value it gives.', {
  ...optional, default: first, choices: choices('GPVariant: Any value', 'GPDouble: Double', 'GPLong: Long', 'GPString: String', 'GPBoolean: Boolean', 'GPLinearUnit: Linear Unit'),
}) // prettier-ignore
const shapes = choices('POINT: Point', 'LINE: Line', 'POLYGON: Polygon')
const codeBlock = param('code_block', 'Code Block', 'Python Code', 'Functions that the expression uses.', optional)

const iterators = ([
  ['IterateCount', 'For', 'Counts from one number to another, and runs the model for each.', [
    param('from', 'From Value', 'Double', 'The first number.', { default: '0' }),
    param('to', 'To Value', 'Double', 'The last number.'),
    param('increment', 'By Value', 'Double', 'How much is added each time.', { default: '1' }),
  ], [value('GPVariant')]],
  ['IterateCondition', 'While', 'Runs the model again as long as all its inputs are true, or all are false.', [
    param('in_values', 'Input Values', 'Any Value', 'What it looks at after each time: variables of the model.', { multiple: true }),
    param('condition', 'Continue if inputs are', 'String', 'What the inputs have to be to go on.', { default: 'TRUE', choices: choices('TRUE: True', 'FALSE: False') }),
  ], goesOn],
  ['IterateFeatureSelection', 'Iterate Feature Selection', 'Goes through the features of a layer, or groups of them.', [
    features(), by('in_features'), nulls('features'),
  ], [give('selection', 'Selected Features', 'GPFeatureLayer'), value()]],
  ['IterateRowSelection', 'Iterate Row Selection', 'Goes through the rows of a table, or groups of them.', [
    table, by('in_table'), nulls('rows'),
  ], [give('selection', 'Selected Rows', 'GPTableView'), value()]],
  ['IterateFields', 'Iterate Fields', 'Goes through the fields of a table.', [
    table,
    param('field_type', 'Field Type', 'String', 'Only fields of these types.', { ...optional, multiple: true, choices: choices('TEXT: Text', 'FLOAT: Float', 'DOUBLE: Double', 'SHORT: Short', 'LONG: Long', 'DATE: Date') }),
    wildcard,
    param('input_fields', 'Input Fields', 'Field', 'Only these fields.', { ...optional, multiple: true, from: ['in_table'] }),
  ], [give('output_field', 'Value', 'Field'), give('output_count', 'Count', 'GPLong')]],
  ['IterateFieldValues', 'Iterate Field Values', 'Goes through the values of a field.', [
    table, field('field', 'Field', 'in_table'), types('GPString'),
    flag('unique_values', 'Unique Values', 'Takes each value once.', true), nulls('rows'),
    param('null_value', 'Null Value', 'String', 'What it gives for a row without a value.', optional),
  ], [value()]],
  ['IterateMultivalue', 'Iterate Multivalue', 'Goes through a list of values.', [
    param('in_values', 'Input Values', 'Any Value', 'The values, one after the other, or variables that hold them.', { multiple: true }),
  ], [value('GPVariant')]],
  ['IterateDatasets', 'Iterate Datasets', 'Goes through the feature datasets of a geodatabase.', [
    workspace, wildcard,
    param('dataset_type', 'Dataset Type', 'String', 'Only datasets of this kind.', { ...optional, choices: choices('FEATURE: Feature dataset') }),
    recursive,
  ], [give('dataset', 'Dataset', 'DEFeatureDataset'), give('name', 'Name')]],
  ['IterateFeatureClasses', 'Iterate Feature Classes', 'Goes through the feature classes of a geodatabase.', [
    workspace, wildcard,
    param('feature_type', 'Feature Type', 'String', 'Only those with these shapes.', { ...optional, choices: shapes }),
    recursive,
  ], [give('features', 'Feature Class', 'DEFeatureClass'), give('name', 'Name')]],
  ['IterateFiles', 'Iterate Files', 'Goes through the files in a folder.', [
    folder('in_folder', 'Folder'), wildcard,
    param('extension', 'File Extension', 'String', 'Only files that end in this: “csv”.', optional), recursive,
  ], [give('file', 'File', 'DEFile'), give('name', 'Name')]],
  ['IterateLayers', 'Iterate Layers', 'Goes through the layers of the project.', [
    param('input_map', 'Input Map', 'String', 'The map whose layers it goes through: all of the project.', { default: 'Map' }), wildcard,
    param('layer_type', 'Layer Type', 'String', 'Only layers of these kinds.', { ...optional, multiple: true, choices: choices('FEATURE_LAYER: Feature Layer', 'RASTER_LAYER: Raster Layer', 'TABLE_VIEW: Table View') }),
    param('feature_type', 'Feature Type', 'String', 'Only feature layers with these shapes.', { ...optional, multiple: true, choices: shapes }),
  ], [give('output_layer', 'Output Layer', 'GPType'), give('output_name', 'Name'), give('output_layer_type', 'Output Layer Type'), give('output_workspace_type', 'Workspace or Format Type')]],
  ['IterateRasters', 'Iterate Rasters', 'Goes through the rasters of a geodatabase.', [workspace, wildcard, recursive],
    [give('raster', 'Raster', 'DERasterDataset'), give('name', 'Name')]],
  ['IterateTables', 'Iterate Tables', 'Goes through the tables of a geodatabase.', [workspace, wildcard, recursive],
    [give('table', 'Table', 'DETable'), give('name', 'Name')]],
  ['IterateWorkspaces', 'Iterate Workspaces', 'Goes through the folders and geodatabases in a folder.', [
    folder('in_folder', 'Folder'), wildcard,
    param('workspace_type', 'Workspace Type', 'String', 'Only workspaces of this kind.', { ...optional, choices: choices('FILEGDB: File geodatabase', 'FOLDER: Folder') }), recursive,
  ], [give('workspace', 'Workspace', 'DEWorkspace'), give('name', 'Name')]],
] satisfies Parts[]).map((parts) => made('Iterators')([...(parts as Parts).slice(0, 5), { iterator: true }] as unknown as Parts)) // prettier-ignore
const utilities = ([
  ['CalculateValue', 'Calculate Value', 'Works out a line of Python and gives what it is.', [
    param('expression', 'Expression', 'String', 'The line of Python. A variable of the model stands between percent signs: "%Name%".'),
    codeBlock, types(),
  ], [value('GPVariant')]],
  ['CollectValues', 'Collect Values', 'Gathers values, also over all the times an iterator repeats the model, in one list.', [
    param('in_value', 'Input Value', 'Any Value', 'The variables to gather.', { ...optional, multiple: true }),
    param('out_table', 'Output Table', 'Table', 'A table that gets the list, one value to a row.', { ...optional, output: true }),
  ], [give('out_value', 'Output Values', 'GPType')], { always: true }],
  ['GetFieldValue', 'Get Field Value', 'Gives the value that the first row has in a field.', [
    table, field('field', 'Field', 'in_table'),
    param('data_type', 'Data Type', 'String', 'What kind of value it gives.', { ...optional, default: 'String', choices: choices('Any value', 'Double', 'Long', 'String', 'Boolean', 'Linear Unit') }),
    param('null_value', 'Null Value', 'String', 'What it gives when there is no value.', { ...optional, default: '0' }),
  ], [value('GPVariant')]],
  ['ParsePathExt', 'Parse Path', 'Takes the path of data apart.', [
    param('in_data_element', 'Input Values', 'Any Value', 'The data, or a path or name.'),
    flag('format', 'Format value', 'Puts an underscore for everything but letters and digits.'),
  ], [give('path', 'Path'), give('name', 'Name'), give('extension_type', 'Extension'), give('workspace_name', 'Workspace Name')]],
  ['SelectData', 'Select Data', 'Takes one dataset out of a geodatabase, folder or feature dataset that an earlier step made.', [
    param('in_dataelement', 'Input Data Element', 'Any Value', 'The geodatabase, folder or feature dataset.'),
    param('out_dataelement', 'Child Data Element', 'String', 'The name of the data in it.', optional),
  ], [give('out_dataelement_derived', 'Output Data Element', 'GPType')]],
] satisfies Parts[]).map((parts) => made('Utilities')(parts as Parts)) // prettier-ignore

const how = ['IS_EQUAL_TO: Is Equal to', 'IS_BETWEEN: Is Between', 'IS_LESS_THAN: Is Less Than', 'IS_GREATER_THAN: Is Greater Than', 'IS_NOT_EQUAL_TO: Is Not Equal to'] // prettier-ignore
/** How many rows there have to be. */
const counted = (name: string, label: string, more: string[] = []): ToolParameter[] => {
  const number = (part: string, title: string, is: string[]) => param(part, title, 'Long', 'The number of rows it compares with.', { ...optional, default: '0', when: { name, is } }) // prettier-ignore
  const all = choices(...more, ...how)
  return [
    param(name, label, 'String', 'When it is true.', { default: all[0].value, choices: all }),
    number('count', 'Count', ['IS_EQUAL_TO', 'IS_LESS_THAN', 'IS_GREATER_THAN', 'IS_NOT_EQUAL_TO']),
    number('count_min', 'Minimum Count', ['IS_BETWEEN']), number('count_max', 'Maximum Count', ['IS_BETWEEN']),
  ] // prettier-ignore
}
const found = counted('selection_condition', 'Selection Condition', ['EXISTS: Exists', 'NO_SELECTION: No Selection', 'ALL_SELECTED: All Selected']) // prettier-ignore
const dataTypes = choices(
  'DEFeatureClass: Feature Class', 'DETable: Table', 'DERasterDataset: Raster Dataset', 'DELasDataset: LAS Dataset', 'DEFeatureDataset: Feature Dataset', 'DEWorkspace: Workspace', 'DEFolder: Folder',
  'GPFeatureLayer: Feature Layer', 'GPTableView: Table View', 'GPRasterLayer: Raster Layer',
) // prettier-ignore
const layer = param('in_layer_or_view', 'Layer Name or Table View', 'Table View; Raster Layer', 'The layer or table it looks at.') // prettier-ignore
const one = ['IS_EQUAL_TO_ANY', 'IS_NOT_EQUAL_TO_ANY', 'IS_NOT_EQUAL_TO_ALL']
const logical = ([
  ['DataExistsIfThenElse', 'If Data Exists', 'Whether data is there.', [
    param('in_data', 'Input Data Element', 'Any Value', 'The data it looks for, or its name.', optional),
    param('data_type', 'Data Type', 'String', 'What kind of data it has to be.', { ...optional, default: 'ANY', choices: [...choices('ANY: Any'), ...dataTypes] }),
  ], either, { always: true }],
  ['FieldExistsIfThenElse', 'If Field Exists', 'Whether a table has some fields.', [
    table,
    param('field_test_type', 'Condition', 'String', 'When it is true.', { default: 'MUST_HAVE_AT_LEAST_ONE_FIELD', choices: choices('MUST_HAVE_ALL_FIELDS: Must have all fields', 'MUST_HAVE_AT_LEAST_ONE_FIELD: Must have at least one field', 'MUST_NOT_HAVE_ALL_FIELDS: Must not have all fields', 'MUST_NOT_HAVE_AT_LEAST_ONE_FIELD: Must not have at least one field') }),
    param('field', 'Field Name', 'Field', 'The names of the fields. They need not be there.', { from: ['in_table'], multiple: true, open: true }),
  ], either],
  ['SelectionExistsIfThenElse', 'If Selection Exists', 'Whether some rows of a layer are selected.', [layer, ...found], either],
  ['CoordinateSystemIfThenElse', 'If Coordinate System Is', 'Whether data has a certain coordinate system.', [
    param('in_data', 'Input Data Element', 'Any Value', 'The data it looks at.'),
    param('coordinate_system', 'Coordinate System', 'String', 'The systems, by EPSG number or as well-known text. Geographic and Projected stand for all of a kind.', { multiple: true }),
  ], either],
  ['DataTypeIfThenElse', 'If Data Type Is', 'Whether data is of a certain kind.', [
    param('in_data', 'Input Data Element', 'Any Value', 'The data it looks at.'),
    param('data_type', 'Data Type', 'String', 'The kinds of data.', { multiple: true, choices: dataTypes }),
  ], either],
  ['ExpressionIfThenElse', 'If Expression Is', 'Whether a line of Python is true.', [
    param('expression', 'Expression', 'String', 'The line of Python. A variable of the model stands between percent signs: "%Name%".'), codeBlock,
  ], either],
  ['FeatureTypeIfThenElse', 'If Feature Type Is', 'Whether the features of a layer have a certain shape.', [
    features('Input Features'), param('feature_type', 'Feature Type', 'String', 'The shapes.', { multiple: true, choices: shapes }),
  ], either],
  ['FieldValueIsIfThenElse', 'If Field Value Is', 'Whether rows fit an expression.', [
    param('in_data', 'Input Data Element', 'Table View; Raster Layer', 'The layer or table it looks at.'),
    param('where_clause', 'Expression', 'SQL Expression', 'Which rows it counts.', { from: ['in_data'] }),
    flag('invert_where_clause', 'Invert Where Clause', 'Counts the other rows instead.'), ...found,
  ], either],
  ['RowCountIfThenElse', 'If Row Count Is', 'Whether a table has a certain number of rows.', [layer, ...counted('count_condition', 'Row Count Condition')], either],
  ['SpatialRelationshipIfThenElse', 'If Spatial Relationship Is', 'Whether features lie a certain way to those of another layer.', [
    features('Input Features'),
    param('overlap_type', 'Relationship', 'String', 'How they have to lie.', { ...optional, default: 'INTERSECT', choices: relations() }),
    param('select_features', 'Selecting Features', 'Feature Layer', 'The other layer.', optional),
    param('search_distance', 'Search Distance', 'Linear Unit', 'How far apart they can be.', optional),
    flag('invert_spatial_relationship', 'Invert Spatial Relationship', 'Counts the other features instead.'), ...found,
  ], either],
  ['ValueIsIfThenElse', 'If Value Is', 'Whether a value is one of some others, or between them.', [
    param('input_value', 'Input Value', 'Any Value', 'The value it looks at.', optional),
    param('value_test', 'Value Test', 'String', 'When it is true.', { default: 'IS_EQUAL_TO_ANY', choices: choices('IS_EQUAL_TO_ANY: Is equal to at least one value', 'IS_NOT_EQUAL_TO_ANY: Does not match at least one value', 'IS_NOT_EQUAL_TO_ALL: Does not match every value', 'IS_BETWEEN_ANY: Is between any one range of values', 'IS_NOT_BETWEEN_ANY: Is not between any range of values', 'IS_LESS_THAN: Is less than', 'IS_GREATER_THAN: Is greater than', 'IS_LESS_THAN_OR_EQUAL: Is less than or equal to', 'IS_GREATER_THAN_OR_EQUAL: Is greater than or equal to', 'IS_EMPTY: Is empty') }),
    param('comparison_type', 'Comparison Type', 'String', 'What the values are compared as.', { ...optional, default: 'STRING_CASE_INSENSITIVE', choices: choices('STRING_CASE_INSENSITIVE: Case insensitive string', 'STRING_CASE_SENSITIVE: Case sensitive string', 'LONG: Long', 'DOUBLE: Double', 'AUTO: Automatic data type detection') }),
    param('values', 'Values', 'Any Value', 'What it is compared with.', { multiple: true, when: { name: 'value_test', is: one } }),
    param('range_values', 'Range Values', 'Value Table', 'From where to where.', { columns: [{ label: 'Minimum', type: 'Text' }, { label: 'Maximum', type: 'Text' }], when: { name: 'value_test', is: ['IS_BETWEEN_ANY', 'IS_NOT_BETWEEN_ANY'] } }),
    param('comparison_value', 'Comparison Value', 'Any Value', 'What it is compared with.', { when: { name: 'value_test', is: ['IS_LESS_THAN', 'IS_GREATER_THAN', 'IS_LESS_THAN_OR_EQUAL', 'IS_GREATER_THAN_OR_EQUAL'] } }),
  ], either, { always: true }],
  ['MergeBranch', 'Merge Branch', 'Brings branches together: it gives the first of its inputs that was made.', [
    param('in_values', 'Input Values', 'Any Value', 'The results of the branches, in the order they are looked at.', { ...optional, multiple: true }),
  ], [give('out_value', 'Output Value', 'GPType')], { always: true }],
  ['Stop', 'Stop', 'Ends the iteration when all its inputs are true, or all are false. What waits for Continue does not run then.', [
    param('in_values', 'Input Values', 'Any Value', 'What it looks at: variables of the model.', { multiple: true }),
    param('condition', 'Stop when inputs are', 'String', 'What the inputs have to be to stop.', { default: 'TRUE', choices: choices('TRUE: True', 'FALSE: False') }),
  ], goesOn],
] satisfies Parts[]).map((parts) => made('Logical')(parts as Parts)) // prettier-ignore

/** Tools that make a layer for the steps after them. Outside a model it would be gone at once. */
const view = (call: string, title: string, about: string, input: ToolParameter, output: ToolParameter): ModelTool => ({
  call: 'management.' + call, title, toolbox: 'Data Management Tools', toolset: 'Layers and Table Views', about, settings: [],
  page: `https://pro.arcgis.com/en/pro-app/latest/tool-reference/data-management/${title.toLowerCase().replace(/ /g, '-')}.htm`,
  params: [input, output, { name: 'where_clause', label: 'Expression', type: 'SQL Expression', from: [input.name], optional: true, help: 'Which rows the layer has.' }],
}) // prettier-ignore
const layerTools = [
  view('MakeFeatureLayer', 'Make Feature Layer', 'Makes a layer of features, or of some of them, for the other steps.', features('Input Features'), {
    name: 'out_layer', label: 'Output Layer', type: 'Feature Layer', output: true, help: 'What the layer is called.',
  }),
  view('MakeTableView', 'Make Table View', 'Makes a view of a table, or of some of its rows, for the other steps.', table, {
    name: 'out_view', label: 'Table Name', type: 'Table View', output: true, help: 'What the view is called.',
  }),
] // prettier-ignore

/** The iterators, utilities and logical tools of ModelBuilder, in the order of its menus. */
export const modelTools: readonly ModelTool[] = [...iterators, ...utilities, ...logical, ...layerTools]
/** Those that are not here, for a menu that lists all. */
export const missingModelTools: readonly { title: string; toolset: 'Iterators' | 'Utilities'; why: string }[] = [
  { title: 'Iterate Time', toolset: 'Iterators', why: 'Iterate Time is not here yet.' },
  { title: 'Custom Message', toolset: 'Utilities', why: 'Custom Message is not here yet. Calculate Value can say something with arcpy.AddMessage().' },
] // prettier-ignore

const own = new Map(modelTools.map((tool) => [tool.call.toLowerCase(), tool]))
/** A tool by the name Python or a model has for it. */
export const modelTool = (call: string): ModelTool | undefined =>
  systemTool(call) ?? own.get(currentCall(call).toLowerCase())
/** Whether a model can have a tool. Those that the application runs itself cannot be steps. */
export const inModels = (tool: SystemTool) => !tool.host
export const toolsForModels: readonly ModelTool[] = [...systemTools.filter(inModels), ...modelTools]

const kinds: Partial<Record<ToolType, string>> = {
  'Feature Layer': 'GPFeatureLayer', 'Table View': 'GPTableView', 'Table View; Raster Layer': 'GPTableView', 'Raster Layer': 'GPRasterLayer',
  'Raster Layer; Constant': 'GPRasterLayer', 'Raster Layer; Feature Layer': 'GPRasterLayer', 'Data Element': 'GPTableView', 'Feature Class': 'DEFeatureClass',
  Table: 'DETable', 'Raster Dataset': 'DERasterDataset', Workspace: 'DEWorkspace', Field: 'Field', 'SQL Expression': 'GPSQLExpression',
  Remap: 'GPSARemap', Neighborhood: 'GPSANeighborhood', 'Linear Unit': 'GPLinearUnit', 'Areal Unit': 'GPArealUnit', 'Coordinate System': 'GPCoordinateSystem',
  'Any Value': 'GPType', 'LAS Dataset Layer': 'GPLasDatasetLayer', 'LAS Dataset': 'DELasDataset', Extent: 'GPExtent', File: 'DEFile', Boolean: 'GPBoolean', Double: 'GPDouble', Long: 'GPLong',
} // prettier-ignore
/** ArcGIS's name of the data type a parameter has: that of the variable that stands for it. */
export const variableType = (p: ToolParameter) => kinds[p.type] ?? 'GPString'
/** Whether a variable can hold data: some hold data or a value, such as what a branch gives. */
export const mayHoldData = (type: string) => holdsData(type) || /^(GPType|GPVariant)$/.test(type)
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
