import type { SystemTool, ToolParameter } from '../system-tools/types.js'
import { param } from '../system-tools/shared.js'

/**
 * A raster function is declared like a tool, without an output: `functions.Name` is one of the stand-in's own, `sa.Name`
 * the Spatial Analyst tool of that name. Its toolset is its heading in ArcGIS Pro's pane.
 */
export type RasterFunction = SystemTool
const help = 'https://doc.esri.com/en/arcgis-pro/latest/help/analysis/raster-functions/'
export const fn = (
  call: string,
  title: string,
  category: string,
  about: string,
  params: ToolParameter[],
  page = title.toLowerCase().replace(/ /g, '-') + '-function',
): RasterFunction => ({
  call: call.includes('.') ? call : 'functions.' + call,
  title,
  toolbox: 'Raster Functions',
  toolset: category,
  about,
  page: `${help}${page}.html`,
  params,
  settings: [],
})
type More = Partial<ToolParameter>
export const raster = (help = 'The raster to work on.', more: More = {}) =>
  param(more.name ?? 'raster', 'Raster', 'Raster Layer', help, more)
export const number = (name: string, label: string, help: string, start?: number, more: More = {}) =>
  param(name, label, 'Double', help, {
    ...(start === undefined ? {} : { default: String(start), optional: true }),
    ...more,
  })
export const whole = (name: string, label: string, help: string, start: number, more: More = {}) =>
  param(name, label, 'Long', help, { default: String(start), optional: true, ...more })
export const box = (name: string, label: string, help: string, more: More = {}) =>
  param(name, label, 'Boolean', help, { default: 'false', optional: true, ...more })
