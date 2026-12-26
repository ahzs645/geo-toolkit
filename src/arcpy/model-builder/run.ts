import type { ToolModel } from '../code.js'
import {
  applies,
  layersIn,
  sentValue,
  systemSettings,
  type ToolParameter,
  type ToolSettings,
} from '../system-tools/index.js'
import { arrange, type Kept, type Process } from '../tool-model.js'
import {
  formOfBox,
  makerOf,
  stepsTo,
  withNames,
  type ModelDraft,
  type ModelToolBox,
  type ModelVariableBox,
} from './draft.js'
import { valueText } from './text.js'
import { derivedOf, holdsData, modelTool } from './tools.js'

/** The steps of a model as a run or a toolbox has them. `text` writes every value as ArcGIS keeps it. */
export function stepsOf(m: ModelDraft, { tools = m.tools, text = false }: { tools?: ModelToolBox[]; text?: boolean } = {}): Process[] {
  const isVariable = (name: string) => m.variables.some((v) => v.label.toLowerCase() === name.toLowerCase())
  // An iterator goes before all others.
  const first = (t: ModelToolBox) => (modelTool(t.call)?.iterator ? 0 : 1)
  return [...tools].sort((a, b) => first(a) - first(b)).map((box): Process => {
    const tool = modelTool(box.call)
    // A layer that is a variable is told by its label, wherever a value names it.
    const t = withNames(box, (name) => (isVariable(name) ? `%${name}%` : name))
    const typed = (p: ToolParameter) => (text ? {} : { type: p.type, ...(p.keywords ? { keywords: p.keywords } : {}) })
    const ports = (tool?.params ?? []).flatMap((p): Process['ports'] => {
      if (p.output) return t.outs[p.name] ? [{ name: p.name, out: true, ids: [t.outs[p.name]], ...typed(p) }] : []
      if (t.links[p.name]?.length) return [{ name: p.name, ids: t.links[p.name], ...typed(p) }]
      // What has no effect here is kept in a toolbox.
      const value = !applies(p, t.values) ? null : text && !p.keywords ? valueText(p, t.values[p.name]) || null : sentValue(text ? { ...p, missing: undefined } : p, t.values)
      if (value === null) return []
      return [{ name: p.name, value, ...typed(p) }]
    })
    // What a model from ArcGIS has besides the parameters known here.
    const known = new Set(ports.map((p) => p.name))
    const params = new Set(tool?.params.map((p) => p.name))
    const rest = [
      ...Object.entries(t.links).filter(([name]) => !params.has(name)).map(([name, ids]) => ({ name, ids })),
      ...Object.entries(t.values).filter(([name]) => !params.has(name)).map(([name, value]) => ({ name, value })),
      ...Object.entries(t.outs).filter(([name]) => !known.has(name)).map(([name, id]) => ({ name, out: true, ids: [id] })),
    ]
    return { id: t.id, label: t.label, call: t.call, ports: [...ports, ...rest], ...(t.after?.length ? { after: t.after } : {}), ...(t.settings ? { settings: Object.fromEntries(Object.entries(t.settings).map(([k, v]) => [k, isVariable(v) ? `%${v}%` : v])) } : {}) }
  })
} // prettier-ignore

export type ModelRun = {
  model: ToolModel
  /** Why it cannot be run, in words. */
  problems: string[]
  /** The ids of its steps, in order. */
  steps: string[]
  /** Every name in it that could be a layer: the run needs those that are. */
  names: string[]
  /** It goes through all data of the project. */
  everything: boolean
  /** It may work on rasters. */
  grids: boolean
}
/**
 * What a run of a model needs. The steps in `done` are left out, and what they made is read from the project: `made` has
 * what an earlier run said its variables became. With `until`, only that step runs, and those it needs.
 */
export function modelRun(m: ModelDraft, { done = [], until, made: earlier = {} }: { done?: readonly string[]; until?: string; made?: Record<string, string> } = {}): ModelRun {
  const wanted = until ? stepsTo(m, until) : new Set(m.tools.map((t) => t.id))
  const iterator = m.tools.find((t) => modelTool(t.call)?.iterator)
  if (iterator) wanted.add(iterator.id)
  const tools = m.tools.filter((t) => wanted.has(t.id) && !done.includes(t.id))
  const made = new Set(tools.flatMap((t) => Object.values(t.outs)))
  // The tool parameters are for a run as a tool. Here each variable has its value.
  const valueOf = (v: ModelVariableBox) => (made.has(v.id) ? v.value : (earlier[v.id] ?? v.value))
  const variables = m.variables.map((v): Kept => {
    const value = valueOf(v)
    return { id: v.id, label: v.label, type: v.type, ...(value ? { value } : {}), ...(v.display ? { display: true } : {}) }
  })
  const { model, problems } = arrange(variables, stepsOf(m, { tools }), new Set(), new Set())
  const kinds = tools.flatMap((t) => modelTool(t.call) ?? [])
  const names = [
    ...m.variables.filter((v) => !made.has(v.id)).flatMap((v) => { const value = valueOf(v); return value ? [value, ...value.split(';')] : [] }),
    ...tools.flatMap((t) => (modelTool(t.call)?.params ?? []).flatMap((p) => [...layersIn(p, t.values[p.name]), ...(p.type === 'Extent' || p.type.startsWith('Raster Layer') ? [String(t.values[p.name] ?? '')] : [])])),
    ...tools.flatMap((t) => Object.values(t.settings ?? {})),
  ]
  return {
    model: { ...model, show: m.variables.filter((v) => made.has(v.id) && holdsData(v.type)).map((v) => v.id) },
    problems,
    steps: model.steps.map((s) => s.id!),
    names: [...new Set(names.filter(Boolean))],
    everything: kinds.some((tool) => tool.iterator && tool.params.some((p) => p.type === 'Workspace')),
    grids: kinds.some((tool) => !!tool.grids || tool.params.some((p) => /Raster/.test(p.type) && !/Table View/.test(p.type))),
  }
} // prettier-ignore

/** Names for Python: "Wells Buffer (2)" is Wells_Buffer_2_. */
const pythonName = (label: string) => label.replace(/\W/g, '_').replace(/^(?=\d)/, '_')
const literal = (value: string) =>
  /\\/.test(value) && !/["\n]|\\$/.test(value) ? `r"${value}"` : JSON.stringify(value)
/** The model as a Python script, as Export To Python File writes it. Iterators and Parse Path have no Python. */
export function modelPython(m: ModelDraft, name: string, at = new Date()): string {
  const left: string[] = []
  const variable = (id: string) => m.variables.find((v) => v.id === id)!
  const named = (id: string) => pythonName(variable(id).label)
  /** A value with the variables between percent signs put in. */
  const put = (text: string) => {
    const parts = [...text.matchAll(/%([^%\s][^%]*)%/g)].filter((p) => m.variables.some((v) => v.label === p[1]))
    if (!parts.length) return literal(text)
    let out = text.replace(/[{}]/g, '$&$&')
    for (const [whole, label] of parts) out = out.split(whole).join(`{${pythonName(label)}}`)
    return 'f' + JSON.stringify(out)
  }
  const { steps } = modelRun(m)
  const tools = steps.map((id) => m.tools.find((t) => t.id === id)!)
  const declared = new Set<string>()
  const lines: string[] = []
  for (const t of tools) {
    const tool = modelTool(t.call)
    if (!tool || (t.call.startsWith('model.') && t.call !== 'model.CalculateValue')) {
      left.push(t.label)
      continue
    }
    const inputs = Object.values(t.links).flat().filter((id) => !makerOf(m, id) && !declared.has(id))
    for (const id of inputs) {
      declared.add(id)
      lines.push(`    ${named(id)} = ${put(variable(id).value ?? '')}`)
    }
    lines.push('', `    # Process: ${t.label} (${tool.title}) (${t.call.split('.')[0]})`)
    if (t.call === 'model.CalculateValue') {
      if (t.values.code_block) lines.push(...String(t.values.code_block).split('\n').map((l) => '    ' + l))
      lines.push(`    ${named(t.outs.value)} = ${String(t.values.expression ?? '').replace(/%([^%\s][^%]*)%/g, (_, l: string) => pythonName(l))}`)
      continue
    }
    const saved = t.call.startsWith('sa.') ? tool.params.find((p) => p.output && p.type === 'Raster Dataset' && !p.optional) : undefined
    const args: string[] = []
    for (const p of tool.params) {
      if (p.output) {
        const id = t.outs[p.name]
        if (!id) continue
        lines.push(`    ${named(id)} = ${put(variable(id).value ?? '')}`)
        if (p !== saved) args.push(`${p.name}=${named(id)}`)
        continue
      }
      const ids = t.links[p.name]
      if (ids?.length) args.push(`${p.name}=${p.multiple ? '[' + ids.map(named).join(', ') + ']' : named(ids[0])}`)
      else {
        const value = applies(p, t.values) && !p.missing ? (p.keywords ? sentValue(p, t.values) : valueText(p, t.values[p.name])) : null
        if (value) args.push(`${p.name}=${/^(Double|Long)$/.test(p.type) && !p.multiple ? value : put(String(value))}`)
      }
    }
    const derived = derivedOf(tool).flatMap((d) => t.outs[d.name] ?? [])
    const result = derived.length ? derived.map(named).join(', ') + ' = ' : ''
    const settings = Object.entries(t.settings ?? {}).filter(([, value]) => value)
    const call = saved
      ? [`${pythonName(t.label)} = arcpy.${t.call}(${args.join(', ')})`, `${pythonName(t.label)}.save(${named(t.outs[saved.name])})`]
      : [`${result}arcpy.${t.call}(${args.join(', ')})${derived.length === 1 ? '[0]' : ''}`]
    if (settings.length) lines.push(`    with arcpy.EnvManager(${settings.map(([key, value]) => `${key}=${literal(value)}`).join(', ')}):`)
    lines.push(...call.map((l) => (settings.length ? '        ' : '    ') + l))
  }
  const own = pythonName(name)
  return [
    '# -*- coding: utf-8 -*-', '"""', `Generated by ModelBuilder on : ${at.toISOString().slice(0, 19).replace('T', ' ')}`, '"""', 'import arcpy', '',
    ...(left.length ? [`# Not exported, as Python has no such tools: ${left.join(', ')}`, ''] : []),
    `def ${own}():  # ${name}`, '', '    # To allow overwriting outputs change overwriteOutput option to True.', '    arcpy.env.overwriteOutput = False', '',
    ...lines, '', "if __name__ == '__main__':", '    # Global Environment settings', '    with arcpy.EnvManager(workspace="project.gdb"):', `        ${own}()`, '',
  ].join('\n')
} // prettier-ignore

/** What Report says of a model: its variables with their values, and its tools with what they hold. */
export function modelReport(m: ModelDraft) {
  const settingName = (name: string) => systemSettings.find((s) => s.name === name)?.label ?? name
  const settings = (of?: ToolSettings) => Object.entries(of ?? {}).map(([name, value]): [string, string] => [settingName(name), value])
  return {
    variables: m.variables.map((v) => ({ label: v.label, type: v.type, value: v.value ?? '', parameter: !!v.param })),
    tools: modelRun(m).steps.map((id) => {
      const t = m.tools.find((one) => one.id === id)!
      const values = formOfBox(m, t)
      return {
        label: t.label, call: t.call,
        parameters: (modelTool(t.call)?.params ?? []).filter((p) => applies(p, values) && !p.missing).flatMap((p): [string, string][] => { const text = valueText(p, values[p.name]); return text ? [[p.label, text]] : [] }),
        settings: settings(t.settings),
      }
    }),
  }
} // prettier-ignore
