import type { CodeParam, OwnTool, Parameter } from '../code.js'
import type { MadeTool } from '../make-toolbox.js'
import type { ToolParameter, ToolType } from '../system-tools/index.js'
import type { Derived, ModelTool } from './tools.js'
import { modelTool } from './tools.js'

/*
 * Tools of a toolbox as steps of a model: another model, or a script. A model keeps what the form of such a tool asks for,
 * so that it can be drawn and filled in while the toolbox is not at hand.
 */
const types: readonly (readonly [name: RegExp, input: ToolType, output?: ToolType])[] = [
  [/^(GPFeatureLayer|DEFeatureClass|DEShapeFile|GPFeatureRecordSetLayer)$/i, 'Feature Layer', 'Feature Class'],
  [/^(GPTableView|DETable|DEDbaseTable|GPRecordSet)$/i, 'Table View', 'Table'],
  [/^(GPRasterLayer|DERasterDataset|GPRasterDataLayer|DERasterBand|GPRasterBuilder)$/i, 'Raster Layer', 'Raster Dataset'],
  [/^(GPLasDatasetLayer|DELasDataset)$/i, 'LAS Dataset Layer', 'LAS Dataset'],
  [/^(DEWorkspace|DEFeatureDataset)$/i, 'Workspace'],
  [/^(GPType|GPVariant|DEType|DEDatasetType|GPLayer)$/i, 'Any Value'],
  [/^Field$/i, 'Field'],
  [/^GPSQLExpression$/i, 'SQL Expression'],
  [/^GPBoolean$/i, 'Boolean'],
  [/^GPDouble$/i, 'Double'],
  [/^GPLong$/i, 'Long'],
  [/^GPLinearUnit$/i, 'Linear Unit'],
  [/^GPArealUnit$/i, 'Areal Unit'],
  [/^(GPCoordinateSystem|GPSpatialReference)$/i, 'Coordinate System'],
  [/^GPExtent$/i, 'Extent'],
] // prettier-ignore
/** The control for ArcGIS's names of data types: "GPFeatureLayer|DETable". Those without one are text. */
export function controlFor(type: string, output = false): ToolType {
  const found = [...new Set(type.split('|').flatMap((name) => types.filter(([is]) => is.test(name.trim())))),].map(([, input, out]) => (output ? (out ?? input) : input)) // prettier-ignore
  if (found.length > 1 && found.every((t) => /^(Feature|Table|Raster|LAS)/.test(t)))
    return output ? found[0] : 'Data Element'
  return found[0] === 'Raster Layer' && /GPRasterFormulated/.test(type)
    ? 'Raster Layer; Constant'
    : (found[0] ?? 'String')
}

/** The parameters of a tool as a step of a model has them, from its form and what its code counts. */
export function ownForm(form: readonly Parameter[], code: readonly CodeParam[]): Pick<OwnTool, 'params' | 'gives'> {
  const nameOf = (field?: string) => code.find((p) => p.field === field)?.name
  const params: ToolParameter[] = []
  const gives: Derived[] = []
  for (const p of code) {
    const field = form.find((f) => f.id === p.field)
    if (!field) {
      if (p.output) gives.push({ name: p.name, label: p.name.replace(/_/g, ' '), type: p.type.split('|')[0] })
      continue
    }
    // Data that a model inside it reads. A run finds it, or asks for it.
    if (p.name.startsWith('data:')) continue
    const type = controlFor(p.type, p.output)
    const of = field.depends === undefined ? undefined : nameOf(field.depends)
    const from = of ?? code.find((o) => !o.output && /Layer|Class|Table/.test(o.type))?.name
    params.push({
      name: p.name, label: field.label, type, help: field.help,
      ...(p.output ? { output: true } : {}), ...(field.required ? {} : { optional: true }), ...(p.multiple ? { multiple: true } : {}),
      ...(field.default === undefined ? {} : { default: String(field.default) }),
      ...(field.choices?.length ? { choices: field.choices.map((value) => ({ value, label: value })) } : {}),
      ...(/^(Field|SQL Expression)$/.test(type) && from ? { from: [from] } : {}),
    }) // prettier-ignore
  }
  return { params, gives }
}
/** A tool made here as a step of a model. `path` says where the model finds it: "Mine.atbx\\Near". */
export function ownOfMade(tool: MadeTool, path: string): OwnTool {
  const form = tool.params.filter((p) => p.kind !== 'Derived').map((p): Parameter => ({
    id: p.name, label: p.label, type: 'String', direction: p.direction, required: p.kind === 'Required', help: p.description ?? '',
    ...(p.default === undefined ? {} : { default: p.default }), ...(p.filter?.kind === 'values' ? { choices: p.filter.values } : {}), ...(p.dependency ? { depends: p.dependency } : {}),
  })) // prettier-ignore
  const code = tool.params.map((p): CodeParam => ({
    name: p.name, type: p.types.join('|'), ...(p.direction === 'Output' ? { output: true } : {}), ...(p.multiple ? { multiple: true } : {}), ...(p.kind === 'Derived' ? {} : { field: p.name }),
  })) // prettier-ignore
  const { params, gives } = ownForm(form, code)
  const labelOf = (name: string) => tool.params.find((p) => p.name === name)?.label
  return {
    path, kind: tool.model ? 'ModelTool' : 'ScriptTool', title: tool.label, ...(tool.description ? { about: tool.description } : {}), params, gives: gives!.map((d) => ({ ...d, label: labelOf(d.name) ?? d.label })),
  } // prettier-ignore
}
/** A tool of a toolbox as the tools that ModelBuilder knows are described. */
export const asTool = (call: string, own: OwnTool): ModelTool => ({
  call, title: own.title ?? call, toolbox: own.path.split(/[\\/]/).slice(-2, -1)[0] ?? '', toolset: '', about: own.about ?? '', page: '', params: own.params ?? [], gives: own.gives ?? [], settings: [],
}) // prettier-ignore
/** What a box runs: a system tool, one of ModelBuilder's own, or one of a toolbox. */
export const toolOf = (box: { call: string; own?: OwnTool }): ModelTool | undefined =>
  box.own ? asTool(box.call, box.own) : modelTool(box.call)
