import {
  check,
  choices,
  domains,
  features,
  fieldMap,
  forOverlays,
  forShapes,
  outFeatures,
  param,
  relations,
  separator,
  sortColumns,
  statisticColumns,
  table,
  tool,
} from './shared.js'
import type { SystemTool, ToolParameter } from './types.js'

const target = (help: string, more: Partial<ToolParameter> = {}) =>
  param('in_dataset', 'Input Dataset or Feature Class', 'Feature Layer', help, more)
const selection = (...more: string[]) =>
  param('selection_type', 'Selection Type', 'String', 'What to do with what is selected already.', {
    optional: true,
    default: 'NEW_SELECTION',
    choices: choices(
      'NEW_SELECTION: New selection',
      'ADD_TO_SELECTION: Add to the current selection',
      'REMOVE_FROM_SELECTION: Remove from the current selection',
      'SUBSET_SELECTION: Select subset from the current selection',
      'SWITCH_SELECTION: Switch the current selection',
      ...more,
    ),
  })
/** The other Data Management tools: whole datasets, selections and projections. */
export const generalTools: SystemTool[] = [
  tool(
    'management.Append',
    'Append',
    'General',
    'Adds the rows of layers or tables to one that is there already.',
    [
      param('inputs', 'Input Datasets', 'Table View', 'The layers or tables to add.', { multiple: true }),
      table('target', 'Target Dataset', 'The layer or table that gets the rows.'),
      param('schema_type', 'Field Matching Type', 'String', 'What happens where the fields differ.', {
        optional: true,
        default: 'TEST',
        choices: choices(
          'TEST: Input fields must match target fields',
          'NO_TEST: Use the field map to reconcile field differences',
          'TEST_AND_SKIP: Skip and warn if schema does not match',
        ),
      }),
      fieldMap(['target', 'inputs'], { when: { name: 'schema_type', is: ['NO_TEST'] } }),
      param('expression', 'Expression', 'SQL Expression', 'Which rows to add. Without it, all of them.', {
        optional: true,
        group: 'Input Filter',
        from: ['inputs'],
      }),
      param(
        'match_fields',
        'Matching Fields for Update',
        'Value Table',
        'Fields whose equal values update a row instead.',
        {
          optional: true,
          group: 'Update Options',
          from: ['target', 'inputs'],
          missing: 'Rows are only added here, not updated.',
        },
      ),
      domains,
    ],
    ['extent'],
    { effect: 'rows' },
  ),
  tool(
    'management.Delete',
    'Delete',
    'General',
    'Removes layers and tables from the project for good.',
    [param('in_data', 'Input Data Element', 'Data Element', 'The layers and tables to delete.', { multiple: true })],
    [],
    { effect: 'delete' },
  ),
  tool(
    'management.DeleteIdentical',
    'Delete Identical',
    'General',
    'Removes rows whose chosen fields equal those of a row before.',
    [
      table('in_dataset', 'Input Dataset', 'The layer or table to remove rows from.'),
      param('fields', 'Fields', 'Field', 'The fields to compare. Shape compares where features lie.', {
        multiple: true,
        from: ['in_dataset'],
      }),
    ],
    ['extent'],
    { effect: 'rows' },
  ),
  tool(
    'management.Merge',
    'Merge',
    'General',
    'Puts several layers of one kind, or tables, together in a new one.',
    [
      param('inputs', 'Input Datasets', 'Table View', 'The layers or tables to put together.', { multiple: true }),
      param('output', 'Output Dataset', 'Feature Class', 'The new layer or table.', { output: true }),
      param('field_match_mode', 'Field Matching Mode', 'String', 'Which fields the output gets.', {
        optional: true,
        default: 'AUTOMATIC',
        choices: choices(
          'AUTOMATIC: Automatically generate fields consolidated from all inputs',
          'MANUAL_EDIT: Use the field map to reconcile field differences',
          'USE_FIRST_SCHEMA: Use the schema of the first dataset only',
        ),
      }),
      fieldMap(['inputs'], { when: { name: 'field_match_mode', is: ['MANUAL_EDIT'] } }, 'field_mappings'),
      check(
        'add_source',
        'Add source information to output',
        ['ADD_SOURCE_INFO', 'NO_SOURCE_INFO'],
        false,
        'Notes in the field MERGE_SRC where each row came from.',
      ),
    ],
    forShapes,
  ),
  tool(
    'management.Sort',
    'Sort',
    'General',
    'Copies a layer or table with its rows in order.',
    [
      table('in_dataset', 'Input Dataset', 'The layer or table to put in order.'),
      param('out_dataset', 'Output Dataset', 'Feature Class', 'The new layer or table.', { output: true }),
      param('sort_field', 'Field(s)', 'Value Table', 'The fields to sort by. The first counts most.', {
        from: ['in_dataset'],
        columns: sortColumns,
      }),
    ],
    [...forShapes, 'qualifiedFieldNames'],
  ),
  tool(
    'management.Dissolve',
    'Dissolve',
    'Generalization',
    'Joins features that have the same values into one.',
    [
      features(),
      outFeatures(),
      param(
        'dissolve_field',
        'Dissolve Fields',
        'Field',
        'Features with equal values here become one. Without fields, all do.',
        {
          optional: true,
          multiple: true,
          from: ['in_features'],
        },
      ),
      param('statistics_fields', 'Statistics Fields', 'Value Table', 'What to work out for each new feature.', {
        optional: true,
        from: ['in_features'],
        columns: statisticColumns,
      }),
      check(
        'multi_part',
        'Create multipart features',
        ['MULTI_PART', 'SINGLE_PART'],
        true,
        'Off, each separate piece is a feature of its own.',
      ),
      check(
        'unsplit_lines',
        'Unsplit lines',
        ['UNSPLIT_LINES', 'DISSOLVE_LINES'],
        false,
        'Joins only lines that meet end to end, where no third one does.',
      ),
      separator,
    ],
    forOverlays,
  ),
  tool(
    'management.SelectLayerByAttribute',
    'Select Layer By Attribute',
    'Layers and Table Views',
    'Selects the rows that an expression is true for.',
    [
      table('in_layer_or_view', 'Input Rows', 'The layer or table to select in.'),
      selection('CLEAR_SELECTION: Clear the current selection'),
      param('where_clause', 'Expression', 'SQL Expression', 'Which rows to select. Without it, all of them.', {
        optional: true,
        from: ['in_layer_or_view'],
      }),
      check(
        'invert_where_clause',
        'Invert Where Clause',
        ['INVERT', 'NON_INVERT'],
        false,
        'Selects the other rows instead.',
      ),
    ],
    [],
    { effect: 'selection' },
  ),
  tool(
    'management.SelectLayerByLocation',
    'Select Layer By Location',
    'Layers and Table Views',
    'Selects features by where they lie against others.',
    [
      features('in_layer', 'Input Features', 'The layers to select in.', { multiple: true }),
      param('overlap_type', 'Relationship', 'String', 'How a feature has to lie to be selected.', {
        optional: true,
        default: 'INTERSECT',
        choices: relations(),
      }),
      features('select_features', 'Selecting Features', 'The features to compare with. Only the selected, if any are.'),
      param('search_distance', 'Search Distance', 'Linear Unit', 'How far from them still counts.', {
        optional: true,
        when: { name: 'overlap_type', is: ['INTERSECT', 'WITHIN_A_DISTANCE'] },
      }),
      selection(),
      check(
        'invert_spatial_relationship',
        'Invert Spatial Relationship',
        ['INVERT', 'NOT_INVERT'],
        false,
        'Selects the other features instead.',
      ),
    ],
    ['extent'],
    { effect: 'selection' },
  ),
  tool(
    'management.DefineProjection',
    'Define Projection',
    'Projections and Transformations',
    'Says which coordinate system the coordinates of a layer are in. It does not move anything.',
    [
      target('The layer whose coordinates have the wrong system, or none.'),
      param('coor_system', 'Coordinate System', 'Coordinate System', 'The system the coordinates are in.'),
    ],
    [],
    { effect: 'rows' },
  ),
  tool(
    'management.Project',
    'Project',
    'Projections and Transformations',
    'Copies a layer into another coordinate system.',
    [
      target('The layer to project.'),
      param('out_dataset', 'Output Dataset or Feature Class', 'Feature Class', 'The new layer.', { output: true }),
      param('out_coor_system', 'Output Coordinate System', 'Coordinate System', 'The system the new layer is in.'),
      param('transform_method', 'Geographic Transformation', 'String', 'How to go from one datum to another.', {
        optional: true,
        missing: 'The best one for the area is taken.',
      }),
      check(
        'preserve_shape',
        'Preserve Shape',
        ['PRESERVE_SHAPE', 'NO_PRESERVE_SHAPE'],
        false,
        'Adds corners so that long edges bend.',
        {
          missing: 'Only the corners are projected here.',
        },
      ),
    ],
    ['XYResolution', 'XYTolerance'],
  ),
]
