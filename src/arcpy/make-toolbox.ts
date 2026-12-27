import JSZip from 'jszip'
import type { ModelDraft } from './model-builder/draft.js'
import { modelFile } from './model-builder/file.js'
import { parameterTypes } from './parameter-types.js'

/*
 * Toolboxes made here, as ArcGIS Pro's own dialogs make them, and the `.atbx` file of one. The file's parts and names are
 * those of toolboxes that ArcGIS Pro 3 saved.
 */
/** The filter of a parameter: what its box offers or takes. */
export type MadeFilter =
  | { kind: 'values'; values: string[] }
  | { kind: 'shapes'; shapes: string[] }
  | { kind: 'fields'; types: string[] }
  | { kind: 'files'; endings: string[] }
  | { kind: 'workspaces'; types: string[] }
export type MadeParameter = {
  label: string
  /** The name in Python: letters, digits and underscores. */
  name: string
  /** ArcGIS's names of the data types it takes, such as GPFeatureLayer. */
  types: string[]
  multiple?: boolean
  kind: 'Required' | 'Optional' | 'Derived'
  direction: 'Input' | 'Output'
  description?: string
  category?: string
  filter?: MadeFilter
  /** The name of the parameter it goes by. */
  dependency?: string
  default?: string
}
export type MadeTool = {
  /** Letters and digits, starting with a letter. */
  name: string
  label: string
  description: string
  params: MadeParameter[]
  script: string
  validation: string
  /** The steps of a tool that is a model. It has no script then, and `modelParameters` gives its parameters. */
  model?: ModelDraft
}
export type MadeToolbox = { name: string; alias: string; tools: MadeTool[] }

/** A script to start from: a function for the work, and the part that hands it the parameters. */
export const newScript = `"""
What this tool does.

arcpy.GetParameter() and arcpy.GetParameterAsText() read the parameters, counted from 0.
arcpy.SetParameter() and arcpy.SetParameterAsText() fill in derived ones.
"""
import arcpy


def script_tool(param0, param1):
    """The work of the tool"""

    return


if __name__ == "__main__":

    param0 = arcpy.GetParameterAsText(0)
    param1 = arcpy.GetParameterAsText(1)

    script_tool(param0, param1)
    arcpy.SetParameterAsText(2, "Result")
`
export const newValidation = `class ToolValidator:
    # What the tool's parameters are like, and what is said about them.

    def __init__(self):
        self.params = arcpy.GetParameterInfo()

    def initializeParameters(self):
        # When the tool opens.
        return

    def updateParameters(self):
        # When a value was changed, before ArcGIS checks the values.
        return

    def updateMessages(self):
        # After ArcGIS checked the values.
        return
`

export const toolNameProblem = (name: string) =>
  /^[A-Za-z][A-Za-z0-9]*$/.test(name) ? undefined : 'A name starts with a letter and has only letters and numbers.'
/** Why a tool cannot be kept as it is, or nothing. */
export function madeToolProblem(tool: MadeTool): string | undefined {
  const wrong = toolNameProblem(tool.name)
  if (wrong) return 'Name: ' + wrong
  if (!tool.label.trim()) return 'Label: enter what the tool is called.'
  const seen = new Set<string>()
  for (const p of tool.params) {
    const about = 'Parameter ' + (p.label || p.name || seen.size + 1) + ': '
    if (!p.label.trim()) return about + 'enter a label.'
    if (!/^[\p{L}_][\p{L}\p{N}_]*$/u.test(p.name))
      return about + 'a name has only letters, numbers and underscores, and does not start with a number.'
    if (seen.has(p.name.toLowerCase())) return about + 'another parameter has the name ' + p.name + '.'
    if (!p.types.length || p.types.some((type) => !parameterTypes.some((known) => known.type === type)))
      return about + 'choose a data type.'
    if (p.dependency && (p.dependency === p.name || !tool.params.some((o) => o.name === p.dependency)))
      return about + 'the parameter it depends on is not in the tool.'
    seen.add(p.name.toLowerCase())
  }
  return undefined
}

function domainOf({ filter, name, types }: MadeParameter, words: Record<string, string>) {
  if (!filter) return undefined
  if (filter.kind === 'values') {
    const text = types[0] === 'GPString'
    return {
      type: 'GPCodedValueDomain',
      items: filter.values.map((value) => {
        if (!text) return { type: types[0], value, code: value }
        words[`${name}.domain.${value}`] = value
        return { value, code: `$rc:${name}.domain.${value}` }
      }),
    }
  }
  if (filter.kind === 'shapes') return { type: 'GPFeatureClassDomain', geometrytype: filter.shapes }
  if (filter.kind === 'fields') return { type: 'GPFieldDomain', fieldtype: filter.types }
  if (filter.kind === 'files') return { type: 'GPFileDomain', filetypes: filter.endings }
  return { type: 'GPWorkspaceDomain', workspacetype: filter.types }
}
function parameterOf(p: MadeParameter, words: Record<string, string>, categories: string[]) {
  words[p.name + '.title'] = p.label
  if (p.description) words[p.name + '.descr'] = p.description
  if (p.category && !categories.includes(p.category)) {
    categories.push(p.category)
    words['params.category' + categories.length] = p.category
  }
  const parts = p.types.map((type) => ({ type }))
  const one = parts.length > 1 ? { type: 'GPComposite', datatypes: parts } : parts[0]
  const domain = domainOf(p, words)
  const derived = p.kind === 'Derived'
  return {
    displayname: `$rc:${p.name}.title`,
    ...(p.description ? { description: `$rc:${p.name}.descr` } : {}),
    datatype: p.multiple ? { type: 'GPMultiValue', datatype: one } : one,
    ...(p.kind === 'Required' ? {} : { type: p.kind.toLowerCase() }),
    ...(p.direction === 'Output' || derived ? { direction: 'out' } : {}),
    ...(p.default ? { value: p.default } : {}),
    ...(p.dependency ? { depends: [p.dependency] } : {}),
    ...(domain ? { domain } : {}),
    ...(p.direction === 'Output' && !derived && p.types[0] === 'DEFeatureClass'
      ? { schema: { type: 'GPFeatureSchema', generateoutputcatalogpath: 'true' } }
      : {}),
    ...(p.category ? { category: '$rc:params.category' + (categories.indexOf(p.category) + 1) } : {}),
  }
}
const json = (value: unknown) => JSON.stringify(value, null, 4)
/** The `.atbx` file of a toolbox. `made` is the time its tools are marked with. */
export async function writeToolbox({ name, alias, tools }: MadeToolbox, made = new Date()): Promise<Uint8Array> {
  const zip = new JSZip()
  const title = { title: name }
  zip.file(
    'toolbox.content',
    json({
      version: '1.0',
      alias,
      displayname: '$rc:title',
      toolsets: { '<root>': { tools: tools.map((tool) => tool.name) } },
    }),
  )
  zip.file('toolbox.content.rc', json({ map: title }))
  for (const tool of tools) {
    const wrong = madeToolProblem(tool)
    if (wrong) throw Error(`${tool.label || tool.name}: ${wrong}`)
    const folder = tool.name + '.tool/'
    const words: Record<string, string> = { title: tool.label }
    if (tool.description) words.descr = tool.description
    const categories: string[] = []
    const params = Object.fromEntries(tool.params.map((p) => [p.name, parameterOf(p, words, categories)]))
    zip.file(
      folder + 'tool.content',
      json({
        type: tool.model ? 'ModelTool' : 'ScriptTool',
        displayname: '$rc:title',
        ...(tool.description ? { description: '$rc:descr' } : {}),
        app_ver: '13.4',
        product: '100',
        updated: made.toISOString().slice(0, 19).replace('T', ' '),
        params,
      }),
    )
    if (tool.model) {
      const { model, words: labels } = modelFile(tool.model, made, name)
      Object.assign(words, labels)
      zip.file(folder + 'tool.model', json(model))
    } else {
      zip.file(folder + 'tool.script.execute.py', tool.script)
      zip.file(folder + 'tool.script.validate.py', tool.validation)
    }
    zip.file(folder + 'tool.content.rc', json({ map: words }))
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
