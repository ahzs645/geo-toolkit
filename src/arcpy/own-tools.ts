import type { CodeParam, Parameter } from './code.js'
import { ownForm } from './model-builder/own.js'
import { apart, type ToolFiles } from './sources.js'
import { isToolbox, stable, toolboxName, type FoundCode, type Toolbox, type ToolForm } from './toolbox.js'

/*
 * Models that run tools of a toolbox: another model, or a script. Each such step gets the code of its tool, so that a run
 * has all it needs.
 */
type Place = { box: Toolbox; path: string }
type Parse = (bytes: Uint8Array, path: string) => Promise<Toolbox>
/** Toolboxes read so far, by the import they are in: several models of one can run the same tools. */
const read = new WeakMap<ToolFiles, Map<string, Promise<Toolbox>>>()
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const last = (path: string) => path.split(/[\\/]/).slice(-1)[0]
const toolIn = (box: Toolbox, name: string) => box.sections.flatMap((s) => s.tools).find((t) => same(t.name, name))
const holdsData = (type: string) => type.split('|').some((one) => /^DE|Layer$|TableView$/.test(one))

export async function linkedTools(
  box: Toolbox,
  path: string,
  files: ToolFiles | undefined,
  parse: Parse,
): Promise<Toolbox> {
  // prettier-ignore
  const done = new Map<ToolForm, Promise<ToolForm>>()
  const boxAt = (at: string) => {
    if (same(at, path)) return Promise.resolve(box)
    if (!files) return Promise.resolve(undefined)
    const known = read.get(files) ?? read.set(files, new Map()).get(files)!
    if (!known.has(at))
      known.set(
        at,
        files.get(at)!().then((bytes) => parse(bytes, at)),
      )
    return known.get(at)!.catch(() => undefined)
  }
  /** Where the tool of a step is. Toolboxes keep each other's place on their author's computer, so the name counts. */
  async function find(from: Place, step: string): Promise<(Place & { tool: ToolForm }) | undefined> {
    const parts = step.split(/[\\/]/).filter(Boolean)
    const name = parts.pop()!
    const file = parts.pop()
    const own = toolIn(from.box, name)
    const inIts = own && { ...from, tool: own }
    if (!file || same(file, last(from.path)) || same(file, toolboxName(from.path))) return inIts
    const near = [...(files?.keys() ?? [])]
      .filter((p) => isToolbox(p) && (same(last(p), file) || same(toolboxName(p), file)))
      .sort((a, b) => Number(same(last(b), file)) - Number(same(last(a), file)) || apart(from.path, a) - apart(from.path, b))
    for (const at of near) {
      const other = await boxAt(at)
      const tool = other && toolIn(other, name)
      if (tool) return { box: other, path: at, tool }
    }
    // A toolbox that was given another name still says its old one.
    return inIts
  } // prettier-ignore
  function linked(at: Place, tool: ToolForm, inside: ToolForm[]): Promise<ToolForm> {
    if (!tool.code?.model?.steps.some((s) => s.own)) return Promise.resolve(tool)
    if (!done.has(tool)) done.set(tool, link(at, tool, [...inside, tool]))
    return done.get(tool)!
  }
  async function link(at: Place, tool: ToolForm, inside: ToolForm[]): Promise<ToolForm> {
    const { model, missing = [], params: signature, ...rest } = tool.code!
    const problems = [...missing]
    const form = [...(tool.params ?? [])]
    const params = [...signature]
    const variables = [...model!.variables]
    const steps: NonNullable<FoundCode['model']>['steps'] = []
    for (const [i, step] of model!.steps.entries()) {
      if (!step.own) {
        steps.push(step)
        continue
      }
      const found = await find(at, step.own.path)
      if (found && inside.includes(found.tool)) problems.push('the step ' + step.label + ', which runs the model it is in')
      const inner = found && !inside.includes(found.tool) ? await linked(found, found.tool, inside) : undefined
      const box = step.own.path.split(/[\\/]/).slice(-2, -1)[0]
      if (!found) problems.push('the tool ' + step.call + (box ? ' of the toolbox ' + box : '') + ', which the step ' + step.label + ' runs')
      if (!inner?.code || !inner.params) {
        if (found && inner) problems.push('how the step ' + step.label + ' runs')
        steps.push(step)
        continue
      }
      const ports = [...step.ports]
      for (const p of inner.code.params) {
        if (ports.some((port) => same(port.name, p.name))) continue
        const field = inner.params.find((f) => f.id === p.field)
        // Data that only its author has is asked for in the form of this model, too.
        if (field && !p.output && (p.name.startsWith('data:') || (field.required && holdsData(p.type)))) {
          const name = 'data:' + i + ':' + p.name.replace(/^data:/, '')
          variables.push({ id: name, label: field.label, type: p.type, param: name })
          ports.push({ name: p.name, ids: [name] })
          asked(form, params, name, field, p)
        } else if (field?.default !== undefined) ports.push({ name: p.name, value: field.default })
      }
      const own = { ...step.own, kind: inner.code.model ? ('ModelTool' as const) : ('ScriptTool' as const), title: inner.title, ...(inner.tip ? { about: inner.tip } : {}), ...ownForm(inner.params, inner.code.params) }
      steps.push({ ...step, call: inner.name, own, ports, tool: { ...inner.code, ...(same(found!.path, at.path) ? {} : { at: found!.path }) } })
    } // prettier-ignore
    // Said once: a step can be there several times.
    const all = [...new Set(problems)]
    return { ...tool, params: form, code: { ...rest, params, model: { ...model!, variables, steps }, ...(all.length ? { missing: all } : {}) } } // prettier-ignore
  }
  const sections = []
  for (const section of box.sections)
    sections.push({
      ...section,
      tools: await Promise.all(section.tools.map((tool) => linked({ box, path }, tool, []))),
    })
  return { ...box, sections }
}
function asked(form: Parameter[], params: CodeParam[], name: string, field: Parameter, p: CodeParam) {
  let id = stable(name)
  for (let n = 2; form.some((f) => f.id === id); n++) id = stable(name) + '-' + n
  const own: Parameter = { ...field, id }
  // What it goes by is in the form of its own tool.
  delete own.depends
  form.push(own)
  params.push({ name, type: p.type, ...(p.multiple ? { multiple: true } : {}), field: id })
}
