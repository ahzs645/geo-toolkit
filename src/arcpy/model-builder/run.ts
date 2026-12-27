import type { Parameter, ToolCode, ToolModel } from '../code.js'
import {
  applies,
  layersIn,
  sentValue,
  systemSettings,
  type ToolParameter,
  type ToolSettings,
} from '../system-tools/index.js'
import { arrange, type Kept, type Process } from '../tool-model.js'
import { formOfBox, stepsTo, withNames, type ModelDraft, type ModelToolBox, type ModelVariableBox } from './draft.js'
import { valueText } from './text.js'
import { toolOf } from './own.js'
import { mayHoldData } from './tools.js'

/** The steps of a model as a run or a toolbox has them. `text` writes every value as ArcGIS keeps it. */
export function stepsOf(m: ModelDraft, { tools = m.tools, text = false }: { tools?: ModelToolBox[]; text?: boolean } = {}): Process[] {
  const isVariable = (name: string) => m.variables.some((v) => v.label.toLowerCase() === name.toLowerCase())
  return tools.map((box): Process => {
    const tool = toolOf(box)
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
    return { id: t.id, label: t.label, call: t.call, ...(t.own ? { own: t.own } : {}), ports: [...ports, ...rest], ...(t.after?.length ? { after: t.after } : {}), ...(t.settings ? { settings: Object.fromEntries(Object.entries(t.settings).map(([k, v]) => [k, isVariable(v) ? `%${v}%` : v])) } : {}) }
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
/** A tool of a toolbox that a model runs, as it was read: how it runs, and its form. */
export type OwnCode = { code: ToolCode; params: readonly Parameter[] }
const goesThrough = (code: ToolCode): boolean =>
  !!code.model?.steps.some((s) =>
    s.tool ? goesThrough(s.tool) : /^mb\.Iterate(?!Count|Condition|Multivalue)/.test(s.call),
  )
const mayUseRasters = (code: ToolCode): boolean =>
  !!code.main || !!code.model?.steps.some((s) => (s.tool ? mayUseRasters(s.tool) : /^(sa|ddd|ia|gp)\.|Raster/.test(s.call))) // prettier-ignore
/**
 * What a run of a model needs. The steps in `done` are left out, and what they made is read from the project: `made` has
 * what an earlier run said its variables became. With `until`, only that step runs, and those it needs. `tools` has the
 * tools of toolboxes that it runs, by their paths.
 */
export function modelRun(m: ModelDraft, { done = [], until, made: earlier = {}, tools: owned = {} }: { done?: readonly string[]; until?: string; made?: Record<string, string>; tools?: Record<string, OwnCode> } = {}): ModelRun {
  const wanted = until ? stepsTo(m, until) : new Set(m.tools.map((t) => t.id))
  const iterator = m.tools.find((t) => toolOf(t)?.iterator)
  if (iterator) for (const id of stepsTo(m, iterator.id)) wanted.add(id)
  const tools = m.tools.filter((t) => wanted.has(t.id) && !done.includes(t.id))
  const made = new Set(tools.flatMap((t) => Object.values(t.outs)))
  // The tool parameters are for a run as a tool. Here each variable has its value.
  const valueOf = (v: ModelVariableBox) => (made.has(v.id) ? v.value : (earlier[v.id] ?? v.value))
  const variables = m.variables.map((v): Kept => {
    const value = valueOf(v)
    return { id: v.id, label: v.label, type: v.type, ...(value ? { value } : {}), ...(v.display ? { display: true } : {}) }
  })
  const asked: string[] = []
  const steps = stepsOf(m, { tools }).map((step): Process => {
    const found = step.own && owned[step.own.path]
    if (!found) return step
    // Data that a model inside it names itself.
    const inside = found.code.params.flatMap((p) => {
      const value = p.name.startsWith('data:') ? found.params.find((f) => f.id === p.field)?.default : undefined
      return value === undefined ? [] : [{ name: p.name, value }]
    })
    asked.push(...inside.map((p) => String(p.value)))
    return { ...step, ports: [...step.ports, ...inside] }
  })
  const arranged = arrange(variables, steps, new Set(), new Set())
  const lost: string[] = []
  const model: ToolModel = {
    ...arranged.model,
    steps: arranged.model.steps.map(({ tool: _found, ...step }) => {
      const found = step.own && owned[step.own.path]?.code
      if (step.own && !found) lost.push(`${step.call}, the tool that ${step.label} runs, is not in this project`)
      for (const why of found?.missing ?? []) lost.push(`${step.label}: ${why}`)
      return found ? { ...step, tool: found } : step
    }),
  }
  const problems = [...arranged.problems, ...lost]
  const kinds = tools.flatMap((t) => toolOf(t) ?? [])
  const looks = /^mb\.(IterateLayers|DataExistsIfThenElse|DataTypeIfThenElse|SelectData)$/i
  const names = [
    ...m.variables.filter((v) => !made.has(v.id)).flatMap((v) => { const value = valueOf(v); return value ? [value, ...value.split(';')] : [] }),
    ...tools.flatMap((t) => (toolOf(t)?.params ?? []).flatMap((p) => [...layersIn(p, t.values[p.name]), ...(/^(Extent|Any Value|Raster Layer.*)$/.test(p.type) ? [t.values[p.name] ?? ''].flat().map(String) : [])])),
    ...tools.flatMap((t) => Object.values(t.settings ?? {})),
    ...asked,
  ]
  return {
    model: { ...model, show: m.variables.filter((v) => made.has(v.id) && mayHoldData(v.type)).map((v) => v.id) },
    problems,
    steps: model.steps.map((s) => s.id!),
    names: [...new Set(names.filter(Boolean))],
    everything: kinds.some((tool) => looks.test(tool.call) || (tool.iterator && tool.params.some((p) => p.type === 'Workspace'))) || Object.keys(owned).some((path) => goesThrough(owned[path].code)),
    grids: Object.values(owned).some(({ code }) => mayUseRasters(code)) || kinds.some((tool) => !!tool.grids || tool.params.some((p) => /Raster/.test(p.type) && !/Table View/.test(p.type))),
  }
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
        parameters: (toolOf(t)?.params ?? []).filter((p) => applies(p, values) && !p.missing).flatMap((p): [string, string][] => { const text = valueText(p, values[p.name]); return text ? [[p.label, text]] : [] }),
        settings: settings(t.settings),
      }
    }),
  }
} // prettier-ignore
