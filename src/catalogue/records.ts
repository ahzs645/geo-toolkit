/**
 * The BC Data Catalogue's records: what each holds, under which licence, who may see and download it, and the
 * ways to get at it, best first. Read from the public CKAN API, which any page may call.
 *
 * The catalogue never lists WFS; it is worked out from a record's WMS address, which names the same warehouse
 * object. Whether a layer may be loaded follows the record's own audience, not what a server happens to answer:
 * some layers marked "Not downloadable" can still be read, and are left alone here.
 */
import { requestJson, type RequestOptions } from './request.js'

export const BC_CATALOGUE = 'https://catalogue.data.gov.bc.ca'

export const WFS_VERSIONS = ['2.0.0', '1.1.0', '1.0.0'] as const
export type WfsVersion = (typeof WFS_VERSIONS)[number]
/** Somewhere vector features can be read from. */
export type LayerSource =
  /** `version` is one a server is to be asked in where it does not know the newest. */
  | { kind: 'wfs'; url: string; typeName: string; version?: WfsVersion }
  /** A collection of features of a server with the OGC's newer interface, whose address ends before `/collections`. */
  | { kind: 'ogcapi'; url: string; collection: string }
  /** A service, one of its layers, or the ArcGIS Online item that describes it. */
  | { kind: 'arcgis'; url: string }

export type CatalogueResource = {
  id: string
  title: string
  /** The catalogue's own word: `wms`, `fgdb`, `arcgis_rest`, `multiple`… */
  format: string
  /**
   * `service`: loads onto a map. `file`: a direct download. `order`: made on request and sent by email.
   * `page`: an application, document or picture service, for reading. `restricted`: not open to everyone.
   */
  use: 'service' | 'file' | 'order' | 'page' | 'restricted'
  url: string | null
  /** The warehouse table, e.g. `WHSE_BASEMAPPING.EXAMPLE_SP`. */
  objectName: string | null
  /** For `service`, and for `restricted` where a service exists for those allowed to see it. */
  source: LayerSource | null
}

export type RecordAccess =
  /** At least one layer can be loaded by anyone. */
  | 'open'
  /** Only as files, downloaded or ordered. */
  | 'files'
  | 'order-only'
  /** The catalogue names who may see or download it, and it is not everyone. */
  | 'restricted'
  /** It can be looked at but not taken away, whoever asks. */
  | 'not-downloadable'
  /** Applications and documents only. */
  | 'no-data'

export type CatalogueRecord = {
  id: string
  /** The short name in the record's address. */
  name: string
  title: string
  description: string
  url: string
  organization: string | null
  licence: { title: string; url: string | null }
  /** The catalogue's own words, e.g. `Public`, `Government`, `Not downloadable`. */
  audience: { view: string; download: string; security: string }
  access: RecordAccess
  /** Says in a sentence what `access` means for this record. */
  accessNote: string
  /** ISO dates. */
  published: string | null
  modified: string | null
  resources: CatalogueResource[]
}

type Raw = Record<string, unknown>
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const day = (value: unknown) => /^\d{4}-\d{2}-\d{2}/.exec(text(value))?.[0] ?? null
/** Only web addresses: a record's text is other people's, and ends up in links. */
const link = (value: unknown) => {
  try {
    const url = new URL(text(value))
    return /^https?:$/.test(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

const FILES = new Set([
  'fgdb',
  'shp',
  'gpkg',
  'geojson',
  'json',
  'csv',
  'xlsx',
  'xls',
  'zip',
  'gdb',
  'geotiff',
  'txt',
  'tsv',
])
const ORDER = ['service', 'file', 'order', 'restricted', 'page']

/** The WFS beside a WMS on DataBC's map server. */
function wfsBeside(address: string): LayerSource | null {
  const match = /^https:\/\/openmaps\.gov\.bc\.ca\/geo\/pub\/([A-Za-z0-9_.]+)\/(?:ows|wms|wfs)\b/i.exec(address)
  return match
    ? { kind: 'wfs', url: `https://openmaps.gov.bc.ca/geo/pub/${match[1]}/wfs`, typeName: 'pub:' + match[1] }
    : null
}
function arcgisSource(address: string): LayerSource | null {
  const url = new URL(address)
  if (url.protocol !== 'https:') return null
  if (/\/rest\/services\/.+\/(FeatureServer|MapServer)(\/\d+)?\/?$/i.test(url.pathname))
    return { kind: 'arcgis', url: url.origin + url.pathname.replace(/\/$/, '') }
  const item = url.searchParams.get('id')
  return /\/home\/item\.html$/.test(url.pathname) && item && /^[0-9a-f]{32}$/i.test(item)
    ? { kind: 'arcgis', url: `${url.origin}/home/item.html?id=${item}` }
    : null
}

function resourceOf(raw: Raw, audience: CatalogueRecord['audience']): CatalogueResource {
  const open = audience.view === 'Public' && audience.download === 'Public'
  // "NA": what the record offers is an application, so its services are parts of one.
  const none = audience.download === 'NA'
  const format = text(raw.format).toLowerCase()
  const url = link(raw.url)
  const source = url && format === 'wms' ? wfsBeside(url) : url && format === 'arcgis_rest' ? arcgisSource(url) : null
  const type = text(raw.bcdc_type)
  let use: CatalogueResource['use'] = 'page'
  if (none) use = 'page'
  else if (source) use = open ? 'service' : 'restricted'
  else if (type !== 'document' && type !== 'application') {
    // A warehouse table without an address is made into a file on request.
    if (format === 'multiple' || format === 'oracle_sde') use = open && format === 'multiple' ? 'order' : 'restricted'
    else if (FILES.has(format)) use = open ? 'file' : 'restricted'
  }
  return {
    id: text(raw.id),
    title: text(raw.name) || format,
    format,
    use,
    url,
    objectName: text(raw.object_name) || null,
    source,
  }
}

function accessOf(audience: CatalogueRecord['audience'], resources: CatalogueResource[]): [RecordAccess, string] {
  if (audience.view !== 'Public')
    return ['restricted', `Only ${audience.view} can view this data. It needs a sign-in the catalogue’s owner grants.`]
  if (/^not downloadable$/i.test(audience.download))
    return [
      'not-downloadable',
      'Marked “Not downloadable”: it can be viewed in the catalogue’s own maps, but not added here.',
    ]
  if (audience.download !== 'Public' && audience.download !== 'NA')
    return ['restricted', `Anyone can view this data, but only ${audience.download} can download it.`]
  const has = (use: CatalogueResource['use']) => resources.some((resource) => resource.use === use)
  if (has('service')) return ['open', 'Anyone can view and download this data.']
  if (has('file')) return ['files', 'Not served as a layer. Download the file, then add it from your computer.']
  if (has('order')) return ['order-only', 'By order only: the catalogue prepares the file and emails a link to it.']
  return ['no-data', 'This record links to pages or applications, with no layer to add.']
}

/** A record as the catalogue's API gives it, in this package's terms. */
export function readRecord(raw: Raw): CatalogueRecord {
  const audience = {
    view: text(raw.view_audience) || 'Not stated',
    download: text(raw.download_audience) || 'Not stated',
    security: text(raw.security_class) || 'Not stated',
  }
  const resources = (Array.isArray(raw.resources) ? (raw.resources as Raw[]) : [])
    .map((resource) => resourceOf(resource, audience))
    // The WFS is the warehouse's own table, so it goes before a copy of it on ArcGIS.
    .sort(
      (a, b) =>
        ORDER.indexOf(a.use) - ORDER.indexOf(b.use) ||
        Number(b.source?.kind === 'wfs') - Number(a.source?.kind === 'wfs'),
    )
  const [access, accessNote] = accessOf(audience, resources)
  const name = text(raw.name)
  return {
    id: text(raw.id),
    name,
    title: text(raw.title) || name,
    description: text(raw.notes),
    url: `${BC_CATALOGUE}/dataset/${encodeURIComponent(name || text(raw.id))}`,
    organization: text((raw.organization as Raw | null)?.title) || null,
    licence: { title: text(raw.license_title) || 'Not stated', url: link(raw.license_url) },
    audience,
    access,
    accessNote,
    published: day(raw.record_publish_date),
    modified: day(raw.record_last_modified) ?? day(raw.metadata_modified),
    resources,
  }
}

const SORTS = { relevance: undefined, title: 'title_string asc', modified: 'record_last_modified desc' }

export type SearchOptions = RequestOptions & {
  /** Counted from 0. */
  page?: number
  /** At most 50: records are large, about 20 KB each. */
  pageSize?: number
  sort?: keyof typeof SORTS
  /** Only records with a map service. */
  layersOnly?: boolean
  /** Only records anyone may view and download. */
  openOnly?: boolean
}
export type SearchResult = { total: number; page: number; records: CatalogueRecord[]; more: boolean }

/** Searches titles, descriptions, tags and warehouse names for whole words. No words finds everything. */
export async function searchCatalogue(words: string, options: SearchOptions = {}): Promise<SearchResult> {
  const { page = 0, pageSize = 10, sort = 'relevance', layersOnly, openOnly } = options
  const rows = Math.max(1, Math.min(50, Math.floor(pageSize)))
  const start = Math.max(0, Math.floor(page)) * rows
  const url = new URL(BC_CATALOGUE + '/api/3/action/package_search')
  // The search server reads these characters as commands and refuses a stray one.
  const query = words.replace(/[+\-!(){}[\]^"~*?:\\/&|]+/g, ' ').trim()
  if (query) url.searchParams.set('q', query)
  const filters = [
    layersOnly && 'res_format:(wms OR arcgis_rest)',
    openOnly && 'view_audience:Public AND download_audience:Public',
  ].filter(Boolean)
  if (filters.length) url.searchParams.set('fq', filters.join(' AND '))
  const order = SORTS[sort] ?? (query ? undefined : SORTS.modified)
  if (order) url.searchParams.set('sort', order)
  url.searchParams.set('rows', String(rows))
  url.searchParams.set('start', String(start))
  const answer = (await requestJson(url.href, options)).result as { count: number; results: Raw[] }
  const records = answer.results.map(readRecord)
  return { total: answer.count, page: start / rows, records, more: start + records.length < answer.count }
}

/** One record by its id or short name. */
export async function catalogueRecord(id: string, options: RequestOptions = {}): Promise<CatalogueRecord> {
  const url = new URL(BC_CATALOGUE + '/api/3/action/package_show')
  url.searchParams.set('id', id)
  return readRecord((await requestJson(url.href, options)).result as Raw)
}
