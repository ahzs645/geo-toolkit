import { fieldMapText, isEmpty, type MappedField, type ToolParameter, type ToolValue } from '../system-tools/index.js'

const quoted = (text: string) => (/[\s;'"]/.test(text) || !text ? "'" + text.replace(/'/g, '"') + "'" : text)
/** A value of a form in the text form that ArcGIS keeps in a model and a tool reads: "a;b", "POP SUM;AREA MEAN". */
export function valueText(p: Pick<ToolParameter, 'type'>, value: ToolValue | undefined): string {
  if (value === undefined || isEmpty(value)) return ''
  if (typeof value === 'string') return value
  if (p.type === 'Field Mappings') return fieldMapText(value as MappedField[])
  return (value as (string | string[])[])
    .map((one) => (Array.isArray(one) ? one.map((cell) => cell || '#').map(quoted).join(' ') : /[\s;'"]/.test(one) ? quoted(one) : one))
    .join(';')
} // prettier-ignore
