import type { ToolValue, ToolValues } from '../system-tools/index.js'

/*
 * Models made here before the tools that only ModelBuilder has got ArcGIS's own names ("mb.IterateCount") still open: this
 * says what each is called now.
 */
const calls: Record<string, string> = { for: 'IterateCount' }
const ports: Record<string, Record<string, string>> = {
  iteratecount: { from_value: 'from', to_value: 'to', by_value: 'increment' },
  iteratefeatureselection: { group_by_fields: 'fields', out_feature: 'selection' },
  iteraterowselection: { group_by_fields: 'fields', out_table: 'selection' },
  iteratefeatureclasses: { feature_class: 'features' },
}
/** "model.For" as "mb.IterateCount". Every other name stays. */
export const currentCall = (call: string) =>
  call.replace(/^model\.(\w+)$/i, (_, name: string) => 'mb.' + (calls[name.toLowerCase()] ?? name))
export const currentPort = (call: string, port: string) =>
  ports[currentCall(call).replace(/^mb\./i, '').toLowerCase()]?.[port] ?? port
function currentValue(call: string, name: string, value: ToolValue): ToolValue {
  if (name === 'group_by_fields' && Array.isArray(value)) return value.map((one) => (Array.isArray(one) ? one : [String(one), ''])) as string[][] // prettier-ignore
  if (name === 'data_type' && typeof value === 'string' && /calculatevalue|iteratefieldvalues/i.test(call))
    return /^GP/.test(value) ? value : value === 'Any value' ? 'GPVariant' : 'GP' + value.replace(/ /g, '')
  if (name === 'feature_type' && value === 'ALL') return ''
  return value
}
/** What a form holds, by the names of now. */
export const currentValues = (call: string, values: ToolValues): ToolValues =>
  /^(model|mb)\./i.test(call)
    ? Object.fromEntries(Object.entries(values).map(([name, v]) => [currentPort(call, name), currentValue(call, name, v)])) // prettier-ignore
    : values
export const currentKeys = <T>(call: string, all: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(all).map(([name, v]) => [currentPort(call, name), v]))
