/** What a WMTS has ready-made pictures of, for a web map. */
import type { WebTiles } from '../arcgis-project/layers.js'
import { ServiceError } from '../credentials/index.js'
import type { Box } from './boxes.js'
import { withParams } from './pages.js'
import { requestXml, type RequestOptions } from './request.js'
import { plainText } from './wms.js'

export type WmtsLayer = {
  title: string
  name: string
  /** One for each style, the server's own first. */
  styles: { name: string; title: string; legend?: string; tiles: WebTiles }[]
  extent: Box | null
  /** Why a web map can't show it, for one without styles here. */
  problem?: string
}
export type WmtsServer = { title: string; layers: WmtsLayer[] }

const blocks = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}(\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g'))].map(([, attributes = '', inside]) => ({ attributes, inside })) // prettier-ignore
const word = (xml: string, tag: string) => plainText(blocks(xml, tag)[0]?.inside ?? '')
const attribute = (xml: string, name: string) =>
  plainText(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(xml)?.slice(1).find(Boolean) ?? '') // prettier-ignore

/** Under a scale of 1, for one tile of 256 pixels round the world, by the 0.28 mm pixel that the standard goes by. */
const WHOLE_WORLD = 559_082_264.028_717_8
const EDGE = 20_037_508.342_789
type Matrix = { size: number; /** What comes before the number of the zoom in a matrix's name. */ prefix: string; from: number; to: number } // prettier-ignore
/** The zooms that a set of matrices has of the usual web map grid, or none where it is another grid. */
function usualGrid(set: string): Matrix | undefined {
  const system = word(set, 'SupportedCRS')
  if (!/(?:3857|900913|102100)$/.test(system)) return
  let found: Matrix | undefined
  for (const { inside } of blocks(set, 'TileMatrix')) {
    const [, prefix, zoom] = /^(.*?)(\d+)$/.exec(word(inside, 'Identifier')) ?? []
    const size = Number(word(inside, 'TileWidth'))
    const corner = word(inside, 'TopLeftCorner').split(/\s+/).map(Number)
    if (zoom === undefined || !size || corner.length !== 2) return
    const level = Math.log2(WHOLE_WORLD / Number(word(inside, 'ScaleDenominator')))
    // The name must be the zoom of tiles of 256 pixels, or of this size where they are larger.
    const own = level - Math.log2(size / 256)
    if (Math.abs(own - Number(zoom)) > 0.01 || Math.abs(corner[0] + EDGE) > 10 || Math.abs(corner[1] - EDGE) > 10) return // prettier-ignore
    if (found && (found.prefix !== prefix || found.size !== size)) return
    const at = Number(zoom)
    found = { size, prefix, from: Math.min(found?.from ?? at, at), to: Math.max(found?.to ?? at, at) }
  }
  return found
}

export async function browseWmts(url: string, options: RequestOptions = {}): Promise<WmtsServer> {
  const { host, pathname } = new URL(url)
  // Its list is a file on some servers, and an answer on others.
  const listing = /\.xml$/i.test(pathname)
    ? url
    : withParams(url, { service: 'WMTS', version: '1.0.0', request: 'GetCapabilities' })
  const xml = await requestXml(listing, options)
  const contents = blocks(xml, 'Contents')[0]?.inside ?? ''
  const sets = new Map<string, Matrix | undefined>()
  // The sets come after the layers, and a layer only names those that it is in.
  const outside = contents.replace(/<(?:\w+:)?Layer(?:\s[^>]*)?>[\s\S]*?<\/(?:\w+:)?Layer>/g, '')
  for (const { inside } of blocks(outside, 'TileMatrixSet')) sets.set(word(inside, 'Identifier'), usualGrid(inside))
  const operations = blocks(xml, 'Operation').find(({ attributes }) => attribute(attributes, 'name') === 'GetTile')
  const direct = blocks(operations?.inside ?? '', 'Get').find(({ inside }) => /KVP/.test(inside))
  const asked = attribute(direct?.attributes ?? '', 'xlink:href')
  const layers = blocks(contents, 'Layer').flatMap(({ inside }): WmtsLayer[] => {
    // The first name in it can be a style's.
    const own = inside.replace(/<(?:\w+:)?(Style|Dimension|TileMatrixSetLink)(?:\s[^>]*)?>[\s\S]*?<\/(?:\w+:)?\1>/g, '')
    const name = word(own, 'Identifier')
    if (!name) return []
    const corners = ['LowerCorner', 'UpperCorner'].flatMap((corner) => word(blocks(own, 'WGS84BoundingBox')[0]?.inside ?? '', corner).split(/\s+/).map(Number)) // prettier-ignore
    const extent = corners.length === 4 && corners.every(Number.isFinite) ? (corners as Box) : null
    const layer = { name, title: word(own, 'Title') || name, extent }
    const [set, grid] = blocks(inside, 'TileMatrixSetLink').map((link) => word(link.inside, 'TileMatrixSet')).flatMap((id) => (sets.get(id) ? [[id, sets.get(id)!] as const] : []))[0] ?? [] // prettier-ignore
    if (!grid) return [{ ...layer, styles: [], problem: 'Its pictures are not in the grid of a web map.' }]
    const dimensions = Object.fromEntries(blocks(inside, 'Dimension').map((d) => [word(d.inside, 'Identifier'), word(d.inside, 'Default') || word(d.inside, 'Value')])) // prettier-ignore
    const formats = blocks(inside, 'Format').map((format) => plainText(format.inside))
    const format = formats.find((one) => /^image\/(png|webp)/.test(one)) ?? formats.find((one) => /^image\/(jpe?g|gif)/.test(one)) // prettier-ignore
    if (!format) return [{ ...layer, styles: [], problem: 'It has no pictures that a web page can show.' }]
    const addresses = [...inside.matchAll(/<(?:\w+:)?ResourceURL([^>]*)>/g)].map(([, at]) => at).filter((at) => /tile/i.test(attribute(at, 'resourceType'))) // prettier-ignore
    const address = addresses.find((at) => attribute(at, 'format') === format) ?? addresses[0]
    const styles = blocks(inside, 'Style').map((style) => ({ id: word(style.inside, 'Identifier'), first: /true/.test(attribute(style.attributes, 'isDefault')), title: word(style.inside, 'Title'), legend: attribute(/<(?:\w+:)?LegendURL([^>]*)>/.exec(style.inside)?.[1] ?? '', 'xlink:href') })) // prettier-ignore
    if (!styles.length) styles.push({ id: 'default', first: true, title: '', legend: '' })
    styles.sort((a, b) => Number(b.first) - Number(a.first))
    const template = (style: string) => {
      const [z, y, x] = [grid.prefix + '{z}', '{y}', '{x}']
      if (address) {
        const values: Record<string, string> = { style, tilematrixset: set!, tilematrix: z, tilerow: y, tilecol: x }
        for (const [id, value] of Object.entries(dimensions)) values[id.toLowerCase()] = value
        return attribute(address, 'template')
          .replace(/\{(\w+)\}/g, (whole, key: string) => values[key.toLowerCase()] ?? whole)
          .replace(/^http:/, 'https:')
      }
      const base = new URL((asked || url).replace(/^http:/, 'https:'))
      const params = { service: 'WMTS', version: '1.0.0', request: 'GetTile', layer: name, style, format, tilematrixset: set!, ...dimensions } // prettier-ignore
      const said = [...base.searchParams, ...Object.entries(params)].map(([key, value]) => `${key}=${encodeURIComponent(value)}`) // prettier-ignore
      return `${base.origin}${base.pathname}?${said.join('&')}&tilematrix=${encodeURIComponent(grid.prefix)}{z}&tilerow=${y}&tilecol=${x}`
    }
    // It need not have every zoom of the set.
    const limits = blocks(inside, 'TileMatrixLimits').map((limit) => Number(/(\d+)$/.exec(word(limit.inside, 'TileMatrix'))?.[1])).filter(Number.isFinite) // prettier-ignore
    const [from, to] = limits.length ? [Math.min(...limits), Math.max(...limits)] : [grid.from, grid.to]
    const bounds =
      extent && ([extent[0], Math.max(-85.0511, extent[1]), extent[2], Math.min(85.0511, extent[3])] as Box)
    return [
      {
        ...layer,
        styles: styles.map(({ id, title, legend }) => ({
          name: id,
          title: title || id || 'Default',
          ...(/^https:/.test(legend) ? { legend } : {}),
          tiles: { template: template(id), size: grid.size, from, to, ...(bounds ? { bounds } : {}) },
        })),
      },
    ]
  })
  if (!layers.length) throw new ServiceError('unsupported', `${host} lists no WMTS layers here.`, host)
  return { title: word(blocks(xml, 'ServiceIdentification')[0]?.inside ?? '', 'Title') || host, layers }
}
