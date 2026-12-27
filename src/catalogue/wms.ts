/** What a WMS draws: its layers in their groups, the styles each can be drawn in, and the pictures of a map. */
import type { WebTiles } from '../arcgis-project/layers.js'
import { ServiceError } from '../credentials/index.js'
import type { Box } from './boxes.js'
import { withParams } from './pages.js'
import { requestText, requestXml, type RequestOptions } from './request.js'

export type WmsStyle = {
  name: string
  title: string
  /** The address of a picture that explains it. */ legend?: string
}
export type WmsLayer = {
  title: string
  /** What the server calls it. A group that is only a heading has none. */
  name?: string
  /** The first is what the server draws when it is not told. */
  styles: WmsStyle[]
  extent: Box | null
  /** It is not drawn on maps whose scale has a larger number under the line than `max`, or a smaller one than `min`. */
  scale: { min?: number; max?: number }
  layers: WmsLayer[]
}
export type WmsServer = { title: string; layers: WmsLayer[] }

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const plainText = (xml: string) =>
  xml
    .replace(/<!\[CDATA\[([\s\S]*?)]]>/g, '$1')
    .replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) =>
      code ? String.fromCodePoint(Number(code)) : (entities[name] ?? all),
    )
    .trim()
const inside = (xml: string, tag: string) =>
  plainText(new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</`).exec(xml)?.[1] ?? '')

/** Its own words, without those of the layers in it. */
function read(own: string, parent: WmsLayer | undefined): WmsLayer {
  const styles = [...own.matchAll(/<(?:\w+:)?Style>([\s\S]*?)<\/(?:\w+:)?Style>/g)].map(([, style]): WmsStyle => {
    const legend = /<(?:\w+:)?LegendURL[\s\S]*?xlink:href="([^"]+)"/.exec(style)?.[1]
    const name = inside(style, 'Name')
    return { name, title: inside(style, 'Title') || name, ...(legend ? { legend: plainText(legend) } : {}) }
  })
  const head = own.replace(/<(?:\w+:)?(Style|MetadataURL|Attribution)>[\s\S]*?<\/(?:\w+:)?\1>/g, '')
  const sides = ['westBoundLongitude', 'southBoundLatitude', 'eastBoundLongitude', 'northBoundLatitude'].map((side) => inside(head, side)) // prettier-ignore
  const old = /<(?:\w+:)?LatLonBoundingBox([^>]*)>/.exec(head)?.[1]
  const box = sides.every(Boolean)
    ? (sides.map(Number) as Box)
    : old
      ? (['minx', 'miny', 'maxx', 'maxy'].map((side) => Number(new RegExp(`${side}="([^"]+)"`).exec(old)?.[1])) as Box)
      : undefined
  const [min, max] = ['MinScaleDenominator', 'MaxScaleDenominator'].map(
    (side) => Number(inside(head, side)) || undefined,
  )
  const name = inside(head, 'Name')
  return {
    title: inside(head, 'Title') || name,
    ...(name ? { name } : {}),
    // A layer has the styles, the place and the scales of the group it is in, unless it says otherwise.
    styles: [...styles, ...(parent?.styles ?? []).filter((one) => !styles.some((own) => own.name === one.name))],
    extent: box?.every(Number.isFinite) ? box : (parent?.extent ?? null),
    scale: { ...parent?.scale, ...(min ? { min } : {}), ...(max ? { max } : {}) },
    layers: [],
  }
}

export const WMS_VERSIONS = ['1.3.0', '1.1.1'] as const
export type WmsVersion = (typeof WMS_VERSIONS)[number]

export async function browseWms(
  url: string,
  { version = '1.3.0', ...options }: RequestOptions & { version?: WmsVersion } = {},
): Promise<WmsServer> {
  const { host } = new URL(url)
  const xml = await requestXml(withParams(url, { service: 'WMS', version, request: 'GetCapabilities' }), options)
  const top: WmsLayer[] = []
  const open: { from: number; layer?: WmsLayer }[] = []
  const settle = (to: number) => {
    const last = open.at(-1)
    if (!last || last.layer) return
    const parent = open.at(-2)?.layer
    last.layer = read(xml.slice(last.from, to), parent)
    ;(parent?.layers ?? top).push(last.layer)
  }
  // The words of a layer all come before the layers in it.
  for (const tag of xml.matchAll(/<(\/?)(?:\w+:)?Layer(?:\s[^>]*?)?(\/?)>/g)) {
    settle(tag.index)
    if (tag[1]) open.pop()
    else if (!tag[2]) open.push({ from: tag.index + tag[0].length })
  }
  const all = (layers: WmsLayer[]): boolean => layers.some((layer) => layer.name || all(layer.layers))
  if (!all(top)) throw new ServiceError('unsupported', `${host} lists no WMS layers here.`, host)
  const about = /<(?:\w+:)?Service>[\s\S]*?<\/(?:\w+:)?Service>/.exec(xml)?.[0] ?? ''
  return { title: inside(about, 'Title') || host, layers: top }
}

/** Metres to a pixel of 512-pixel tiles at zoom 0, as the number under a scale of 1 by the 0.28 mm pixel that a WMS goes by. */
const WHOLE_WORLD = 40075016.68 / 512 / 0.00028

/**
 * The pictures of one layer for a web map, in one of its styles or else the server's first. They start at the zoom
 * from which the server draws it.
 */
export function wmsTiles(
  url: string,
  layer: Pick<WmsLayer, 'extent'> & Partial<Pick<WmsLayer, 'scale'>> & { name: string },
  style = '',
  version: WmsVersion = '1.1.1',
): WebTiles {
  const at = new URL(url)
  const own = [...at.searchParams].filter(([name]) => !/^(service|request|version)$/i.test(name))
  const params = {
    ...Object.fromEntries(own),
    service: 'WMS',
    version,
    request: 'GetMap',
    layers: layer.name,
    styles: style,
    format: 'image/png',
    transparent: 'true',
    [version === '1.3.0' ? 'crs' : 'srs']: 'EPSG:3857',
    width: '512',
    height: '512',
  }
  const asked = Object.entries(params).map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
  return {
    template: `${at.origin}${at.pathname}?${asked.join('&')}&bbox={bbox-epsg-3857}`,
    size: 512,
    from: layer.scale?.max ? Math.min(22, Math.max(0, Math.ceil(Math.log2(WHOLE_WORLD / layer.scale.max)))) : 0,
    to: 22,
    ...(layer.extent ? { bounds: layer.extent } : {}),
  }
}

/** What a WMS says of a place: the features it drew there, or its own words where it has no better. */
export type WmsInfo = { features: { id: string; properties: Record<string, unknown> }[]; text?: string }
/**
 * Asks a WMS what its picture shows at a place, `template` being that of its tiles. It is asked at the zoom of the map,
 * since a server that draws nothing at a scale says nothing there either.
 */
export async function wmsInfo(
  template: string,
  { lng, lat, zoom, most = 10 }: { lng: number; lat: number; zoom: number; most?: number },
  options: RequestOptions = {},
): Promise<WmsInfo> {
  const at = new URL(template.replace('{bbox-epsg-3857}', '0'))
  const said = (name: string) => [...at.searchParams].find(([key]) => key.toLowerCase() === name)?.[1] ?? ''
  const pixels = 101
  const metre = 40075016.68 / 512 / 2 ** zoom
  const x = (lng * 20037508.34) / 180
  const y = Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * 6378137
  const reach = (pixels * metre) / 2
  const middle = String((pixels - 1) / 2)
  const newer = said('version') === '1.3.0'
  const ask = (format: string) =>
    withParams(at.href, {
      request: 'GetFeatureInfo',
      query_layers: said('layers'),
      info_format: format,
      feature_count: String(most),
      width: String(pixels),
      height: String(pixels),
      bbox: [x - reach, y - reach, x + reach, y + reach].join(','),
      ...(newer ? { i: middle, j: middle } : { x: middle, y: middle }),
    })
  const { signal } = options
  const answer = await requestText(ask('application/json'), options).catch(() => {
    signal?.throwIfAborted()
    return ''
  })
  try {
    const { features = [] } = JSON.parse(answer) as { features?: { id?: string | number; properties?: Record<string, unknown> | null }[] } // prettier-ignore
    return { features: features.map(({ id, properties }, i) => ({ id: String(id ?? i + 1), properties: properties ?? {} })) } // prettier-ignore
  } catch {
    // Not every server can write that; all can write words.
    const text = (await requestText(ask('text/plain'), options)).trim()
    const none = !text || /^(no features were found|search returned no results|GetFeatureInfo results:\s*Layer '[^']*'\s*$)/i.test(text) // prettier-ignore
    return { features: [], ...(none ? {} : { text: plainText(text.replace(/<[^>]*>/g, ' ')) }) }
  }
}
