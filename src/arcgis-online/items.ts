/** Searches the public items of ArcGIS Online and of its Living Atlas, without an account. */
import { requestJson, type RequestOptions } from '../catalogue/request.js'
import { given } from '../arcgis-project/cim.js'
import { plainWords } from '../arcgis-project/words.js'

export type OnlineItem = {
  id: string
  title: string
  /** Esri's name for the kind of item: `Web Map`, `Feature Service`… */
  type: string
  owner: string
  /** One line about it. */
  summary: string
  /** Its description, as plain text. */
  about: string
  /** Whom to credit, and the terms of use, in the owner's words. Empty where the owner gives none. */
  credit: string
  terms: string
  /** Milliseconds since 1970. */
  modified?: number
  views: number
  tags: string[]
  /** `[west, south, east, north]` in degrees. */
  extent?: [number, number, number, number]
  /** The service or the document it stands for. */
  url?: string
  /** What opening it takes besides the network, where that is more than nothing. */
  needs?: 'subscription' | 'credits' | 'sign-in'
  /** Marked by its organization, or by Esri, as the source to use. */
  authoritative: boolean
  /** Whether Esri is retiring it. */
  retiring: boolean
  bytes?: number
  /** What its file is called, for one that is a file. */
  file?: string
  /** Its page. */
  page: string
}

export const ARCGIS_ONLINE = 'https://www.arcgis.com'
const rest = ARCGIS_ONLINE + '/sharing/rest'
/** The group that holds everything in the Living Atlas of the World. */
const livingAtlas = '47dd57c9a59d458c86d3d6b978560088'
const isId = (id: string) => /^[\da-f]{32}$/i.test(id)

export function itemOf(json: Record<string, unknown>): OnlineItem {
  const words = Array.isArray(json.typeKeywords) ? json.typeKeywords.map(String) : []
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const box = Array.isArray(json.extent) ? (json.extent as unknown[]).flat().map(Number) : []
  const id = String(json.id ?? '')
  return given<OnlineItem>({
    id,
    title: text(json.title) || text(json.name) || id,
    type: text(json.type),
    owner: text(json.owner),
    summary: plainWords(json.snippet),
    about: plainWords(json.description),
    credit: plainWords(json.accessInformation),
    terms: plainWords(json.licenseInfo),
    modified: typeof json.modified === 'number' ? json.modified : undefined,
    views: Number(json.numViews) || 0,
    tags: Array.isArray(json.tags) ? json.tags.map(String).filter(Boolean) : [],
    extent: box.length === 4 && box.every(Number.isFinite) ? (box as OnlineItem['extent']) : undefined,
    url:
      text(json.url)
        .replace(/^http:/, 'https:')
        .replace(/\/+$/, '') || undefined,
    needs: words.includes('Requires Credits') ? 'credits' : words.includes('Requires Subscription') ? 'subscription' : json.access !== undefined && json.access !== 'public' ? 'sign-in' : undefined, // prettier-ignore
    authoritative: /authoritative/.test(text(json.contentStatus)),
    retiring: json.contentStatus === 'deprecated',
    bytes: Number(json.size) > 0 ? Number(json.size) : undefined,
    file: text(json.name) || undefined,
    page: `${ARCGIS_ONLINE}/home/item.html?id=${id}`,
  })
}

export type ItemSearch = RequestOptions & {
  /** `living-atlas` leaves only what Esri has accepted into the Living Atlas of the World. */
  in?: 'online' | 'living-atlas'
  /** Esri's names for kinds of items. Every kind when left out. */
  types?: readonly string[]
  sort?: 'relevance' | 'title' | 'modified' | 'views'
  /** Only what touches this box in degrees. */
  extent?: [number, number, number, number]
  /** From 1. */
  page?: number
  pageSize?: number
}
export type FoundItems = { total: number; page: number; items: OnlineItem[]; more: boolean }

const sorts = { title: ['title', 'asc'], modified: ['modified', 'desc'], views: ['numviews', 'desc'] } as const
/** What a person types is looked for as words: the signs of the search language would make it mean something else. */
const asWords = (words: string) => words.replace(/["()[\]{}:^~*?\\!+-]+/g, ' ').replace(/\b(AND|OR|NOT|TO)\b/g, (word) => word.toLowerCase()).replace(/\s+/g, ' ').trim() // prettier-ignore

export async function searchItems(words: string, options: ItemSearch = {}): Promise<FoundItems> {
  const { types = [], sort = 'relevance', page = 1, pageSize = 20, extent } = options
  const url = new URL(rest + '/search')
  const wanted = asWords(words)
  // An address or the number of an item finds just that one.
  const id = /(?:^|[?&]id=|\/items\/)([\da-f]{32})\b/i.exec(words.trim())?.[1]
  const q = [
    id ? `id:${id}` : wanted,
    'access:public',
    options.in === 'living-atlas' && !id ? `group:${livingAtlas}` : '',
    types.length ? `(${types.map((type) => `type:"${type}"`).join(' OR ')})` : '',
    // `type:"Web Map"` finds every type with these words in it.
    types.includes('Web Map') && !types.some((type) => type.startsWith('Web Mapping')) ? '-type:"Web Mapping Application"' : '', // prettier-ignore
  ].filter(Boolean)
  const params: Record<string, string> = { f: 'json', q: q.join(' '), num: String(pageSize), start: String((page - 1) * pageSize + 1) } // prettier-ignore
  if (sort !== 'relevance') [params.sortField, params.sortOrder] = sorts[sort]
  if (extent) params.bbox = extent.join(',')
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  const answer = await requestJson(url.href, options)
  const rows = Array.isArray(answer.results) ? (answer.results as Record<string, unknown>[]) : []
  return { total: Number(answer.total) || 0, page, items: rows.map(itemOf), more: Number(answer.nextStart) > 0 }
}

const checked = (id: string) => {
  if (!isId(id)) throw new RangeError('The number of an item has 32 digits and letters from a to f.')
  return id
}
/** One item. One that is not public fails with `forbidden` or `sign-in`. */
export const readItem = async (id: string, options: RequestOptions = {}): Promise<OnlineItem> =>
  itemOf(await requestJson(`${rest}/content/items/${checked(id)}?f=json`, options))
/** What an item of JSON holds, such as a web map. */
export const readItemData = (id: string, options: RequestOptions = {}): Promise<Record<string, unknown>> =>
  requestJson(`${rest}/content/items/${checked(id)}/data?f=json`, options)
/** Where the file of an item is, such as a layer package. */
export const itemFile = (id: string) => `${rest}/content/items/${checked(id)}/data`
