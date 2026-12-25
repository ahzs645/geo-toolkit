import type { MappedField, SystemTool, ToolParameter } from './types.js'
import type { ToolValues } from './index.js'

export type LayerField = { name: string; alias?: string; type: string; length?: number }
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
/**
 * The field map a tool starts with. Layers of one parameter share a field where its name is the same (Merge); a name that
 * two parameters have gets a number (Spatial Join). Append keeps to the fields of its target.
 */
export function fieldMapFor(
  tool: SystemTool,
  p: ToolParameter,
  values: ToolValues,
  fieldsOf: (layer: string) => readonly LayerField[],
): MappedField[] {
  const layers = (p.from ?? []).map((name) =>
    [values[name] ?? []].flat().filter((v): v is string => typeof v === 'string' && !!v),
  )
  const all = (group: string[]) => {
    const fields: MappedField[] = []
    for (const layer of group)
      for (const { name, alias, type, length } of fieldsOf(layer)) {
        const source = { layer, field: name }
        const known = fields.find((f) => same(f.name, name))
        if (known) known.sources.push(source)
        else fields.push({ name, ...(alias ? { alias } : {}), type, ...(length ? { length } : {}), sources: [source] })
      }
    return fields
  }
  if (tool.effect === 'rows') {
    const [target, inputs] = layers.map(all)
    return target.map((f) => ({ ...f, sources: inputs?.find((i) => same(i.name, f.name))?.sources ?? [] }))
  }
  const out: MappedField[] = []
  for (const field of layers.flatMap(all)) {
    let { name } = field
    for (let n = 1; out.some((f) => same(f.name, name)); n++) name = field.name + '_' + n
    out.push({ ...field, name })
  }
  return out
}
