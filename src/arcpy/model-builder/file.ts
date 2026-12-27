import type { CodeParam, ToolModel } from '../code.js'
import { parameterName, parameterTypes } from '../parameter-types.js'
import { splitText, valueOf } from './from-text.js'
import {
  emptyModel,
  laidOut,
  makerOf,
  without,
  withNames,
  type ModelDraft,
  type ModelToolBox,
  type ModelVariableBox,
} from './draft.js'
import { stepsOf } from './run.js'
import { derivedOf, holdsData, modelTool, variableType } from './tools.js'

/** A parameter of the tool that a model is, as Properties shows it. */
export type ModelParameter = {
  name: string
  label: string
  types: string[]
  kind: 'Required' | 'Optional' | 'Derived'
  direction: 'Input' | 'Output'
  default?: string
}
/** What a parameter's name can be here. In ArcMap it could be anything. */
const nameOk = /^[\p{L}_][\p{L}\p{N}_]*$/u
const known = new Set(parameterTypes.map((t) => t.type))
/** The parameters that the variables of a model make, in their order; `before` has what was set of them so far. */
export function modelParameters<P extends ModelParameter>(m: ModelDraft, before: readonly P[]): (P | ModelParameter)[] {
  const now = m.variables.flatMap((v): (P | ModelParameter)[] => {
    if (!v.param) return []
    const maker = makerOf(m, v.id)
    const [port] = Object.entries(maker?.outs ?? {}).find(([, id]) => id === v.id) ?? []
    const derived = !!maker && derivedOf(modelTool(maker.call)).some((d) => d.name === port)
    const was = before.find((p) => p.name === v.param)
    const rest = was ? without(was, 'default') : {}
    return [{
      kind: derived ? 'Derived' : 'Required', ...rest, name: v.param, label: v.label, types: [known.has(v.type) ? v.type : 'GPString'], direction: maker ? 'Output' : 'Input', ...(v.value && !derived ? { default: v.value } : {}),
    } as P | ModelParameter]
  })
  const at = (p: { name: string }) => { const i = before.findIndex((b) => b.name === p.name); return i < 0 ? before.length : i } // prettier-ignore
  return now.map((p, i) => ({ p, i })).sort((a, b) => at(a.p) - at(b.p) || a.i - b.i).map(({ p }) => p)
} // prettier-ignore

/** "analysis.Buffer" as a model has it: Buffer_analysis. */
const systemName = (call: string) => {
  const [box, name] = call.split('.')
  return `${name}_${box === 'ddd' ? '3d' : box}`
}
/** `tool.model` of an .atbx, and the words it refers to. */
export function modelFile(m: ModelDraft, made: Date): { model: object; words: Record<string, string> } {
  const words = Object.fromEntries([...m.variables, ...m.tools].map((b) => [`model.element${b.id}`, b.label]))
  const title = (id: string) => `$rc:model.element${id}`
  return {
    words,
    model: {
      version: '1.0',
      updated: made.toISOString().slice(0, 19).replace('T', ' '),
      variables: m.variables.map((v) => ({
        id: v.id,
        title: title(v.id),
        ...(v.value ? { altered: 'true' } : {}),
        ...(v.display ? { addtodisplay: 'true' } : {}),
        ...(makerOf(m, v.id) && !v.param ? { intermediate: 'true' } : {}),
        connection_type: 'Parameter',
        ...(makerOf(m, v.id) ? { derived: 'true' } : {}),
        ...(v.param ? { param_name: v.param } : { datatype: { type: v.type }, ...(v.value ? { value: v.value } : {}) }),
      })),
      processes: stepsOf(m, { text: true }).map((s) => ({
        id: s.id,
        title: title(s.id!),
        system_tool: systemName(s.call),
        params: Object.fromEntries(
          s.ports.map((p) => [
            p.name,
            {
              ...(p.out ? { direction: 'out' } : {}),
              ...(p.ids ? { element_id: p.ids.length === 1 ? p.ids[0] : p.ids } : { value: p.value }),
            },
          ]),
        ),
        ...(s.settings
          ? { environments: Object.fromEntries(Object.entries(s.settings).map(([k, value]) => [k, { value }])) }
          : {}),
        ...(s.after ? { precondition_id: s.after.length === 1 ? s.after[0] : s.after } : {}),
      })),
    },
  }
}

/** A model from a toolbox, made here or in ArcGIS, as ModelBuilder draws it. `defaults` are those of its form, by name. */
export function modelFromCode(code: ToolModel, params: readonly CodeParam[], defaults: Record<string, string | undefined> = {}): ModelDraft {
  const m = emptyModel()
  const ids = new Map<string, string>()
  const next = (id: string) => ids.get(id) ?? (ids.set(id, String(ids.size + 1)), ids.get(id)!)
  const used = new Set(code.steps.flatMap((s) => [...s.ports.flatMap((p) => p.ids ?? []), ...(s.after ?? [])]))
  const outputs = new Map(code.steps.flatMap((s) => s.ports.flatMap((p) => (p.out ? (p.ids ?? []).map((id) => [id, { call: s.call, port: p.name }] as const) : []))))
  for (const v of code.variables) {
    const param = params.find((p) => p.name === v.param)
    // Data on its author's computer was made a parameter to ask for it. Here it is a variable without a value.
    const asked = v.param?.startsWith('data:')
    const from = outputs.get(v.id)
    const declared = from && modelTool(from.call)?.params.find((p) => p.name.toLowerCase() === from.port.toLowerCase())
    const type = v.type ?? param?.type.split('|')[0] ?? (declared ? variableType(declared) : undefined) ?? 'GPString'
    const text = v.value === undefined && v.param ? defaults[v.param] : v.value
    const value = text === undefined ? undefined : Array.isArray(text) ? text.map(String).join(';') : String(text)
    const box: ModelVariableBox = { id: next(v.id), x: 0, y: 0, label: v.label.replace(/%/g, ''), type, ...(value ? { value: from && holdsData(type) ? value.split('/').at(-1)! : value } : {}), ...(v.param && !asked ? { param: nameOk.test(v.param) ? v.param : parameterName(v.param, code.variables.flatMap((o) => o.param ?? [])) } : {}), ...(from && code.show.includes(v.id) ? { display: true } : {}) }
    m.variables.push(box)
  }
  for (const [i, s] of code.steps.entries()) {
    const tool = modelTool(s.call)
    const nameOf = (port: string) => tool?.params.find((p) => p.name.toLowerCase() === port.toLowerCase())?.name ?? port
    const t: ModelToolBox = { id: next('step ' + i), x: 0, y: 0, label: s.label, call: tool?.call ?? s.call, values: {}, links: {}, outs: {}, ...(s.settings ? { settings: s.settings } : {}), ...(s.after?.length ? { after: s.after.map(next) } : {}) }
    for (const port of s.ports) {
      const name = nameOf(port.name)
      if (port.out) { if (port.ids?.[0]) t.outs[name] = next(port.ids[0]) } // prettier-ignore
      else if (port.ids?.length) t.links[name] = port.ids.map(next)
      else {
        const p = tool?.params.find((one) => one.name === name)
        const value = p ? valueOf(p, port.value) : splitText(port.value)
        if (value !== undefined) t.values[name] = value
      }
    }
    // A form shows the names of variables without their percent signs.
    const plain = (name: string) => name.replace(/^%(.*)%$/, (all, label) => (m.variables.some((v) => v.label === label) ? label : all))
    m.tools.push(withNames({ ...t, settings: t.settings && Object.fromEntries(Object.entries(t.settings).map(([k, v]) => [k, plain(v)])) }, plain))
  }
  // A variable that nothing reads or makes, and that is no parameter, says nothing.
  m.variables = m.variables.filter((v, i) => used.has(code.variables[i].id) || v.param || v.value)
  // Data that a step names itself becomes a variable, as ModelBuilder has it.
  for (const t of m.tools)
    for (const p of modelTool(t.call)?.params ?? []) {
      const value = t.values[p.name]
      if (p.output && value !== undefined) {
        delete t.values[p.name]
        const id = next('made ' + t.id + p.name)
        t.outs[p.name] = id
        m.variables.push({ id, x: 0, y: 0, label: String(value).split('/').at(-1)!, type: 'DEFeatureClass', value: String(value).split('/').at(-1)! })
      }
    }
  return laidOut(m)
} // prettier-ignore
