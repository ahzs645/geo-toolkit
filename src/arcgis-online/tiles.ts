/** Layers that come as pictures of the map: tiles made beforehand, and services that draw what they are asked for. */
import { given, many, number, one, text, type Cim } from '../arcgis-project/cim.js'
import type { WebTiles } from '../arcgis-project/layers.js'

const mercator = new Set([3857, 102100, 102113, 900913])
const isMercator = (crs: unknown) => [one(crs)?.latestWkid, one(crs)?.wkid].some((id) => mercator.has(Number(id)))
/** Metres to a pixel at level 0 of the tiles that web maps share. */
const levelZero = 156543.03392804097
const radius = 6378137
export const degreesOf = (x: number, y: number): [lng: number, lat: number] => [
  ((x / radius) * 180) / Math.PI,
  ((2 * Math.atan(Math.exp(y / radius)) - Math.PI / 2) * 180) / Math.PI,
]
/** An extent of a service in degrees, where it is in one of the two systems most are in. */
export function boxOf(extent: unknown): [number, number, number, number] | undefined {
  const json = one(extent)
  const sides = [json?.xmin, json?.ymin, json?.xmax, json?.ymax].map(number)
  if (sides.some((side) => side === undefined)) return
  const [west, south, east, north] = sides as number[]
  if (isMercator(json?.spatialReference)) return [...degreesOf(west, south), ...degreesOf(east, north)]
  return [4326, 4269].includes(Number(one(json?.spatialReference)?.wkid)) ? [west, south, east, north] : undefined
}
/**
 * Esri's own basemaps, imagery and terrain. Their terms ask for an ArcGIS account or a key, whether or not the
 * server does.
 */
export const isEsriBasemap = (url: string) =>
  /^https?:\/\/([\w-]+\.)*(arcgisonline\.com|maptiles\.arcgis\.com|(basemaps|basemaps-api|basemapstyles-api|ibasemaps-api|elevation3?d?|landscape\d*|imagery\d*|wayback)\.arcgis\.com)(\/|$)/i.test(
    url,
  )

/** The address of tiles made beforehand, or why a map can't use them. `about` is what the service says of itself. */
export function tilesOf(url: string, about: Cim, copyright = text(about.copyrightText)): WebTiles | string {
  const info = one(about.tileInfo)
  if (!info) return 'it has no tiles'
  const levels = many(info.lods).map((lod) => ({ level: number(lod.level) ?? 0, resolution: number(lod.resolution) ?? 0 })) // prettier-ignore
  const origin = one(info.origin)
  const usual =
    isMercator(info.spatialReference) &&
    number(info.rows) === number(info.cols) &&
    Math.abs((number(origin?.x) ?? 0) + 20037508.342787) < 1 &&
    levels.every(({ level, resolution }) => Math.abs(resolution / (levelZero / 2 ** level) - 1) < 1e-3)
  if (!usual) return 'its tiles are cut in another way than those of web maps'
  const scales = [number(about.minLOD), number(about.maxLOD)]
  return given<WebTiles>({
    template: `${url}/tile/{z}/{y}/{x}`,
    size: number(info.rows) ?? 256,
    from: scales[0] ?? Math.min(...levels.map((l) => l.level)),
    to: scales[1] ?? Math.max(...levels.map((l) => l.level)),
    bounds: boxOf(about.fullExtent),
    credit: copyright,
  })
}
const asked = (url: string, params: Record<string, string>) =>
  `${url}?${Object.entries(params).map(([name, value]) => `${name}=${/^\{[\w-]+\}$/.test(value) ? value : encodeURIComponent(value)}`).join('&')}` // prettier-ignore
/** A map service that draws each picture when it is asked for. */
export const drawnMap = (url: string, about: Cim, sublayers?: readonly number[]): WebTiles =>
  given<WebTiles>({
    template: asked(url + '/export', { bbox: '{bbox-epsg-3857}', bboxSR: '3857', imageSR: '3857', size: '512,512', format: 'png32', transparent: 'true', f: 'image', ...(sublayers ? { layers: `show:${sublayers.join(',')}` } : {}) }), // prettier-ignore
    size: 512,
    from: 0,
    to: 22,
    bounds: boxOf(about.fullExtent),
    credit: text(about.copyrightText),
  })
/** An image service, drawn the way the layer says or else the way the service does. */
export function drawnImage(url: string, about: Cim, layer: Cim = {}): WebTiles {
  const rule = one(layer.renderingRule)
  const bands = Array.isArray(layer.bandIds) ? (layer.bandIds as unknown[]).map(Number) : []
  const mosaic = one(layer.mosaicRule)
  return given<WebTiles>({
    template: asked(url + '/exportImage', { bbox: '{bbox-epsg-3857}', bboxSR: '3857', imageSR: '3857', size: '512,512', format: 'jpgpng', f: 'image', ...(rule ? { renderingRule: JSON.stringify(rule) } : {}), ...(bands.length ? { bandIds: bands.join(',') } : {}), ...(mosaic ? { mosaicRule: JSON.stringify(mosaic) } : {}) }), // prettier-ignore
    size: 512,
    from: 0,
    to: 22,
    bounds: boxOf(about.fullExtent) ?? boxOf(about.extent),
    credit: text(about.copyrightText),
  })
}
/** A WMS, whose layers a web map names. */
export function drawnWms(json: Cim): WebTiles | string {
  const address = text(json.mapUrl) ?? text(json.url)
  if (!address) return 'it has no address'
  const all = many(json.layers).flatMap((l) => text(l.name) ?? [])
  const shown = Array.isArray(json.visibleLayers) ? (json.visibleLayers as unknown[]).map(String) : all
  if (!shown.length) return 'it names no layers'
  const systems = Array.isArray(json.spatialReferences) ? (json.spatialReferences as unknown[]).map(Number) : []
  if (systems.length && !systems.some((id) => mercator.has(id))) return 'it does not draw in the system of web maps'
  const at = new URL(address.replace(/^http:/, 'https:'))
  const own = Object.fromEntries([...at.searchParams].filter(([name]) => !/^(service|request|version|layers|styles|format|crs|srs|bbox|width|height)$/i.test(name))) // prettier-ignore
  const corners = Array.isArray(json.extent) ? (json.extent as unknown[]).flat().map(Number) : []
  return given<WebTiles>({
    template: asked(at.origin + at.pathname, { ...own, service: 'WMS', request: 'GetMap', version: '1.1.1', layers: shown.join(','), styles: '', format: /png|jpe?g/.test(text(json.format) ?? '') ? 'image/' + /png|jpe?g/.exec(text(json.format)!)![0] : 'image/png', transparent: 'true', srs: 'EPSG:3857', bbox: '{bbox-epsg-3857}', width: '512', height: '512' }), // prettier-ignore
    size: 512,
    from: 0,
    to: 22,
    bounds: corners.length === 4 && corners.every(Number.isFinite) ? (corners as [number, number, number, number]) : undefined, // prettier-ignore
    credit: text(json.copyright),
  })
}
