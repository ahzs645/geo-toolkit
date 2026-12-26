import {
  applies,
  isEmpty,
  isRows,
  layersIn,
  readTopoInputs,
  readWeightedTable,
  toolDefaults,
  writeTopoInputs,
  writeWeightedTable,
  type ToolParameter,
  type ToolSettings,
  type ToolValue,
  type ToolValues,
} from '../system-tools/index.js'
import { parameterName } from '../parameter-types.js'
import { derivedOf, holdsData, inModels, modelTool, variableType } from './tools.js'
import { valueText } from './text.js'

/*
 * A model as ModelBuilder draws it: variables and tools as boxes, and what goes into and comes out of each tool. It is
 * plain JSON, changed one edit at a time.
 */
type Place = { x: number; y: number }
export type ModelVariableBox = Place & {
  id: string
  label: string
  /** ArcGIS's name of its data type, such as GPFeatureLayer. */
  type: string
  /** As text: the name of data, a number, "5 Meters". Several values have semicolons between them. */
  value?: string
  /** The name of the tool parameter it is. */
  param?: string
  /** Add To Display. */
  display?: true
}
export type ModelToolBox = Place & {
  id: string
  label: string
  call: string
  /** What its form holds, but for what comes from variables. */
  values: ToolValues
  /** The variables that go into a parameter. */
  links: Record<string, string[]>
  /** The variables that come out of it, by parameter or result. */
  outs: Record<string, string>
  /** Its preconditions. */
  after?: string[]
  settings?: ToolSettings
}
export type ModelDraft = { variables: ModelVariableBox[]; tools: ModelToolBox[] }
export type ModelEdit =
  | { do: 'tool'; call: string; x?: number; y?: number }
  | { do: 'variable'; type: string; label?: string; value?: string; x?: number; y?: number }
  /** `to` is a tool. Without `param` the variable becomes a precondition. */
  | { do: 'connect'; from: string; to: string; param?: string }
  | { do: 'disconnect'; from: string; to: string; param?: string }
  | { do: 'remove'; id: string }
  | { do: 'move'; to: Record<string, [x: number, y: number]> }
  | { do: 'rename'; id: string; label: string }
  /** What the form of a tool holds. `data` are the names in it that are layers of the project. */
  | { do: 'fill'; id: string; values: ToolValues; settings?: ToolSettings; data?: string[] }
  | { do: 'value'; id: string; value: string }
  /** Create Variable, From Parameter. */
  | { do: 'expose'; id: string; param: string }
  | { do: 'parameter'; id: string; on: boolean }
  | { do: 'display'; id: string; on: boolean }
  | { do: 'layout' }

export const modelBox = { width: 130, height: 50 }
const gap = { x: 50, y: 24 }
export const emptyModel = (): ModelDraft => ({ variables: [], tools: [] })
function need(good: unknown, message: string): asserts good {
  if (!good) throw Error(message)
}

/** Whether a parameter reads data of the project. */
export const readsData = (p: ToolParameter) =>
  !p.output && /^(Feature|Table View|Raster Layer|Data Element|LAS Dataset Layer)/.test(p.type)
const inText = (p: ToolParameter) =>
  ['Raster Calculator Expression', 'Weighted Overlay Table', 'Topo Features'].includes(p.type) ||
  !!p.columns?.some((c) => c.type === 'Raster')
/** The step a variable comes out of. */
export const makerOf = (m: ModelDraft, id: string) => m.tools.find((t) => Object.values(t.outs).includes(id))
/** Names between percent signs, anywhere in a value. */
const percents = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(percents)
    : value && typeof value === 'object'
      ? Object.values(value).flatMap(percents)
      : [...String(value ?? '').matchAll(/%([^%\s][^%]*)%/g)].map((m) => m[1])
const byLabel = (m: ModelDraft, label: string) => m.variables.find((v) => v.label.toLowerCase() === label.toLowerCase())

export type ModelLine = { from: string; to: string; param?: string; kind: 'data' | 'precondition' | 'output' }
/** The connections as arrows, each once. Data that a value of the tool names is connected, too. */
export function modelLines(m: ModelDraft): ModelLine[] {
  return m.tools.flatMap((t): ModelLine[] => {
    const into = Object.entries(t.links).flatMap(([param, ids]) => ids.map((from) => ({ from, to: t.id, param, kind: 'data' as const })))
    const named = (modelTool(t.call)?.params ?? []).filter(inText).flatMap((p) =>
      layersIn(p, t.values[p.name]).flatMap((name) => {
        const v = byLabel(m, name)
        return v ? [{ from: v.id, to: t.id, param: p.name, kind: 'data' as const }] : []
      }),
    )
    return [
      ...into,
      ...named.filter((l) => !into.some((o) => o.from === l.from)),
      ...(t.after ?? []).map((from) => ({ from, to: t.id, kind: 'precondition' as const })),
      ...Object.entries(t.outs).map(([param, to]) => ({ from: t.id, to, param, kind: 'output' as const })),
    ]
  }) // prettier-ignore
}
/** The variables a tool needs, by arrows and by names between percent signs. */
export function needsOf(m: ModelDraft, t: ModelToolBox): string[] {
  const outputs = Object.values(t.outs).flatMap((id) => m.variables.find((v) => v.id === id)?.value ?? [])
  const names = [t.values, Object.values(t.settings ?? {}), outputs].flatMap(percents)
  return [
    ...new Set([
      ...modelLines(m).filter((l) => l.to === t.id && l.kind !== 'output').map((l) => l.from),
      ...names.flatMap((name) => byLabel(m, name)?.id ?? []),
    ]),
  ] // prettier-ignore
}
/** The tools whose results a tool needs, at any distance, and itself. */
export function stepsTo(m: ModelDraft, id: string, seen = new Set<string>()): Set<string> {
  const t = m.tools.find((one) => one.id === id)
  if (!t || seen.has(id)) return seen
  seen.add(id)
  for (const v of needsOf(m, t)) {
    const maker = makerOf(m, v)
    if (maker) stepsTo(m, maker.id, seen)
  }
  return seen
}
/** The tools that need what a tool makes, at any distance, and itself. */
export function stepsAfter(m: ModelDraft, id: string, seen = new Set<string>()): Set<string> {
  if (seen.has(id)) return seen
  seen.add(id)
  const made = Object.values(m.tools.find((t) => t.id === id)?.outs ?? {})
  for (const t of m.tools) if (needsOf(m, t).some((v) => made.includes(v))) stepsAfter(m, t.id, seen)
  return seen
}

/** Why a tool cannot run yet, or nothing. */
export function lacksOf(m: ModelDraft, t: ModelToolBox, seen: readonly string[] = []): string | undefined {
  const tool = modelTool(t.call)
  if (seen.includes(t.id)) return 'It waits for its own result.'
  for (const p of tool?.params ?? []) {
    if (p.optional || p.missing || !applies(p, t.values)) continue
    const out = p.output && m.variables.find((v) => v.id === t.outs[p.name])
    if (p.output ? !(out && out.value?.trim()) : !t.links[p.name]?.length && isEmpty(t.values[p.name])) return `${p.label} has no value.`
  } // prettier-ignore
  for (const id of needsOf(m, t)) {
    const v = m.variables.find((one) => one.id === id)!
    const maker = makerOf(m, id)
    if (maker ? lacksOf(m, maker, [...seen, t.id]) : !v.value?.trim()) return maker ? `${maker.label} is not ready.` : `${v.label} has no value.`
  } // prettier-ignore
  return undefined
}

/** Columns from the inputs on the left to the last result, each box beside what it comes from. */
export function laidOut(m: ModelDraft): ModelDraft {
  const lines = modelLines(m)
  const ids = [...m.tools, ...m.variables].map((b) => b.id)
  const from = (id: string) => lines.filter((l) => l.to === id).map((l) => l.from)
  const to = (id: string) => lines.filter((l) => l.from === id).map((l) => l.to)
  const depth = new Map<string, number>()
  const deep = (id: string, seen: string[] = []): number => {
    if (depth.has(id) || seen.includes(id)) return depth.get(id) ?? 0
    const d = Math.max(-1, ...from(id).map((f) => deep(f, [...seen, id]))) + 1
    depth.set(id, d)
    return d
  }
  ids.forEach((id) => deep(id))
  // What nothing makes stands just before the first tool that reads it.
  for (const v of m.variables) {
    const next = to(v.id)
    if (!from(v.id).length && next.length) depth.set(v.id, Math.min(...next.map((id) => depth.get(id)!)) - 1)
  }
  const y = new Map<string, number>()
  const free = new Map<number, number>()
  const row = modelBox.height + gap.y
  const place = (id: string, wanted: number) => {
    const column = depth.get(id)!
    const at = Math.max(wanted, free.get(column) ?? 0)
    y.set(id, at)
    free.set(column, at + row)
  }
  // By columns; a box goes as near as it can to the middle of those it comes from.
  const middle = (all: string[]) => {
    const known = all.flatMap((id) => y.get(id) ?? [])
    return known.length ? (Math.min(...known) + Math.max(...known)) / 2 : undefined
  }
  const last = Math.max(0, ...depth.values())
  for (let column = 0; column <= last; column++) {
    const here = ids.filter((id) => depth.get(id) === column)
    const wanted = new Map(
      here.map((id) => [id, middle(from(id)) ?? (column ? middle(to(id).flatMap(from)) : undefined)]),
    )
    for (const id of [...here].sort((a, b) => (wanted.get(a) ?? 0) - (wanted.get(b) ?? 0))) {
      const made = from(id).length === 1 ? to(from(id)[0]) : []
      // Several results of one tool stand round it.
      const spread = made.length > 1 ? ((1 - made.length) / 2) * row : 0
      place(id, Math.max(0, (wanted.get(id) ?? 0) + spread))
    }
  }
  const at = (id: string): Place => ({
    x: 20 + depth.get(id)! * (modelBox.width + gap.x),
    y: 20 + Math.round(y.get(id)!),
  })
  return {
    variables: m.variables.map((v) => ({ ...v, ...at(v.id) })),
    tools: m.tools.map((t) => ({ ...t, ...at(t.id) })),
  }
}

/** The same without one entry. */
export function without<T extends object, K extends keyof T>(all: T, name: K): Omit<T, K> {
  const left = { ...all }
  delete left[name]
  return left
}
const nextId = (m: ModelDraft) => String(Math.max(0, ...[...m.variables, ...m.tools].map((b) => Number(b.id) || 0)) + 1)
/** A label that no other box of its kind has, with a number as ModelBuilder gives them: "Buffer (2)". */
const unlike = (all: { id: string; label: string }[], label: string, id?: string) => {
  const plain = label.trim().replace(/%/g, '') || 'Variable'
  const taken = new Set(all.filter((b) => b.id !== id).map((b) => b.label.toLowerCase()))
  let own = plain
  for (let n = 2; taken.has(own.toLowerCase()); n++) own = `${plain.replace(/ \(\d+\)$/, '')} (${n})`
  return own
}
/** A value in which one layer is called something else, in quotes, in a table kept as text or between percent signs. */
function renamedIn(p: ToolParameter | undefined, value: ToolValue, before: string, after: string): ToolValue {
  const swap = (text: string) => text.split(`%${before}%`).join(`%${after}%`)
  const rasters = p?.columns?.findIndex((c) => c.type === 'Raster') ?? -1
  if (rasters >= 0 && isRows(value))
    return value.map((row) => row.map((cell, i) => (i === rasters && cell === before ? after : swap(cell))))
  const all = (v: unknown): unknown => (typeof v === 'string' ? swap(v) : Array.isArray(v) ? v.map(all) : v)
  if (typeof value !== 'string' || !p) return all(value) as ToolValue
  if (p.type === 'Raster Calculator Expression') return swap(value).split(`"${before}"`).join(`"${after}"`)
  if (p.type === 'Weighted Overlay Table') {
    const table = readWeightedTable(value)
    return writeWeightedTable({ ...table, rasters: table.rasters.map((r) => (r.raster === before ? { ...r, raster: after } : r)) })
  } // prettier-ignore
  if (p.type === 'Topo Features')
    return writeTopoInputs(readTopoInputs(value).map((r) => (r.layer === before ? { ...r, layer: after } : r)))
  return swap(value)
}
const eachValue = (
  t: ModelToolBox,
  change: (p: ToolParameter | undefined, value: ToolValue) => ToolValue,
): ModelToolBox => {
  const params = modelTool(t.call)?.params
  const entries = Object.entries(t.values).map(([name, value]) => [
    name,
    change(
      params?.find((p) => p.name === name),
      value,
    ),
  ])
  return { ...t, values: Object.fromEntries(entries) }
}
/** The values of a tool, with the names of layers inside them changed by `name`. */
export const withNames = (t: ModelToolBox, name: (label: string) => string) =>
  eachValue(t, (p, value) =>
    p && inText(p) ? layersIn(p, value).reduce((v, one) => renamedIn(p, v, one, name(one)), value) : value,
  )

/** What the form of a tool shows: its values, and the labels of the variables that go into it. */
export function formOfBox(m: ModelDraft, t: ModelToolBox): ToolValues {
  const label = (id: string) => m.variables.find((v) => v.id === id)?.label ?? ''
  const values: ToolValues = { ...t.values }
  for (const p of modelTool(t.call)?.params ?? []) {
    const ids = t.links[p.name]
    if (ids?.length) values[p.name] = p.multiple ? ids.map(label) : label(ids[0])
    const out = m.variables.find((v) => v.id === t.outs[p.name])
    if (p.output && out?.value) values[p.name] = out.value
  }
  return values
}

/** A model after one change. Throws, in words for a person, for one that cannot be made. */
export function editModel(m: ModelDraft, edit: ModelEdit): ModelDraft {
  const setTool = (t: ModelToolBox, to = m): ModelDraft => ({
    ...to,
    tools: to.tools.map((o) => (o.id === t.id ? t : o)),
  })
  const setVariable = (v: ModelVariableBox, to = m): ModelDraft => ({
    ...to,
    variables: to.variables.map((o) => (o.id === v.id ? v : o)),
  })
  const toolAt = (id: string) => {
    const t = m.tools.find((o) => o.id === id)
    need(t, 'Choose a tool of the model first.')
    return t
  }
  const variableAt = (id: string) => {
    const v = m.variables.find((o) => o.id === id)
    need(v, 'Choose a variable of the model first.')
    return v
  }
  const low = Math.max(0, ...[...m.variables, ...m.tools].map((b) => b.y + modelBox.height))
  const place = ({ x, y }: Partial<Place>, column = 1): Place => ({
    x: Math.max(0, Math.round(x ?? 20 + column * (modelBox.width + gap.x))),
    y: Math.max(0, Math.round(y ?? low + gap.y)),
  })
  switch (edit.do) {
    case 'layout':
      return laidOut(m)
    case 'move': {
      const moved = <T extends Place & { id: string }>(b: T): T => (edit.to[b.id] ? { ...b, x: Math.max(0, Math.round(edit.to[b.id][0])), y: Math.max(0, Math.round(edit.to[b.id][1])) } : b)
      need(Object.values(edit.to).every((at) => at.length === 2 && at.every(Number.isFinite)), 'Say where the box goes.')
      return { variables: m.variables.map(moved), tools: m.tools.map(moved) }
    } // prettier-ignore
    case 'tool': {
      const tool = modelTool(edit.call)
      need(tool, 'Choose a geoprocessing tool.')
      need(inModels(tool), `${tool.title} cannot be a step of a model here.`)
      need(!tool.iterator || !m.tools.some((t) => modelTool(t.call)?.iterator), 'A model can have only one iterator.')
      const at = place(edit)
      const t: ModelToolBox = { id: nextId(m), ...at, label: unlike(m.tools, tool.title), call: tool.call, values: toolDefaults(tool), links: {}, outs: {} }
      let next: ModelDraft = { ...m, tools: [...m.tools, t] }
      const results = [...tool.params.filter((p) => p.output && !p.optional).map((p) => ({ name: p.name, label: p.label, type: variableType(p) })), ...derivedOf(tool)]
      for (const [i, r] of results.entries()) {
        const v: ModelVariableBox = { id: nextId(next), x: at.x + modelBox.width + gap.x, y: at.y + i * (modelBox.height + gap.y), label: unlike(next.variables, r.label), type: r.type }
        t.outs[r.name] = v.id
        next = { ...next, variables: [...next.variables, v] }
      }
      return next
    } // prettier-ignore
    case 'variable': {
      need(edit.type, 'Choose the data type of the variable.')
      const label = unlike(m.variables, edit.label || edit.value || edit.type.replace(/^(GP|DE)(SA)?/, '').replace(/([a-z])([A-Z])/g, '$1 $2'))
      return { ...m, variables: [...m.variables, { id: nextId(m), ...place(edit, 0), label, type: edit.type, ...(edit.value ? { value: edit.value } : {}) }] }
    } // prettier-ignore
    case 'connect': {
      const v = variableAt(edit.from)
      const t = toolAt(edit.to)
      const maker = makerOf(m, v.id)
      need(!maker || !stepsAfter(m, t.id).has(maker.id), `${v.label} comes from ${t.label}, so it cannot go into it.`)
      if (!edit.param) return t.after?.includes(v.id) ? m : setTool({ ...t, after: [...(t.after ?? []), v.id] })
      const p = modelTool(t.call)?.params.find((one) => one.name === edit.param)
      need(p && !p.output && !p.missing, 'Connect a variable to one of the inputs of a tool.')
      need(!readsData(p) || holdsData(v.type) || p.type === 'Raster Layer; Constant', `${p.label} takes data, and ${v.label} is a value.`)
      if (inText(p)) {
        need(p.type === 'Raster Calculator Expression', `Choose ${v.label} in the form of ${t.label}.`)
        return setTool({ ...t, values: { ...t.values, [p.name]: `${String(t.values[p.name] ?? '')} "${v.label}"`.trim() } })
      }
      const before = p.multiple ? (t.links[p.name] ?? []).filter((id) => id !== v.id) : []
      const values = without(t.values, p.name)
      return setTool({ ...t, values, links: { ...t.links, [p.name]: [...before, v.id] } })
    } // prettier-ignore
    case 'disconnect': {
      const t = toolAt(edit.to)
      if (!edit.param) return setTool({ ...t, after: t.after?.filter((id) => id !== edit.from) })
      const left = (t.links[edit.param] ?? []).filter((id) => id !== edit.from)
      need(left.length < (t.links[edit.param]?.length ?? 0), `Take ${variableAt(edit.from).label} out in the form of ${t.label}.`)
      const links = without(t.links, edit.param)
      return setTool({ ...t, links: left.length ? { ...links, [edit.param]: left } : links })
    } // prettier-ignore
    case 'remove': {
      const tool = m.tools.find((t) => t.id === edit.id)
      const maker = makerOf(m, edit.id)
      if (maker && !tool) {
        const [param] = Object.entries(maker.outs).find(([, id]) => id === edit.id)!
        need(modelTool(maker.call)?.params.find((p) => p.name === param)?.optional, `${variableAt(edit.id).label} is the result of ${maker.label}. Delete that instead.`)
      } else if (!tool) variableAt(edit.id)
      const gone = new Set([edit.id, ...Object.values(tool?.outs ?? {})])
      const cut = (by: Record<string, string[]>) => Object.fromEntries(Object.entries(by).map(([name, ids]) => [name, ids.filter((id) => !gone.has(id))] as const).filter(([, ids]) => ids.length))
      return {
        variables: m.variables.filter((v) => !gone.has(v.id)),
        tools: m.tools.filter((t) => !gone.has(t.id)).map((t) => ({
          ...t, links: cut(t.links), outs: Object.fromEntries(Object.entries(t.outs).filter(([, id]) => !gone.has(id))), ...(t.after ? { after: t.after.filter((id) => !gone.has(id)) } : {}),
        })),
      }
    } // prettier-ignore
    case 'rename': {
      need(edit.label.trim(), 'Enter a name.')
      need(!edit.label.includes('%'), 'A name cannot hold percent signs.')
      const t = m.tools.find((o) => o.id === edit.id)
      if (t) return setTool({ ...t, label: unlike(m.tools, edit.label, t.id) })
      const v = variableAt(edit.id)
      const label = unlike(m.variables, edit.label, v.id)
      return {
        variables: m.variables.map((o) => (o === v ? { ...v, label } : o.value ? { ...o, value: o.value.split(`%${v.label}%`).join(`%${label}%`) } : o)),
        tools: m.tools.map((o) => eachValue(o, (p, value) => renamedIn(p, value, v.label, label))),
      }
    } // prettier-ignore
    case 'value':
      return setVariable({ ...variableAt(edit.id), value: edit.value })
    case 'display': {
      const v = without(variableAt(edit.id), 'display')
      need(holdsData(v.type), 'Only data can be on the map.')
      return setVariable(edit.on ? { ...v, display: true } : v)
    }
    case 'parameter': {
      const v = without(variableAt(edit.id), 'param')
      return setVariable(edit.on ? { ...v, param: parameterName(v.label, m.variables.filter((o) => o.id !== v.id).flatMap((o) => o.param ?? [])) } : v)
    } // prettier-ignore
    case 'expose': {
      const t = toolAt(edit.id)
      const p = modelTool(t.call)?.params.find((one) => one.name === edit.param)
      need(p && !p.output && !p.missing && !inText(p), 'Choose an input of the tool.')
      need(!t.links[p.name]?.length, `${p.label} is a variable already.`)
      const value = valueText(p, t.values[p.name])
      const beside = Object.keys(t.links).length
      const v: ModelVariableBox = { id: nextId(m), x: Math.max(0, t.x - modelBox.width - gap.x), y: t.y + beside * (modelBox.height + gap.y), label: unlike(m.variables, p.label), type: variableType(p), ...(value ? { value } : {}) }
      const values = without(t.values, p.name)
      return { tools: m.tools.map((o) => (o === t ? { ...t, values, links: { ...t.links, [p.name]: [v.id] } } : o)), variables: [...m.variables, v] }
    } // prettier-ignore
    case 'fill':
      return filled(m, toolAt(edit.id), edit)
    default:
      throw Error('ModelBuilder cannot do that.')
  }
}

/** The model with what a form holds. Layers become variables, as ModelBuilder draws them, and so do outputs. */
function filled(
  m: ModelDraft,
  box: ModelToolBox,
  { values, settings, data = [] }: Extract<ModelEdit, { do: 'fill' }>,
): ModelDraft {
  const tool = modelTool(box.call)
  need(tool, 'This tool is not here.')
  let variables = m.variables
  const t: ModelToolBox = { ...box, values: {}, links: {}, outs: { ...box.outs } }
  let beside = 0
  const after = stepsAfter(m, t.id)
  /** The variable behind a name in the form: one with that label, one that stands for that layer, or a new one. */
  const source = (name: string, type: string) => {
    const by = (v: ModelVariableBox) => { const maker = makerOf(m, v.id); return !maker || !after.has(maker.id) } // prettier-ignore
    const known =
      byLabel({ ...m, variables }, name) ??
      variables.find((v) => v.value === name && holdsData(v.type) && !makerOf(m, v.id))
    need(!known || by(known), `${name} comes from ${t.label}, so it cannot go into it.`)
    if (known) return known
    const v: ModelVariableBox = {
      id: nextId({ ...m, variables }), x: Math.max(0, t.x - modelBox.width - gap.x), y: Math.max(0, t.y + beside * (modelBox.height + gap.y)), label: unlike(variables, name), type, value: name,
    } // prettier-ignore
    beside++
    variables = [...variables, v]
    return v
  }
  for (const p of tool.params) {
    const value = values[p.name]
    if (p.output) {
      const text = typeof value === 'string' ? value.trim() : ''
      const id = t.outs[p.name]
      const was = variables.find((v) => v.id === id)
      if (!text && was && !was.value) continue
      if (!text && was && p.optional) {
        variables = variables.filter((v) => v !== was)
        delete t.outs[p.name]
      } else if (was) {
        // It goes on being called after its data until it is given a name of its own.
        const follows = !was.value || was.label.replace(/ \(\d+\)$/, '') === was.value.replace(/%/g, '')
        variables = variables.map((v) => (v === was ? { ...v, value: text, ...(follows && text ? { label: unlike(variables, text, id) } : {}) } : v))
      } else if (text) {
        const v: ModelVariableBox = { id: nextId({ ...m, variables }), x: t.x + modelBox.width + gap.x, y: t.y + Object.keys(t.outs).length * (modelBox.height + gap.y), label: unlike(variables, text), type: variableType(p), value: text }
        t.outs[p.name] = v.id
        variables = [...variables, v]
      }
      continue
    } // prettier-ignore
    const names = value === undefined ? [] : (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && !!v)
    const constant = p.type === 'Raster Layer; Constant' && names.length === 1 && names[0].trim() !== '' && Number.isFinite(Number(names[0]))
    if (readsData(p) && !constant) {
      if (names.length) t.links[p.name] = [...new Set(names.map((name) => source(name, variableType(p)).id))]
    } else if (box.links[p.name]?.length && names.join(';') === box.links[p.name].map((id) => m.variables.find((v) => v.id === id)?.label).join(';')) t.links[p.name] = box.links[p.name]
    else if (value !== undefined) t.values[p.name] = value
    if (inText(p)) for (const name of layersIn(p, value)) if (data.includes(name) || byLabel({ ...m, variables }, name)) source(name, variableType(p) === 'GPString' ? 'GPRasterLayer' : variableType(p))
  } // prettier-ignore
  // What a model from ArcGIS has besides, the form does not show.
  for (const [name, value] of Object.entries(box.values))
    if (!tool.params.some((p) => p.name === name)) t.values[name] = value
  if (settings && Object.keys(settings).length) t.settings = settings
  else delete t.settings
  // A name that a changed output had is that of the output still, where other tools say it.
  let tools = m.tools.map((o) => (o === box ? t : o))
  for (const v of variables) {
    const was = m.variables.find((o) => o.id === v.id)
    if (was && was.label !== v.label)
      tools = tools.map((o) => (o === t ? o : eachValue(o, (p, value) => renamedIn(p, value, was.label, v.label))))
  }
  // Inputs that only this tool had, and that it has no more, go.
  const next = { variables, tools }
  const used = new Set(modelLines(next).flatMap((l) => [l.from, l.to]))
  const mine = new Set(
    modelLines(m)
      .filter((l) => l.to === box.id && l.kind === 'data')
      .map((l) => l.from),
  )
  return { ...next, variables: variables.filter((v) => used.has(v.id) || !mine.has(v.id) || !!v.param) }
}
