/** Reads rasters from a WCS 2.0, as GeoTIFF files of the area that is wanted. */
import { ServiceError } from '../credentials/index.js'
import type { Box } from './boxes.js'
import { withParams } from './pages.js'
import { requestFile, requestXml, type RequestOptions } from './request.js'
import { plainText } from './wms.js'

export type Coverage = { name: string; title: string; extent: Box | null }
export type WcsServer = { title: string; layers: Coverage[] }
const VERSION = '2.0.1'
const block = (xml: string, tag: string) => new RegExp(`<(?:\\w+:)?${tag}(\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`).exec(xml) // prettier-ignore
const word = (xml: string, tag: string) => plainText(block(xml, tag)?.[2] ?? '')
const numbers = (text: string) => text.split(/\s+/).map(Number)

export async function browseWcs(url: string, options: RequestOptions = {}): Promise<WcsServer> {
  const { host } = new URL(url)
  const xml = await requestXml(withParams(url, { service: 'WCS', version: VERSION, request: 'GetCapabilities' }), options) // prettier-ignore
  const layers = [
    ...xml.matchAll(/<(?:\w+:)?CoverageSummary(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?CoverageSummary>/g),
  ].flatMap(([, part]): Coverage[] => {
    const name = word(part, 'CoverageId')
    const corners = [...numbers(word(part, 'LowerCorner')), ...numbers(word(part, 'UpperCorner'))]
    const extent = block(part, 'WGS84BoundingBox') && corners.length === 4 && corners.every(Number.isFinite) ? (corners as Box) : null // prettier-ignore
    return name ? [{ name, title: word(part, 'Title') || name, extent }] : []
  })
  if (!layers.length) throw new ServiceError('unsupported', `${host} lists no coverages of WCS 2.0 here.`, host)
  return { title: word(block(xml, 'ServiceIdentification')?.[2] ?? '', 'Title') || host, layers }
}

const DEGREES = 'http://www.opengis.net/def/crs/EPSG/0/4326'
/**
 * The cells of a coverage in a box of degrees, as a GeoTIFF. Where the box has more cells than `most` along a side, the
 * server is asked for fewer, larger ones.
 */
export async function readCoverage(
  url: string,
  name: string,
  { box, most = 2000, ...options }: RequestOptions & { box: Box; most?: number },
): Promise<{ file: ArrayBuffer; /** The server was asked for larger cells than it has. */ coarser: boolean }> {
  const { host } = new URL(url)
  const same = { service: 'WCS', version: VERSION, coverageId: name }
  const about = await requestXml(withParams(url, { ...same, request: 'DescribeCoverage' }), options)
  const envelope = block(about, '(?:Envelope|EnvelopeWithTimePeriod)')
  const axes =
    /axisLabels\s*=\s*"([^"]+)"/
      .exec(envelope?.[1] ?? '')?.[1]
      .trim()
      .split(/\s+/) ?? []
  const [low, high] = ['lowerCorner', 'upperCorner'].map((corner) => numbers(word(envelope?.[2] ?? '', corner)))
  const x = axes.findIndex((axis) => /^(x|e|long?|lng|longitude|easting)$/i.test(axis))
  const y = axes.findIndex((axis) => /^(y|n|lat|latitude|northing)$/i.test(axis))
  if (x < 0 || y < 0 || axes.length !== 2)
    throw new ServiceError('unsupported', `${host} has more than a flat raster in this layer, which can’t be read here.`, host) // prettier-ignore
  const degrees = /(?:4326|4269|4617|CRS84)$/.test(/srsName\s*=\s*"([^"]+)"/.exec(envelope![1])?.[1] ?? '')
  // What lies beyond the raster is left out of the question: many servers refuse one that reaches over its edge.
  const [west, south, east, north] = degrees
    ? [Math.max(box[0], low[x]), Math.max(box[1], low[y]), Math.min(box[2], high[x]), Math.min(box[3], high[y])]
    : box
  if (!(west < east && south < north))
    throw new ServiceError('unsupported', 'This layer has nothing in this area. Choose another extent.', host)
  const steps = [...about.matchAll(/<(?:\w+:)?offsetVector[^>]*>([^<]*)</g)].map(([, step]) => Math.hypot(...numbers(step.trim()))) // prettier-ignore
  const cells = degrees && steps.length === 2 ? Math.max((east - west) / steps[0], (north - south) / steps[1]) : 0
  const coarser = cells > most
  const asked = new URL(withParams(url, { ...same, request: 'GetCoverage', format: 'image/tiff' }))
  asked.searchParams.append('subset', `${axes[x]}(${west},${east})`)
  asked.searchParams.append('subset', `${axes[y]}(${south},${north})`)
  if (!degrees) asked.searchParams.set('subsettingCrs', DEGREES)
  if (coarser) asked.searchParams.set('scaleFactor', String(most / cells))
  return { file: await requestFile(asked.href, options), coarser }
}
