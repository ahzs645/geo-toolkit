import type { Parameter, ToolCode, ToolModel } from '../code.js'
import { madeToolProblem, type MadeParameter, type MadeTool } from '../make-toolbox.js'
import { parameterTypes } from '../parameter-types.js'
import type { ModelDraft } from './draft.js'
import { modelFromCode, modelParameters } from './file.js'

/** A tool that `readToolbox` read: how it runs, and its form. */
type Read = { code: ToolCode; params: readonly Parameter[] }
export type ModelCopy = {
  draft: ModelDraft
  /** The tools that it runs, and those that they run. The paths in the drafts are their names. */
  tools: MadeTool[]
  /** Those that could not be copied, by their names. */
  left: string[]
}
const known = new Set(parameterTypes.map((t) => t.type))

/**
 * A model of a toolbox to change, with the models and scripts that it runs as tools of their own. `scriptOf` gives the text
 * of a script tool, or nothing where it cannot do without other files.
 */
export function copyModel(
  tool: Read,
  scriptOf: (code: ToolCode) => Pick<MadeTool, 'script' | 'validation'> | undefined,
): ModelCopy {
  const tools: MadeTool[] = []
  const left = new Set<string>()
  const names = new Map<string, string>()
  const drawn = ({ code, params }: Read): ModelDraft => {
    const defaults = Object.fromEntries(params.map((p) => [p.id, p.default === undefined ? undefined : String(p.default)])) // prettier-ignore
    const draft = modelFromCode(code.model!, code.params, defaults)
    const steps = code.model!.steps.filter((s) => s.own)
    return {
      ...draft,
      tools: draft.tools.map((t) => {
        const step = t.own && steps.find((s) => s.label === t.label && s.call === t.call)
        const name = step && copied(step)
        return name ? { ...t, call: name, own: { ...t.own!, path: name } } : t
      }),
    }
  }
  function copied(step: ToolModel['steps'][number]): string | undefined {
    const { own, tool: code, call } = step
    // Two toolboxes can have a tool of one name.
    const key = JSON.stringify(code ?? [own!.path])
    if (names.has(key)) return names.get(key)
    if (!code) {
      left.add(call)
      return undefined
    }
    let name = call.replace(/\W|_/g, '')
    for (let n = 2; tools.some((t) => t.name === name); n++) name = call.replace(/\W|_/g, '') + n
    const text = code.model ? { script: '', validation: '' } : scriptOf(code)
    const about = { name, label: own!.title ?? call, description: own!.about ?? '' }
    const model = code.model && drawn({ code, params: formOf(code, own!.params ?? []) })
    const made = text && { ...about, ...text, params: model ? modelParameters(model, []) : madeParameters(step), ...(model ? { model } : {}) } // prettier-ignore
    if (!made || madeToolProblem(made)) {
      left.add(call)
      return undefined
    }
    names.set(key, name)
    tools.push(made)
    return name
  }
  return { draft: drawn(tool), tools, left: [...left] }
}
type OwnParameters = NonNullable<NonNullable<ToolModel['steps'][number]['own']>['params']>
/** Only what a draft reads of a form: the values it starts with. */
const formOf = (code: ToolCode, params: OwnParameters) =>
  code.params.flatMap((c) => {
    const p = c.field === undefined ? undefined : params.find((o) => o.name === c.name)
    return p ? [{ id: c.field, label: p.label, type: 'String', help: p.help, default: p.default } as Parameter] : []
  })
function madeParameters({ own, tool }: ToolModel['steps'][number]): MadeParameter[] {
  return tool!.params.map((p): MadeParameter => {
    const shown = own!.params?.find((o) => o.name === p.name)
    const types = p.type.split('|').filter((type) => known.has(type))
    return {
      label: shown?.label ?? p.name, name: p.name, types: types.length ? types : ['GPString'], ...(p.multiple ? { multiple: true } : {}),
      kind: !shown ? 'Derived' : shown.optional ? 'Optional' : 'Required', direction: p.output ? 'Output' : 'Input',
      ...(shown?.help ? { description: shown.help } : {}), ...(shown?.default ? { default: String(shown.default) } : {}),
      ...(shown?.choices ? { filter: { kind: 'values', values: shown.choices.map((c) => c.value) } } : {}), ...(shown?.from ? { dependency: shown.from[0] } : {}),
    } // prettier-ignore
  })
}
