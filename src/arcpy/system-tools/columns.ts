import { choices, check, param, table, tool } from './shared.js'
import type { SystemTool } from './types.js'

const input = table()
const changed = table('in_table', 'Input Table', 'The table, or layer, that gets the new fields.')
const by = (...is: string[]) => ({ name: 'method', is })
const counted = ['EQUAL_INTERVAL', 'GEOMETRIC_INTERVAL', 'NATURAL_BREAKS', 'QUANTILE']
const formats =
  'yyyy year, MM month, MMMM its name, dd day, HH hour of 24, hh hour of 12, mm minute, ss second, tt AM or PM: MM/dd/yyyy HH:mm. Or unix_s, seconds since 1970.'
const elsewhere = 'Date and Text hold it here.'

/** Data Management's tools that turn fields around, put their values into classes, or read their dates. */
export const columnTools: SystemTool[] = [
  tool(
    'management.TransposeFields',
    'Transpose Fields',
    'Fields',
    'Turns columns into rows: a row for each field of each record, with the name of the field and its value.',
    [
      input,
      param('in_field', 'Fields To Transpose', 'Value Table', 'The fields, and what to call each in the output.', {
        from: ['in_table'],
        columns: [
          { label: 'Field', type: 'Field' },
          { label: 'Value', type: 'Text' },
        ],
      }),
      param(
        'out_table',
        'Output Table',
        'Table',
        'The new table, or layer where Shape is among the attribute fields.',
        {
          output: true,
        },
      ),
      param('in_transposed_field_name', 'Transposed Field', 'String', 'What to call the field with the names.'),
      param('in_value_field_name', 'Value Field', 'String', 'What to call the field with the values.'),
      param('attribute_fields', 'Attribute Fields', 'Field', 'Fields that each row keeps.', {
        optional: true,
        multiple: true,
        from: ['in_table'],
        shape: true,
      }),
    ],
    [],
  ),
  tool(
    'management.ReclassifyField',
    'Reclassify Field',
    'Data Engineering',
    'Puts the values of a field into classes, in new fields with the class and its range.',
    [
      changed,
      param('field', 'Field to Reclassify', 'Field', 'The field with the values: numbers, or text for unique values.', {
        from: ['in_table'],
        reads: true,
      }),
      param('method', 'Reclassification Method', 'String', 'How the classes are made.', {
        optional: true,
        default: 'EQUAL_INTERVAL',
        choices: choices(
          'DEFINED_INTERVAL: Defined interval',
          'EQUAL_INTERVAL: Equal interval',
          'GEOMETRIC_INTERVAL: Geometric interval',
          'MANUAL: Manual interval',
          'NATURAL_BREAKS: Natural breaks (Jenks)',
          'QUANTILE: Quantile',
          'STANDARD_DEVIATION: Standard deviation',
          'UNIQUE_VALUES: Unique values',
        ),
      }),
      param('classes', 'Number of Classes', 'Long', 'How many, up to 256.', {
        optional: true,
        default: '5',
        when: by(...counted),
      }),
      param('interval', 'Interval Size', 'Double', 'How wide each class is. It has to give 3 to 1,000 classes.', {
        optional: true,
        when: by('DEFINED_INTERVAL'),
      }),
      param('standard_deviations', 'Number of Standard Deviations', 'String', 'How wide each class is.', {
        optional: true,
        default: 'ONE',
        choices: choices(
          'ONE: One standard deviation',
          'HALF: One half of a standard deviation',
          'THIRD: One third of a standard deviation',
          'QUARTER: One quarter of a standard deviation',
        ),
        when: by('STANDARD_DEVIATION'),
      }),
      param(
        'reclass_table',
        'Reclassification Table',
        'Value Table',
        'The highest value of each class, and what it becomes.',
        {
          optional: true,
          columns: [
            { label: 'Upper Bound', type: 'Text' },
            { label: 'Reclassed Value', type: 'Text' },
          ],
          when: by('MANUAL'),
        },
      ),
      check(
        'reverse_values',
        'Reverse Values (Descending)',
        ['DESC', 'ASC'],
        false,
        'Gives the highest values class 1.',
      ),
      param(
        'output_field_name',
        'Output Field Name',
        'String',
        'What the names of the new fields start with: _CLASS and _RANGE come after it. Without it, the name of the field.',
        { optional: true },
      ),
    ],
    [],
    { effect: 'rows' },
  ),
  tool(
    'management.ConvertTimeField',
    'Convert Temporal Field',
    'Fields',
    'Reads dates and times from text or numbers into a new field, or writes them in another way.',
    [
      changed,
      param('input_time_field', 'Input Field', 'Field', 'The field with the dates.', { from: ['in_table'] }),
      param(
        'input_time_format',
        'Input Format',
        'String',
        'How they are written. A date field needs none. ' + formats,
        {
          optional: true,
        },
      ),
      param('output_time_field', 'Output Field Name', 'String', 'The name of the new field.'),
      param('output_time_type', 'Output Field Type', 'String', 'What the new field holds.', {
        optional: true,
        default: 'DATE',
        choices: choices(
          'DATE: Date',
          'DATEONLY: Date only !' + elsewhere,
          'TIMEONLY: Time only !' + elsewhere,
          'TIMESTAMPOFFSET: Timestamp offset !' + elsewhere,
          'TEXT: Text',
          'LONG: Long (32-bit integer)',
          'SHORT: Short (16-bit integer)',
          'DOUBLE: Double (64-bit floating point)',
          'FLOAT: Float (32-bit floating point)',
          'BIGINTEGER: Big integer (64-bit integer)',
        ),
      }),
      param('output_time_format', 'Output Format', 'String', 'How to write them. yyyy alone gives the year.', {
        optional: true,
        when: { name: 'output_time_type', is: ['TEXT', 'LONG', 'SHORT', 'DOUBLE', 'FLOAT', 'BIGINTEGER'] },
      }),
      param('timezone_or_field', 'Time Zone Offset', 'String', 'The time zone of the output.', {
        optional: true,
        missing: 'Dates here have no time zone.',
      }),
    ],
    [],
    { effect: 'rows', page: 'convert-time-field' },
  ),
]
