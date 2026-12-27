/**
 * Web maps and layers of ArcGIS Online in the terms of `/arcgis-project`, so that whatever opens a map of ArcGIS Pro
 * opens these too. What a layer does not say itself is asked of its item and its service, as ArcGIS does.
 */
import type { ArcgisProject } from '../arcgis-project/project.js'
import { given, many, number, one, text, type Cim } from '../arcgis-project/cim.js'
import type { ProjectField, ProjectLayer, ProjectMap, ProjectTable } from '../arcgis-project/layers.js'
import { crsOf, extentOf, type ProjectBookmark, type ProjectExtent } from '../arcgis-project/places.js'
import { scalesOf } from '../arcgis-project/renderers.js'
import type { ProjectSymbol } from '../arcgis-project/symbols.js'
import type { ProjectSource } from '../arcgis-project/sources.js'
import { fromEsri, type EsriGeometry } from '../catalogue/esri-geometry.js'
import type { LayerAbout } from '../catalogue/layers.js'
import { requestJson, type RequestOptions } from '../catalogue/request.js'
import { ServiceError, isAbort } from '../credentials/index.js'
import { itemOf, readItemData, ARCGIS_ONLINE, type OnlineItem } from './items.js'
import { esriLabels, esriPopup, esriRenderer, pictureAt } from './symbols.js'
import { degreesOf, drawnImage, drawnMap, drawnWms, isEsriBasemap, tilesOf } from './tiles.js'

/** Whom a layer is from. */
export type LayerCredit = Pick<OnlineItem, 'title' | 'owner' | 'credit' | 'terms' | 'page'>
export type OnlineMap = {
  item: OnlineItem
  /** One map, with its layers and tables. */
  project: ArcgisProject
  /** By the ids of its layers and tables, for those with an item of their own. */
  credits: Record<string, LayerCredit>
  /** What the services said of their layers, by address, so that they are not asked again. */
  abouts: ReadonlyMap<string, LayerAbout>
  /** What is left out, by what it belongs to. */
  left: { of: string; what: string[] }[]
}
export type OnlineOptions = RequestOptions & { onProgress?(done: number, total: number): void }

/** The kinds of items that open here. */
export const mapItems = ['Web Map'] as const
export const layerItems = ['Feature Service', 'Map Service', 'Image Service', 'WMS'] as const

/** `count` at a time, so that a map of fifty layers does not ask everything at once. */
function queue(count: number) {
  let free = count
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (free > 0) free--
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}
const https = (url: string) => url.replace(/^http:/, 'https:').replace(/[?#].*$/, '').replace(/\/+$/, '') // prettier-ignore
const layerNumber = /\/(\d+)$/
const why = (error: unknown) =>
  !(error instanceof ServiceError) ? 'its service gives no answer that can be read'
  : error.code === 'sign-in' ? 'it needs a sign-in to ArcGIS'
  : error.code === 'forbidden' ? 'it is not public'
  : error.message // prettier-ignore

type Asked = { abouts: Map<string, Cim>; about: (url: string) => Promise<Cim>; item: (id: string) => Promise<OnlineItem | undefined>; data: (id: string) => Promise<Cim> } // prettier-ignore
function asker(options: OnlineOptions): Asked {
  const turn = queue(8)
  const known = new Map<string, Promise<unknown>>()
  const abouts = new Map<string, Cim>()
  const once = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    if (!known.has(key)) known.set(key, turn(work))
    return known.get(key) as Promise<T>
  }
  const quiet = <U>(or: U) => (error: unknown): U => {
    if (isAbort(error)) throw error
    return or
  } // prettier-ignore
  return {
    abouts,
    about: (url) =>
      once(url, () => requestJson(`${url}?f=json`, options).then((said) => (abouts.set(url, said), said))),
    // An item that can't be read only leaves its layer without a credit.
    item: (id) => once('item' + id, () => requestJson(`${ARCGIS_ONLINE}/sharing/rest/content/items/${encodeURIComponent(id)}?f=json`, options).then(itemOf)).catch(quiet(undefined)), // prettier-ignore
    data: (id) => once('data' + id, () => readItemData(id, options)).catch(quiet({})),
  }
}

const serviceSource = (url: string, holds: ProjectSource['holds']): ProjectSource => {
  const dataset = layerNumber.exec(url)?.[1] ?? '0'
  const workspace = url.replace(layerNumber, '')
  return { kind: 'service', type: /\/MapServer$/i.test(workspace) ? 'MapServer' : 'FeatureServer', workspace, dataset, holds, url: `${workspace}/${dataset}` } // prettier-ignore
}
/** The address of the one layer that a source of the kind `service` reads, where it is one of features or rows. */
export function layerAddress({ kind, url, workspace, dataset }: ProjectSource): string | undefined {
  const at = https(url || workspace)
  if (kind !== 'service' || !/\/(Feature|Map)Server(\/\d+)?$/i.test(at)) return
  if (layerNumber.test(at)) return at
  const id = /^L?(\d+)/.exec(dataset)?.[1]
  return id === undefined ? undefined : `${at}/${id}`
}
const fieldsOf = (value: unknown): ProjectField[] =>
  many(value).flatMap((field): ProjectField[] => {
    const name = text(field.name)
    return name && field.type !== 'esriFieldTypeGeometry' ? [given({ name, alias: text(field.alias), visible: true, readOnly: field.editable === false })] : [] // prettier-ignore
  })
const queryOf = (where: unknown): Pick<ProjectTable, 'queries' | 'activeQuery'> => {
  const said = text(where)?.trim()
  return !said || /^1\s*=\s*1$/.test(said) ? { queries: [] } : { queries: [{ name: 'Query 1', where: said }], activeQuery: 'Query 1' } // prettier-ignore
}
/** `[{ type: 'drop-shadow' }]`, or a list of those by scale, by their names. */
const effectsOf = (value: unknown): string[] =>
  typeof value === 'string' ? [...value.matchAll(/([a-z-]+)\(/g)].map((m) => m[1])
  : many(value).flatMap((e) => (Array.isArray(e.value) ? effectsOf(e.value) : (text(e.type) ?? []))) // prettier-ignore

type Work = { ask: Asked; left: Map<string, Set<string>>; credits: Record<string, LayerCredit>; files: ArcgisProject['files']; step: () => void } // prettier-ignore
const lose = ({ left }: Work, of: string, what: string) => void left.set(of, (left.get(of) ?? new Set()).add(what))

/** Pictures that a symbol only names are looked for beside the layer. */
function withPictures(symbol: ProjectSymbol | undefined, layer: string | undefined) {
  for (const part of symbol?.layers ?? []) if (part.kind === 'picture') part.url = pictureAt(part.url, layer)
}
function rendererFrom(json: Cim | undefined, url: string | undefined, say: (what: string) => void) {
  const { renderer, lost } = esriRenderer(json)
  lost.forEach(say)
  const symbols =
    renderer?.type === 'simple' || renderer?.type === 'unclassed' ? [renderer.symbol]
    : renderer?.type === 'unique' ? [...renderer.groups.flatMap((g) => g.classes.map((c) => c.symbol)), renderer.others?.symbol]
    : renderer?.type === 'breaks' ? [...renderer.classes.map((c) => c.symbol), renderer.background, renderer.others?.symbol]
    : [] // prettier-ignore
  symbols.forEach((symbol) => withPictures(symbol, url))
  return renderer
}

const nameless = 'Layer'
/** A layer with what holds for every kind. */
function base(json: Cim, kind: ProjectLayer['kind'], type: string, title?: string): ProjectLayer {
  const opacity = number(json.opacity)
  return given<ProjectLayer>({
    id: text(json.id) ?? '', name: (text(json.title) ?? title ?? nameless).trim(), kind, type, joins: [], fields: [], queries: [], basemap: false, visible: json.visibility !== false, expanded: false,
    transparency: opacity === undefined ? 0 : Math.round(1000 * (1 - Math.min(1, Math.max(0, opacity)))) / 10, blend: json.blendMode === 'normal' ? undefined : text(json.blendMode), selectable: kind === 'feature', editable: false, ...scalesOf(json),
  }) // prettier-ignore
}
/** What the map says, then what the layer's item says, then what its service says. */
function drawn(layer: ProjectLayer, json: Cim, saved: Cim, about: Cim, url: string | undefined, work: Work) {
  const [own, theirs] = [one(json.layerDefinition) ?? {}, one(saved.layerDefinition) ?? {}]
  const say = (what: string) => lose(work, layer.name, what)
  const drawings = [own, theirs, about].map((from) => one(from.drawingInfo))
  const from = drawings.find((d) => one(d?.renderer))
  const labelled = drawings.find((d) => Array.isArray(d?.labelingInfo))
  const labels = esriLabels(labelled?.labelingInfo)
  const shown = json.showLabels ?? saved.showLabels
  const popup = one(json.popupInfo) ?? one(saved.popupInfo)
  if (number(json.opacity) === undefined) layer.transparency = number(from?.transparency) ?? layer.transparency
  const scales = [own, json, theirs, saved, about].find((s) => number(s.minScale) !== undefined || number(s.maxScale) !== undefined) // prettier-ignore
  delete layer.minScale
  delete layer.maxScale
  Object.assign(layer, scalesOf(scales), queryOf(own.definitionExpression ?? theirs.definitionExpression), given({ fields: fieldsOf(about.fields ?? own.fields), displayField: text(about.displayField), renderer: rendererFrom(one(from?.renderer), url, say), labels: labels.length ? { on: shown === true, classes: labels } : undefined, popup: esriPopup(popup, json.disablePopup !== true) })) // prettier-ignore
  // Every pop-up of a web map has a place for attachments, whether the layer has any or not.
  if (layer.popup && about.hasAttachments !== true) layer.popup.other = layer.popup.other.filter((what) => what !== 'Attachments') // prettier-ignore
  const effects = [...effectsOf(json.effect), ...(one(json.featureEffect) ? ['feature filter'] : [])]
  if (one(json.featureEffect) && !one(one(json.featureEffect)?.filter)) effects.pop()
  if (effects.length) say(`The ${[...new Set(effects)].join(', ')} effect`)
  const reduced = one(own.featureReduction) ?? one(theirs.featureReduction)
  if (reduced && (text(reduced.type) === 'cluster' || text(reduced.type) === 'binning')) say(text(reduced.type) === 'cluster' ? 'Its clusters: every feature is drawn' : 'Its bins: every feature is drawn') // prettier-ignore
  if (url && Number(json.refreshInterval) > 0) layer.refresh = Number(json.refreshInterval)
}
async function creditOf(json: Cim, id: string, work: Work) {
  const item = text(json.itemId) && (await work.ask.item(text(json.itemId)!))
  if (item) work.credits[id] = { title: item.title, owner: item.owner, credit: item.credit, terms: item.terms, page: item.page } // prettier-ignore
}
/** The part of an item's own settings for one layer of its service. */
async function savedOf(json: Cim, id: string, work: Work): Promise<Cim> {
  if (text(json.type) && json.type !== 'Feature Service' && json.itemId === undefined) return {}
  const data = text(json.itemId) ? await work.ask.data(text(json.itemId)!) : {}
  return [...many(data.layers), ...many(data.tables)].find((l) => String(l.id) === id) ?? {}
}

async function featureLayer(json: Cim, work: Work): Promise<ProjectLayer[]> {
  const inline = many(one(json.featureCollection)?.layers)
  if (inline.length) return inline.flatMap((part, i) => collected(json, part, i, inline.length > 1, work))
  const address = text(json.url)
  if (!address) throw new ServiceError('unsupported', 'it has no address', '')
  const url = serviceSource(https(address), 'features').url!
  const about = await work.ask.about(url)
  if (about.type === 'Table') throw new ServiceError('unsupported', 'it is a table', '')
  if (about.type !== undefined && !/^(Feature Layer|Annotation Layer|Oriented Imagery Layer|Catalog Layer)$/.test(String(about.type))) throw new ServiceError('unsupported', `it is a ${String(about.type).toLowerCase()}`, '') // prettier-ignore
  const layer = base(json, 'feature', 'FeatureLayer', text(about.name))
  layer.source = serviceSource(url, 'features')
  const [saved] = await Promise.all([savedOf(json, layer.source.dataset, work), creditOf(json, layer.id, work)])
  drawn(layer, json, saved, about, url, work)
  return [layer]
}
/** Features that lie in the web map itself, as a file beside it. */
function collected(json: Cim, part: Cim, i: number, several: boolean, work: Work): ProjectLayer[] {
  const definition = one(part.layerDefinition) ?? {}
  const set = one(part.featureSet)
  const crs = one(set?.spatialReference) ?? one(one(many(set?.features)[0]?.geometry)?.spatialReference) ?? one(one(definition.extent)?.spatialReference) // prettier-ignore
  const flat = [4326, 4269].includes(Number(crs?.wkid))
  const layer = base({ ...json, id: `${text(json.id) ?? 'layer'}${several ? '_' + i : ''}`, title: several ? `${text(json.title) ?? nameless} - ${text(definition.name) ?? i + 1}` : json.title }, 'feature', 'FeatureLayer', text(definition.name)) // prettier-ignore
  if (!flat && ![3857, 102100, 102113].includes(Number(crs?.latestWkid ?? crs?.wkid))) {
    lose(work, 'Layers', `${layer.name}: its features are in a coordinate system that is not read here`)
    return []
  }
  const move = (c: unknown): unknown => (Array.isArray(c) ? (typeof c[0] === 'number' ? (flat ? c.slice(0, 2) : degreesOf(c[0], c[1] as number)) : c.map(move)) : c) // prettier-ignore
  const features = many(set?.features).flatMap((f) => {
    const shape = fromEsri(f.geometry as EsriGeometry)
    return shape && 'coordinates' in shape ? [{ type: 'Feature', properties: one(f.attributes) ?? {}, geometry: { ...shape, coordinates: move(shape.coordinates) } }] : [] // prettier-ignore
  })
  if (!features.length) return []
  const name = `${layer.id}.geojson`
  work.files.push({ path: name, file: new Blob([JSON.stringify({ type: 'FeatureCollection', features })], { type: 'application/geo+json' }) }) // prettier-ignore
  layer.source = { kind: 'file', type: 'GeoJSON', workspace: '', dataset: layer.id, holds: 'features' }
  drawn(layer, { ...json, ...part, layerDefinition: definition, title: json.title }, {}, {}, undefined, work)
  return [layer]
}

/** A map service that draws its layers itself: those with features become layers of their own. */
async function mapService(json: Cim, work: Work): Promise<ProjectLayer[]> {
  const url = https(text(json.url) ?? '')
  const about = await work.ask.about(url)
  if (about.singleFusedMapCache === true && one(about.tileInfo) && json.layerType !== 'ArcGISMapServiceLayer') return pictures(json, url, tilesOf(url, about), work) // prettier-ignore
  const rows = many(about.layers)
  const held = new Map(many(json.layers).map((l) => [String(l.id), l]))
  const on = Array.isArray(json.visibleLayers) ? new Set((json.visibleLayers as unknown[]).map(String)) : undefined
  const queries = /\b(Query|Data)\b/.test(text(about.capabilities) ?? '')
  const plain = rows.every((r) => many(r.subLayerIds).length || Array.isArray(r.subLayerIds) || /^(Feature|Group) Layer$/.test(text(r.type) ?? 'Feature Layer')) // prettier-ignore
  if (!queries || !rows.length || !plain) return pictures(json, url, isEsriBasemap(url) ? 'its maps need an ArcGIS account' : drawnMap(url, about, on && [...on].map(Number)), work) // prettier-ignore
  const layersIn = async (parent: number): Promise<ProjectLayer[]> => {
    const found = await Promise.all(
      rows
        .filter((r) => (number(r.parentLayerId) ?? -1) === parent)
        .map(async (row): Promise<ProjectLayer[]> => {
          const own = held.get(String(row.id)) ?? {}
          const visibility = on ? on.has(String(row.id)) : row.defaultVisibility !== false
          const given = { ...own, id: `${text(json.id) ?? 'layer'}_${String(row.id)}`, title: own.title ?? row.name, visibility, url: `${url}/${String(row.id)}` } // prettier-ignore
          if (Array.isArray(row.subLayerIds) && row.subLayerIds.length) return [{ ...base({ ...given, visibility: on ? true : visibility }, 'group', 'GroupLayer'), layers: await layersIn(Number(row.id)) }] // prettier-ignore
          return featureLayer(given, work).catch((error: unknown) => refused(error, String(given.title), work))
        }),
    )
    return found.flat()
  }
  const layers = await layersIn(-1)
  const group = base(json, 'group', 'GroupLayer', text(about.mapName))
  await creditOf(json, group.id, work)
  for (const { id } of layers) if (work.credits[group.id]) work.credits[id] ??= work.credits[group.id]
  if (layers.length !== 1) return [{ ...group, layers }]
  const [only] = layers
  return [{ ...only, name: group.name, visible: group.visible && only.visible, transparency: group.transparency || only.transparency }] // prettier-ignore
}
async function pictures(
  json: Cim,
  url: string,
  tiles: ReturnType<typeof tilesOf>,
  work: Work,
): Promise<ProjectLayer[]> {
  const layer = base(json, 'tiles', 'TiledServiceLayer')
  if (isEsriBasemap(url)) tiles = 'its maps need an ArcGIS account'
  if (typeof tiles === 'string') {
    lose(work, 'Layers', `${layer.name}: ${tiles}`)
    return []
  }
  layer.source = { kind: 'service', type: 'Pictures', workspace: url, dataset: '', holds: 'other', url }
  layer.tiles = tiles
  await creditOf(json, layer.id, work)
  const effects = effectsOf(json.effect)
  if (effects.length) lose(work, layer.name, `The ${effects.join(', ')} effect`)
  return [layer]
}
function refused(error: unknown, name: string, work: Work): [] {
  if (isAbort(error)) throw error
  lose(work, 'Layers', `${name}: ${why(error)}`)
  return []
}

const unread: Record<string, string> = {
  VectorTileLayer: 'vector tiles', KML: 'a KML layer', GeoRSS: 'a news feed', StreamLayer: 'a stream of live positions', ArcGISStreamLayer: 'a stream of live positions', SubtypeGroupLayer: 'a layer by subtypes', RouteLayer: 'a route',
  MediaLayer: 'pictures laid on the map', OrientedImageryLayer: 'oriented imagery', WFS: 'a WFS layer', OGCFeatureLayer: 'an OGC API layer', BingMapsAerial: 'Bing Maps', BingMapsRoad: 'Bing Maps', BingMapsHybrid: 'Bing Maps', Voxel: 'a 3D layer',
} // prettier-ignore

/** An item of a map service, which may have tiles or not. */
const mapServiceItem = 'Map Service'

async function layerFrom(json: Cim, work: Work): Promise<ProjectLayer[]> {
  const name = (text(json.title) ?? nameless).trim()
  const kind = text(json.layerType) ?? 'ArcGISFeatureLayer'
  try {
    switch (kind) {
      case 'GroupLayer': {
        const layers = await layersFrom(json.layers, work)
        return layers.length ? [{ ...base(json, 'group', 'GroupLayer'), layers }] : []
      }
      case 'ArcGISFeatureLayer':
        return await featureLayer(json, work)
      case 'ArcGISMapServiceLayer':
      case mapServiceItem:
        return await mapService(json, work)
      case 'ArcGISTiledMapServiceLayer': {
        const url = https(text(json.url) ?? '')
        return await pictures(json, url, isEsriBasemap(url) ? '' : tilesOf(url, await work.ask.about(url)), work)
      }
      case 'ArcGISImageServiceLayer':
      case 'ArcGISTiledImageServiceLayer': {
        const url = https(text(json.url) ?? '')
        if (isEsriBasemap(url)) return await pictures(json, url, '', work)
        const about = await work.ask.about(url)
        const cached = kind === 'ArcGISTiledImageServiceLayer' || (about.singleFusedMapCache === true && !/\bImage\b/.test(text(about.capabilities) ?? '')) // prettier-ignore
        if (cached && !/^(jpg|jpeg|png|png8|png24|png32|mixed|jpgpng)$/i.test(text(one(about.tileInfo)?.format) ?? '')) return await pictures(json, url, 'its tiles hold measurements, not pictures', work) // prettier-ignore
        return await pictures(json, url, cached ? tilesOf(url, about) : drawnImage(url, about, json), work)
      }
      case 'WMS':
        return await pictures(json, text(json.mapUrl) ?? text(json.url) ?? '', drawnWms(json), work)
      case 'WebTiledLayer': {
        const template = (text(json.templateUrl) ?? '').replace(/^http:/, 'https:').replace(/\{level\}/g, '{z}').replace(/\{col\}/g, '{x}').replace(/\{row\}/g, '{y}').replace(/\{subDomain\}/g, String((Array.isArray(json.subDomains) && json.subDomains[0]) || 'a')) // prettier-ignore
        return await pictures(json, template, /\{z\}/.test(template) ? { template, size: 256, from: 0, to: 19, ...given({ credit: text(json.copyright) }) } : 'it has no address', work) // prettier-ignore
      }
      case 'CSV':
        return csvLayer(json, work)
      default:
        lose(work, 'Layers', `${name}: ${unread[kind] ?? `a layer of the kind ${kind}`}`)
        return []
    }
  } catch (error) {
    return refused(error, name, work)
  } finally {
    work.step()
  }
}
function csvLayer(json: Cim, work: Work): ProjectLayer[] {
  const layer = base(json, 'feature', 'FeatureLayer')
  const place = one(json.locationInfo)
  const [x, y] = [text(place?.longitudeFieldName), text(place?.latitudeFieldName)]
  const url = text(json.url)?.replace(/^http:/, 'https:')
  if (!url || !x || !y) {
    lose(work, 'Layers', `${layer.name}: its text file does not say where its points are`)
    return []
  }
  const table: ProjectSource = { kind: 'service', type: 'CSV', workspace: '', dataset: /([^/]+?)(\.\w+)?$/.exec(new URL(url).pathname)?.[1] ?? 'table', holds: 'table', url } // prettier-ignore
  layer.source = { ...table, kind: 'events', holds: 'features', events: { table, x, y, crs: { wkid: 4326 } } }
  drawn(layer, json, {}, {}, undefined, work)
  return [layer]
}
/** Web maps list their layers from the bottom up. */
async function layersFrom(value: unknown, work: Work): Promise<ProjectLayer[]> {
  return (await Promise.all(many(value).map((json) => layerFrom(json, work)))).flat().reverse()
}
async function tableFrom(json: Cim, work: Work): Promise<ProjectTable[]> {
  const name = (text(json.title) ?? 'Table').trim()
  try {
    const url = serviceSource(https(text(json.url) ?? ''), 'table').url!
    const about = await work.ask.about(url)
    const source = serviceSource(url, 'table')
    const id = text(json.id) ?? url
    await creditOf(json, id, work)
    return [{ id, name, source, joins: [], fields: fieldsOf(about.fields), ...queryOf(one(json.layerDefinition)?.definitionExpression), ...given({ displayField: text(about.displayField) }) }] // prettier-ignore
  } catch (error) {
    return refused(error, name, work)
  }
}

const placesOf = (value: unknown): ProjectBookmark[] =>
  many(value).map((mark, i) =>
    given({
      name: text(mark.name) ?? `Bookmark ${i + 1}`,
      extent: extentOf(one(one(mark.viewpoint)?.targetGeometry)) ?? extentOf(one(mark.extent)),
    }),
  )
const counted = (value: unknown): number => many(value).reduce((sum, l) => sum + 1 + (l.layerType === 'GroupLayer' ? counted(l.layers) : 0), 0) // prettier-ignore

/** Reads a web map: its own document (`readItemData`), then what its layers' items and services say. */
export async function readWebMap(item: OnlineItem, data: Cim, options: OnlineOptions = {}): Promise<OnlineMap> {
  if (!Array.isArray(data.operationalLayers) && !one(data.baseMap)) throw new ServiceError('unsupported', 'This item holds no map.', '') // prettier-ignore
  const total = counted(data.operationalLayers)
  let done = 0
  const work: Work = { ask: asker(options), left: new Map(), credits: {}, files: [], step: () => options.onProgress?.(++done, total) } // prettier-ignore
  const [layers, tables] = await Promise.all([
    layersFrom(data.operationalLayers, work),
    Promise.all(many(data.tables).map((json) => tableFrom(json, work))),
  ])
  options.signal?.throwIfAborted()
  const crs = crsOf(one(data.spatialReference)) ?? { wkid: 3857 }
  const start = one(one(data.initialState)?.viewpoint)
  const whole = item.extent && ({ xmin: item.extent[0], ymin: item.extent[1], xmax: item.extent[2], ymax: item.extent[3], crs: { wkid: 4326 } } satisfies ProjectExtent) // prettier-ignore
  const under = many(one(data.baseMap)?.baseMapLayers).map((json): ProjectLayer => ({ ...base(json, 'tiles', 'TiledServiceLayer', text(one(data.baseMap)?.title)), basemap: true })) // prettier-ignore
  const turned = number(start?.rotation) ?? 0
  if (Math.abs(((turned + 180) % 360) - 180) > 0.5) lose(work, 'The map', `It is turned by ${Math.round(turned)}°: north is up here`) // prettier-ignore
  if (one(data.widgets)?.timeSlider) lose(work, 'The map', 'Its time slider')
  const map: ProjectMap = given({
    id: item.id, name: item.title, kind: 'map' as const, crs, extent: extentOf(one(start?.targetGeometry)) ?? whole, labelEngine: 'maplex' as const, layers: [...layers, ...under.reverse()], tables: tables.flat(), bookmarks: placesOf(data.bookmarks),
  }) // prettier-ignore
  return result(item, map, work)
}
const result = (item: OnlineItem, map: ProjectMap, { credits, left, files, ask }: Work): OnlineMap => ({
  item,
  credits,
  abouts: ask.abouts,
  left: [...left].map(([of, what]) => ({ of, what: [...what] })),
  project: { kind: 'map', name: item.title, path: item.id, maps: [map], activeMap: map.id, layouts: [], layers: [], tables: [], items: [], damaged: [], files }, // prettier-ignore
})

/** Reads the layers and tables of a layer item the same way, as a map without a basemap. */
export async function readLayerItem(item: OnlineItem, options: OnlineOptions = {}): Promise<OnlineMap> {
  const url = item.url
  if (!url) throw new ServiceError('unsupported', `This ${item.type} has no address to read it from.`, '')
  const work: Work = { ask: asker(options), left: new Map(), credits: {}, files: [], step: () => undefined }
  const own = { id: 'layer', title: item.title, url, itemId: item.id }
  let layers: ProjectLayer[] = []
  let tables: ProjectTable[] = []
  if (item.type === 'Feature Service') {
    const single = layerNumber.exec(url)
    const about = await work.ask.about(url)
    const [rows, plain] = single ? [about.type === 'Table' ? [] : [about], about.type === 'Table' ? [about] : []] : [many(about.layers), many(about.tables)] // prettier-ignore
    const service = url.replace(layerNumber, '')
    const at = (row: Cim) => ({ id: `layer_${String(row.id)}`, title: rows.length + plain.length > 1 ? row.name : (row.name ?? item.title), itemId: item.id, url: `${service}/${String(row.id)}` }) // prettier-ignore
    const groups = new Set(rows.filter((r) => r.type === 'Group Layer' || (Array.isArray(r.subLayerIds) && r.subLayerIds.length)).map((r) => r.id)) // prettier-ignore
    const found = await Promise.all(rows.filter((r) => !groups.has(r.id)).map((row) => layerFrom({ ...at(row), layerType: 'ArcGISFeatureLayer', visibility: row.defaultVisibility !== false, showLabels: undefined }, work))) // prettier-ignore
    layers = found.flat()
    tables = (await Promise.all(plain.map((row) => tableFrom(at(row), work)))).flat()
  } else if (item.type === 'Map Service') {
    layers = await layerFrom({ ...own, layerType: layerNumber.test(url) ? 'ArcGISFeatureLayer' : mapServiceItem }, work) // prettier-ignore
  } else if (item.type === 'Image Service')
    layers = await layerFrom({ ...own, layerType: 'ArcGISImageServiceLayer' }, work) // prettier-ignore
  else if (item.type === 'WMS')
    layers = await layerFrom({ ...(await work.ask.data(item.id)), ...own, layerType: 'WMS' }, work) // prettier-ignore
  else throw new ServiceError('unsupported', `A ${item.type} is not a map or a layer that opens here.`, '')
  options.signal?.throwIfAborted()
  const extent = item.extent && { xmin: item.extent[0], ymin: item.extent[1], xmax: item.extent[2], ymax: item.extent[3], crs: { wkid: 4326 } } // prettier-ignore
  const map: ProjectMap = given({ id: item.id, name: item.title, kind: 'map' as const, crs: { wkid: 3857 }, extent, labelEngine: 'maplex' as const, layers, tables, bookmarks: [] }) // prettier-ignore
  return result(item, map, work)
}
