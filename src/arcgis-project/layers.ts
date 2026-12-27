import { flag, given, many, number, one, text, type Cim } from './cim.js'
import { transparencyOf } from './colors.js'
import { labelsOf, type ProjectLabelClass } from './labels.js'
import { bookmarksOf, crsOf, extentOf, viewOf, type ProjectBookmark, type ProjectCrs, type ProjectExtent, type ProjectView } from './places.js' // prettier-ignore
import { popupOf, type ProjectPopup } from './popups.js'
import { plainField, rendererOf, scalesOf, type ProjectRenderer } from './renderers.js'
import { extrusionOf, heightsOf, sceneOf, type ProjectExtrusion, type ProjectHeights, type ProjectScene } from './scenes.js' // prettier-ignore
import { sourcesOf, type ProjectJoin, type ProjectSource } from './sources.js'

export type ProjectField = {
  name: string
  alias?: string
  visible: boolean
  readOnly: boolean
  /** How its numbers are shown, where that was set. */
  decimals?: number
  thousands?: boolean
}
/** Pictures of the map from the web, for `{z}/{x}/{y}` or `{bbox-epsg-3857}` in the template. */
export type WebTiles = {
  template: string
  /** Pixels along each side of one. */
  size: number
  /** The levels there are pictures for. */
  from: number
  to: number
  /** `[west, south, east, north]` in degrees, where they lie in a part of the world. */
  bounds?: [number, number, number, number]
  /** Whom the service credits. */
  credit?: string
}
export type ProjectQuery = { name: string; where: string }
/** What a layer and a table have in common. */
type Rows = {
  /** The document it is written in. Legends and views refer to layers by it. */
  id: string
  name: string
  source?: ProjectSource
  joins: ProjectJoin[]
  /** Only the fields whose look was changed may be listed. */
  fields: ProjectField[]
  displayField?: string
  /** The definition queries, and which of them is in use. */
  queries: ProjectQuery[]
  activeQuery?: string
}
export type ProjectTable = Rows
export type ProjectLayer = Rows & {
  /** `tiles` and `service` come from the web, `scene` is only for 3D. */
  kind: 'feature' | 'raster' | 'group' | 'tiles' | 'service' | 'scene' | 'other'
  /** Esri's name for the kind of layer, without `CIM`. */
  type: string
  /** Whether it is part of the map's basemap. */
  basemap: boolean
  visible: boolean
  expanded: boolean
  /** Not drawn when zoomed out past `minScale` or in past `maxScale`. */
  minScale?: number
  maxScale?: number
  /** 0 to 100. */
  transparency: number
  /** Read again from its service every so many minutes. */
  refresh?: number
  /** `Multiply`, `Screen`…, where the layer is blended with those under it. */
  blend?: string
  /** The same for how its features are blended with each other. */
  featureBlend?: string
  selectable: boolean
  editable: boolean
  renderer?: ProjectRenderer
  labels?: { on: boolean; classes: ProjectLabelClass[] }
  /** What a click on a feature shows, where that is not the usual pop-up. */
  popup?: ProjectPopup
  /** For `tiles` and `service`: where its pictures come from, as far as that is known. */
  tiles?: WebTiles
  /** How its features stand in a scene, and what they are made into solids by. */
  heights?: ProjectHeights
  extrusion?: ProjectExtrusion
  /** The layers in a group, from the top. */
  layers?: ProjectLayer[]
}
export type ProjectMap = {
  id: string
  name: string
  kind: 'map' | 'scene' | 'basemap' | 'other'
  crs?: ProjectCrs
  /** The extent that Full Extent goes to, where one was set. */
  extent?: ProjectExtent
  /** What the map's window was looking at when the project was saved. */
  view?: ProjectView
  referenceScale?: number
  labelEngine: 'maplex' | 'standard'
  /** From the top, the basemap last. */
  layers: ProjectLayer[]
  tables: ProjectTable[]
  bookmarks: ProjectBookmark[]
  /** For one of the kind `scene`. */
  scene?: ProjectScene
}

/** Finds another document by the address one has for it. */
export type Lookup = (address: string) => Cim | undefined

const queriesOf = (cim: Cim): Pick<Rows, 'queries' | 'activeQuery'> => {
  const now = text(cim.definitionExpression)
  const queries = many(cim.definitionFilterChoices).flatMap((choice, i): ProjectQuery[] => {
    const where = text(choice.definitionExpression)
    return where ? [{ name: text(choice.name) ?? `Query ${i + 1}`, where }] : []
  })
  if (!now) return { queries }
  const named = queries.find((q) => q.name === text(cim.definitionExpressionName) && q.where === now) ?? queries.find((q) => q.where === now) // prettier-ignore
  if (named) return { queries, activeQuery: named.name }
  let name = text(cim.definitionExpressionName) ?? 'Query 1'
  for (let i = 2; queries.some((q) => q.name === name); i++) name = `Query ${i}`
  return { queries: [...queries, { name, where: now }], activeQuery: name }
}
const fieldsOf = (value: unknown): ProjectField[] =>
  many(value).flatMap((cim): ProjectField[] => {
    const name = text(cim.fieldName)
    const format = one(cim.numberFormat)
    const counted = format?.roundingOption === 'esriRoundNumberOfDecimals'
    return name
      ? [given({ name: plainField(name), alias: text(cim.alias), visible: flag(cim.visible, true), readOnly: flag(cim.readOnly), decimals: counted ? number(format.roundingValue) : undefined, thousands: format && flag(format.useSeparator) })] // prettier-ignore
      : []
  })
const rowsOf = (cim: Cim, table: Cim | undefined, id: string, folder: string): Rows => ({
  id,
  name: text(cim.name) ?? '',
  ...sourcesOf(one(table?.dataConnection), folder),
  fields: fieldsOf(table?.fieldDescriptions),
  ...given({ displayField: text(table?.displayField) && plainField(text(table?.displayField)!) }),
  ...queriesOf(table ?? {}),
})
export const tableOf = (cim: Cim, id: string, folder: string): ProjectTable => rowsOf(cim, cim, id, folder)

const kinds: [RegExp, ProjectLayer['kind']][] = [
  [/^CIM(Feature|Annotation|Dimension|Parcel|SubtypeGroup)Layer$/, 'feature'],
  [/^CIM(Raster|Mosaic|ImageMosaicSub)Layer$/, 'raster'],
  [/^CIMGroupLayer$/, 'group'],
  [/^CIM(TiledService|VectorTile)Layer$/, 'tiles'],
  [/Scene|Elevation|3D|Voxel|Splat|PointCloud|Building|Tin|Las/, 'scene'],
  [/Service|WMS|WMTS|WFS|MapImage|Stream/, 'service'],
]
export function layerOf(id: string, cim: Cim, find: Lookup, folder: string, depth = 0): ProjectLayer {
  const table = one(cim.featureTable)
  const kind = kinds.find(([pattern]) => pattern.test(cim.type ?? ''))?.[1] ?? 'other'
  const inner = kind === 'group' ? layersOf(cim.layers, find, folder, depth + 1) : undefined
  // A raster's connection lies on the layer itself.
  const rows = rowsOf(cim, table ?? given({ dataConnection: cim.dataConnection ?? cim.serviceConnection }), id, folder)
  const [blend, featureBlend] = [cim.blendingMode, cim.featureBlendingMode]
    .map(text)
    .map((mode) => (mode && !/^(Alpha|Normal|None)$/.test(mode) ? mode : undefined))
  const labels = labelsOf(cim.labelClasses)
  return given<ProjectLayer>({
    ...rows,
    kind,
    type: String(cim.type ?? 'unknown').replace(/^CIM/, ''),
    basemap: /^Basemap/.test(text(cim.layerType) ?? ''),
    visible: flag(cim.visibility, true),
    expanded: flag(cim.expanded),
    ...scalesOf(cim),
    transparency: transparencyOf(cim),
    blend,
    featureBlend,
    selectable: flag(cim.selectable, kind === 'feature'),
    editable: flag(table?.editable),
    renderer: rendererOf(one(cim.renderer) ?? one(cim.colorizer)),
    labels: labels.length ? { on: flag(cim.labelVisibility), classes: labels } : undefined,
    popup: kind === 'feature' ? popupOf(cim) : undefined,
    heights: heightsOf(cim),
    extrusion: extrusionOf(cim.extrusion),
    layers: inner,
  })
}
const deepest = 30
export const addressOf = (address: string) => address.replace(/^CIMPATH=/i, '')
export const layersOf = (value: unknown, find: Lookup, folder: string, depth = 0): ProjectLayer[] =>
  !Array.isArray(value) || depth > deepest
    ? []
    : (value as unknown[]).flatMap((item): ProjectLayer[] => {
        const id = typeof item === 'string' ? item : text(one(item)?.uRI)
        const cim = typeof item === 'string' ? find(item) : one(item)
        return cim ? [layerOf(addressOf(id ?? ''), cim, find, folder, depth)] : []
      })
export const tablesOf = (value: unknown, find: Lookup, folder: string): ProjectTable[] =>
  !Array.isArray(value)
    ? []
    : (value as unknown[]).flatMap((item) => {
        const cim = typeof item === 'string' ? find(item) : one(item)
        return cim ? [tableOf(cim, addressOf(typeof item === 'string' ? item : (text(cim.uRI) ?? '')), folder)] : []
      })

export function mapOf(id: string, cim: Cim, find: Lookup, folder: string, view?: ProjectView): ProjectMap {
  const type = text(cim.mapType) ?? 'Map'
  const scene = /Scene/.test(type) || /^Scene/.test(text(cim.defaultViewingMode) ?? '')
  return given<ProjectMap>({
    id,
    name: text(cim.name) ?? 'Map',
    kind: scene ? 'scene' : type === 'Map' ? 'map' : type === 'Basemap' ? 'basemap' : 'other',
    crs: crsOf(one(cim.spatialReference)),
    extent: extentOf(one(cim.customFullExtent)) ?? extentOf(one(cim.defaultExtent)),
    view: view ?? viewOf(one(cim.defaultCamera)),
    referenceScale: number(cim.referenceScale) || undefined,
    labelEngine: one(cim.generalPlacementProperties)?.type === 'CIMStandardGeneralPlacementProperties' ? 'standard' : 'maplex', // prettier-ignore
    layers: layersOf(cim.layers, find, folder),
    tables: tablesOf(cim.standaloneTables, find, folder),
    bookmarks: bookmarksOf(cim.bookmarks),
    // The data of a source lies on the source itself.
    scene: scene ? sceneOf(cim, find, (part, source) => rowsOf(source, given({ dataConnection: source.dataConnection ?? source.serviceConnection }), part, folder)) : undefined, // prettier-ignore
  })
}
