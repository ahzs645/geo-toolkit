import { analysisTools } from './analysis.js'
import { conversionTools } from './conversion.js'
import { generalTools } from './general.js'
import { overlayTools } from './overlay.js'
import { rasterTools } from './raster.js'
import { rasterDataTools } from './raster-data.js'
import { rastersIn } from './calculator.js'
import { readTopoInputs, readWeightedTable } from './tables-in-text.js'
import { systemSettings } from './settings.js'
import { shapeTools } from './shapes.js'
import { drawnTools } from './from-tables.js'
import { surfaceTools } from './surfaces.js'
import { tableTools } from './tables.js'
import { topologyTools } from './topology.js'
import { travelTools } from './travel.js'
import { cellTools } from './cells.js'
import { columnTools } from './columns.js'
import { constructTools } from './construct.js'
import { densityTools } from './density.js'
import { generalizeTools } from './generalize.js'
import { imageTools } from './images.js'
import { patternTools } from './patterns.js'
import { lidarTools } from './lidar.js'
import { waterTools } from './water.js'
import type { Job } from '../engine.js'
import type { MappedField, SystemTool, ToolParameter, ToolValue } from './types.js'

export type * from './types.js'
export { fieldMapFor, type LayerField } from './field-map.js'
export { systemSettings }
export { areaUnits, distanceUnits } from './shared.js'
export { calculatorParts, rastersIn, type CalculatorPart } from './calculator.js'
export * from './tables-in-text.js'
export * from './transformations.js'

const byTitle = (a: SystemTool, b: SystemTool) => a.title.localeCompare(b.title)
/** The common tools of ArcGIS Pro that the stand-in runs, by title: what a form has to ask for each. */
export const systemTools: readonly SystemTool[] = [
  ...analysisTools,
  ...conversionTools,
  ...generalTools,
  ...overlayTools,
  ...rasterTools,
  ...rasterDataTools,
  ...shapeTools,
  ...drawnTools,
  ...surfaceTools,
  ...tableTools,
  ...topologyTools,
  ...travelTools,
  ...cellTools,
  ...densityTools,
  ...patternTools,
  ...constructTools,
  ...columnTools,
  ...waterTools,
  ...imageTools,
  ...generalizeTools,
  ...lidarTools,
].sort(byTitle)
const calls = new Map(systemTools.map((tool) => [tool.call.toLowerCase(), tool]))
/** By the name Python has for it: "analysis.SpatialJoin". 3D Analyst and Spatial Analyst have many tools in common. */
export const systemTool = (call: string) => {
  const name = call.toLowerCase()
  return calls.get(name) ?? calls.get(name.replace(/^ddd\./, 'sa.')) ?? calls.get(name.replace(/^sa\./, 'ddd.'))
}

export type ToolValues = Record<string, ToolValue>
/** What a form holds when the tool opens. */
export const toolDefaults = (tool: SystemTool): ToolValues =>
  Object.fromEntries(tool.params.flatMap((p) => (p.default === undefined ? [] : [[p.name, p.default]])))
/** Whether a parameter counts, as the others are. */
export function applies(p: ToolParameter, values: ToolValues) {
  const value = p.when && values[p.when.name]
  return !p.when || (typeof value === 'string' && p.when.is.includes(value))
}
export const isEmpty = (value: ToolValue | undefined) => value === undefined || value === '' || value.length === 0
export const isRows = (value: ToolValue): value is string[][] => Array.isArray(value) && Array.isArray(value[0])
const isMap = (value: ToolValue): value is MappedField[] =>
  Array.isArray(value) && typeof value[0] === 'object' && !Array.isArray(value[0])
const quoted = (text: string) => (/[;, '"]/.test(text) ? '"' + text.replace(/"/g, "'") + '"' : text)
/** A field map in the text form that ArcGIS keeps and `arcpy` reads. */
export const fieldMapText = (fields: readonly MappedField[]) =>
  fields
    .map(({ name, alias, type, length, rule, separator, sources }) => {
      const head = `${name} "${(alias ?? name).replace(/"/g, "'")}" true true false ${length ?? 0} ${type} 0 0`
      const from = sources.map((s) => `${quoted(s.layer)},${quoted(s.field)},-1,-1`)
      return [head, rule ?? 'First', separator ? quoted(separator) : '#', ...from].join(',')
    })
    .join(';')
/** The value as the tool takes it, or nothing. A check box is its keyword. */
export function sentValue(p: ToolParameter, values: ToolValues): string | string[] | string[][] | null {
  const value = values[p.name]
  if (value === undefined || isEmpty(value) || p.missing || !applies(p, values)) return null
  if (p.keywords) return p.keywords[value === 'true' ? 0 : 1]
  if (isMap(value)) return fieldMapText(value)
  return value as string | string[] | string[][]
}
/** The layers a parameter names inside its text: those of an expression, or of a table kept as text. */
export function layersIn(p: ToolParameter, value: ToolValue | undefined): string[] {
  const column = p.columns?.findIndex((c) => c.type === 'Raster' || c.type === 'Layer') ?? -1
  if (column >= 0 && value && isRows(value)) return [...new Set(value.map((row) => row[column]).filter(Boolean))]
  if (typeof value !== 'string') return []
  if (p.type === 'Raster Calculator Expression') return rastersIn(value)
  if (p.type === 'Weighted Overlay Table') return [...new Set(readWeightedTable(value).rasters.map((r) => r.raster))]
  if (p.type === 'Topo Features') return [...new Set(readTopoInputs(value).map((r) => r.layer))]
  return []
}
/** The files that a tool reads, by the names in its form: `files` of its job needs their text. */
export const filesOf = (tool: SystemTool, values: ToolValues): string[] =>
  tool.params.flatMap((p) => {
    const value = values[p.name]
    return p.type === 'File' && !p.output && !p.missing && typeof value === 'string' && value ? [value] : []
  })
export type ToolSettings = Record<string, string>
/** The parts of a job that run a tool of `systemTools`. The layers and the coordinate system are for the host to add. */
export function toolJob(tool: SystemTool, values: ToolValues, settings: ToolSettings = {}) {
  const params = tool.params.map((p) => ({
    name: p.name,
    type: p.type,
    direction: p.output ? ('Output' as const) : ('Input' as const),
    ...(p.multiple ? { multiple: true } : {}),
    value: sentValue(p, values),
  }))
  const grids = tool.grids || tool.params.some((p) => p.output && p.type === 'Raster Dataset')
  return {
    live: true,
    call: { tool: tool.call, settings },
    params,
    ...(grids ? { grids: true } : {}),
  } satisfies Partial<Job>
}
const python = (text: string) =>
  /\\/.test(text) && !/["\n]/.test(text) && !text.endsWith('\\') ? 'r"' + text + '"' : JSON.stringify(text)
function literal(p: ToolParameter, value: string | string[] | string[][] | null): string {
  if (value === null) return 'None'
  if (isRows(value)) return '[' + value.map((row) => '[' + row.map(python).join(', ') + ']').join(', ') + ']'
  if (p.type === 'Double' || p.type === 'Long')
    return Array.isArray(value) ? '[' + value.join(', ') + ']' : (value as string)
  if (p.type === 'Coordinate System')
    return `arcpy.SpatialReference(${/^\d+$/.test(value as string) ? value : python(value as string)})`
  if (!Array.isArray(value)) return python(value)
  const names = value as string[]
  return names.some((name) => /[\s;'"]/.test(name)) ? '[' + names.map(python).join(', ') + ']' : python(names.join(';'))
}
/** The run as Python, as ArcGIS Pro's "Copy Python Command" writes it. A setting that is not at its default goes round it. */
export function toolPython(tool: SystemTool, values: ToolValues, settings: ToolSettings = {}) {
  // Map algebra gives its raster back, and `save` keeps it. Only the tool's form has a place for it.
  const saved = tool.call.startsWith('sa.')
    ? tool.params.find((p) => p.output && p.type === 'Raster Dataset' && !p.optional)
    : undefined
  const lines = tool.params
    .filter((p) => !p.missing && p !== saved)
    .map((p) => `    ${p.name}=${literal(p, sentValue(p, values))}`)
  const run = `arcpy.${tool.call}(\n${lines.join(',\n')}\n)`
  const call = saved ? `${saved.name} = ${run}\n${saved.name}.save(${literal(saved, sentValue(saved, values))})` : run
  const set = Object.entries(settings).filter(([, value]) => value)
  if (!set.length) return call
  const written = ([name, value]: [string, string]) => {
    const setting = systemSettings.find((s) => s.name === name)
    return name + '=' + (setting ? literal(setting, value) : python(value))
  }
  const inside = call.split('\n').map((line) => '    ' + line)
  return `with arcpy.EnvManager(${set.map(written).join(', ')}):\n${inside.join('\n')}`
}
