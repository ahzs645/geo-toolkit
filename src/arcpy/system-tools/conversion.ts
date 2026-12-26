import { check, features, fieldMap, forShapes, outFeatures, outTable, param, sortColumns, tool } from './shared.js'
import type { SystemTool, ToolParameter } from './types.js'

const rest = (from: string): ToolParameter[] => [
  param('where_clause', 'Expression', 'SQL Expression', 'Which rows to export. Without it, all of them.', {
    optional: true,
    group: 'Filter',
    from: [from],
  }),
  check(
    'use_field_alias_as_name',
    'Use Field Alias as Name',
    ['USE_ALIAS', 'NOT_USE_ALIAS'],
    false,
    'Names fields by their alias.',
    {
      group: 'Fields',
      missing: 'Rename a field in the field map instead.',
    },
  ),
  fieldMap([from]),
  param('sort_field', 'Sort Field', 'Value Table', 'The order of the rows.', {
    optional: true,
    group: 'Sort',
    from: [from],
    columns: sortColumns,
  }),
]
export const conversionTools: SystemTool[] = [
  tool(
    'conversion.ExportFeatures',
    'Export Features',
    'To Geodatabase',
    'Copies a layer to a new feature class. An expression, a field map and an order can change what it gets.',
    [
      features('in_features', 'Input Features', 'The layer to export. Only its selected features, if it has any.'),
      outFeatures('out_features'),
      ...rest('in_features'),
    ],
    [...forShapes, 'qualifiedFieldNames'],
  ),
  tool(
    'conversion.ExportTable',
    'Export Table',
    'To Geodatabase',
    'Copies a table, or the attributes of a layer, to a new table.',
    [
      param(
        'in_table',
        'Input Table',
        'Table View; Raster Layer',
        'The table to export. Only its selected rows, if it has any.',
      ),
      outTable(),
      ...rest('in_table'),
    ],
    ['configKeyword', 'qualifiedFieldNames'],
  ),
]
