/** Reads the collections of a server with the OGC's newer interface, "OGC API – Features". */
import type { Geometry } from 'geojson'
import { ServiceError, isAbort } from '../credentials/index.js'
import { moveGeometry, type Box } from './boxes.js'
import { namesOf, type LayerDescription, type LayerMeasure, type LoadedLayer, type LoadOptions, type ServiceField, type ServiceLayer } from './layers.js' // prettier-ignore
import { collector, dimensionOf, withParams, type Plan } from './pages.js'
import type { LayerSource } from './records.js'
import { requestJson, type RequestOptions } from './request.js'
import { thinned } from './thin.js'

export type CollectionSource = Extract<LayerSource, { kind: 'ogcapi' }>
/** What a server says of a collection, and what its first features are. */
export type CollectionAbout = {
  queryables: ServiceField[]
  /** The property that has each feature's id. Where none has, the id is put into one of this name. */
  key: string
  dimension: 0 | 1 | 2 | null
  extent: Box | null
  /** It can be asked for features by a clause. */
  filters: boolean
}
type Item = { id?: string | number; geometry: Geometry | null; properties: Record<string, unknown> | null }
type Page = { features?: Item[]; numberMatched?: number; links?: { rel?: string; href?: string }[] }

/** The address of the server alone, from that of any of its pages. */
const rootOf = (url: string) => url.replace(/[?#].*$/, '').replace(/\/(collections(\/.*)?|conformance|api)?$/, '')
const at = ({ url, collection }: CollectionSource, rest = '') =>
  `${rootOf(url)}/collections/${encodeURIComponent(collection)}${rest}`
const JSON_ONLY = { f: 'json' }

type Said = { id?: string; title?: string; itemType?: string; extent?: { spatial?: { bbox?: number[][] } } }
function extentOf({ extent }: Said): Box | null {
  const box = extent?.spatial?.bbox?.[0]
  if (!box?.every(Number.isFinite)) return null
  // Of a box with heights, the middle and the last of six are those.
  const flat = box.length === 6 ? [box[0], box[1], box[3], box[4]] : box
  return flat.length === 4 && flat[0] < flat[2] && flat[1] < flat[3] ? (flat as Box) : null
}

export async function collectionsOf(url: string, options: RequestOptions): Promise<ServiceLayer[]> {
  const root = rootOf(url)
  const { host } = new URL(url)
  const { collections } = (await requestJson(withParams(root + '/collections', JSON_ONLY), options)) as {
    collections?: Said[]
  }
  // Some hold coverages or records, which have no features.
  const layers = (Array.isArray(collections) ? collections : []).filter(
    ({ id, itemType = 'feature' }) => id && itemType === 'feature',
  )
  if (!layers.length) throw new ServiceError('unsupported', `${host} lists no collections of features here.`, host)
  return layers.map((said) => {
    const extent = extentOf(said)
    return {
      name: said.title || said.id!,
      source: { kind: 'ogcapi', url: root, collection: said.id! },
      dimension: null,
      ...(extent && { extent }),
    }
  })
}

const types: Record<string, ServiceField['type']> = { string: 'text', integer: 'integer', number: 'number', byte: 'integer', boolean: 'text' } // prettier-ignore
type Queryable = { type?: string; title?: string; format?: string; $ref?: string }
function fieldOf(name: string, { type = '', title, format = '' }: Queryable): ServiceField {
  return {
    name,
    type: /^date/.test(format) ? 'date' : (types[type] ?? 'other'),
    ...(title && title !== name ? { alias: title } : {}),
  }
}
const typeOf = (values: unknown[]): ServiceField['type'] => {
  const known = values.filter((value) => value !== null && value !== undefined)
  if (known.length && known.every((value) => typeof value === 'number'))
    return known.every(Number.isInteger) ? 'integer' : 'number'
  return 'text'
}

async function aboutOf(source: CollectionSource, options: RequestOptions): Promise<CollectionAbout> {
  /** What a server need not have. */
  const maybe = (url: string) =>
    requestJson(withParams(url, JSON_ONLY), options).catch((error: unknown) => {
      if (isAbort(error)) throw error
      return {} as Record<string, unknown>
    })
  const [said, first, listed, conforms] = await Promise.all([
    requestJson(withParams(at(source), JSON_ONLY), options) as Promise<Said>,
    requestJson(withParams(at(source, '/items'), { ...JSON_ONLY, limit: '20' }), options) as Promise<Page>,
    maybe(at(source, '/queryables')),
    maybe(rootOf(source.url) + '/conformance'),
  ])
  const items = first.features ?? []
  const about = (listed.properties ?? {}) as Record<string, Queryable>
  // What can be asked for need not be all there is.
  const names = new Set([
    ...Object.keys(about).filter((name) => !/^geometry-/.test(about[name].format ?? '') && !about[name].$ref),
    ...items.flatMap((item) => Object.keys(item.properties ?? {})),
  ])
  const fields = [...names].map((name) => {
    const field = fieldOf(name, about[name] ?? {})
    return field.type === 'other' ? { ...field, type: typeOf(items.map((item) => item.properties?.[name])) } : field
  })
  const own = fields.find(({ name }) => items.length > 0 && items.every((i) => i.id !== undefined && String(i.properties?.[name]) === String(i.id))) // prettier-ignore
  const shape = items.find((item) => item.geometry)?.geometry
  const uses = Array.isArray(conforms.conformsTo) ? (conforms.conformsTo as string[]) : []
  return {
    queryables: own || !items.some((item) => item.id !== undefined) ? fields : [{ name: 'id', type: typeOf(items.map((item) => item.id)) }, ...fields], // prettier-ignore
    key: own?.name ?? 'id',
    dimension: (shape && dimensionOf(shape)) ?? null,
    extent: extentOf(said),
    filters: uses.some((one) => /cql2-text$/.test(one)) && uses.some((one) => /features-filter$/.test(one)),
  }
}

export async function describeCollection(
  source: CollectionSource,
  options: RequestOptions & { about?: CollectionAbout } = {},
): Promise<LayerDescription> {
  const about = options.about ?? (await aboutOf(source, options))
  const { host } = new URL(source.url)
  return {
    table: false,
    dimension: about.dimension,
    key: about.key,
    ...(about.dimension === null
      ? { unreadable: new ServiceError('unsupported', `${host} has no points, lines or areas in this layer.`, host) }
      : {}),
    about,
    fields: about.queryables,
    extent: about.extent,
    credit: '',
  }
}

/** What a request asks for, by a box in degrees, a clause or both. */
function within(about: CollectionAbout, where: string | undefined, box: Box | undefined): Record<string, string> {
  const clause = where?.trim()
  if (clause && !about.filters) throw new RangeError('This server cannot be asked for features by a clause.')
  return { ...(box ? { bbox: box.join(',') } : {}), ...(clause ? { filter: clause, 'filter-lang': 'cql2-text' } : {}) }
}

export async function measureCollection(
  source: CollectionSource,
  options: RequestOptions & Pick<LoadOptions, 'where'> & { box?: Box; about?: CollectionAbout; patience?: number } = {},
): Promise<LayerMeasure> {
  const { where, box, patience = 10_000, signal } = options
  const same = await describeCollection(source, options)
  const params = { ...JSON_ONLY, limit: '1', ...within(same.about as CollectionAbout, where, box) }
  const page = (await requestJson(withParams(at(source, '/items'), params), { ...options, timeoutMs: patience }).catch(
    () => {
      signal?.throwIfAborted()
      return {}
    },
  )) as Page
  return { ...same, count: typeof page.numberMatched === 'number' ? page.numberMatched : null }
}

export async function readCollection(source: CollectionSource, plan: Plan): Promise<LoadedLayer> {
  const { box, epsg, cap, options } = plan
  const { host, origin } = new URL(source.url)
  const about = options.about && 'queryables' in options.about ? options.about : await aboutOf(source, options)
  const { key, queryables: fields } = about
  const wanted = namesOf(fields, key, options)
  const collected = collector(plan, key, host, about.dimension ?? undefined)
  let matched: number | null = null
  let next: string | undefined = withParams(at(source, '/items'), {
    ...JSON_ONLY,
    ...within(about, options.where, box),
    limit: String(Math.min(plan.page, cap)),
  })
  while (next && collected.read < cap) {
    const page = (await requestJson(next, options)) as Page
    const rows = page.features ?? []
    if (typeof page.numberMatched === 'number') matched = page.numberMatched
    const added = collected.add(
      rows.map(({ id, geometry, properties }) => {
        const all: Record<string, unknown> = { ...(key in (properties ?? {}) || id === undefined ? {} : { [key]: id }), ...properties } // prettier-ignore
        return {
          geometry,
          properties: wanted ? Object.fromEntries(wanted.map((name) => [name, all[name] ?? null])) : all,
        }
      }),
    )
    options.onProgress?.(collected.read, matched)
    const link: string | undefined = page.links?.find(({ rel, href }) => rel === 'next' && href)?.href
    next = undefined
    // A page with nothing new means that the server goes round, and a sign-in goes to its own server only.
    if (link && added && (options.firstOnly !== true || matched === null || matched <= cap)) {
      const address = new URL(link.replace(/^http:/, 'https:'), at(source, '/items'))
      if (address.origin === origin) next = address.href
    }
  }
  const features = collected.features.map((feature) => {
    const geometry = epsg === 4326 ? feature.geometry : moveGeometry(feature.geometry, epsg)
    return { ...feature, geometry: options.detail ? thinned(geometry, options.detail / 2) : geometry }
  })
  return {
    features: { type: 'FeatureCollection', features },
    epsg,
    fields,
    key,
    matched: matched ?? (next ? null : collected.read),
    truncated: matched === null ? !!next : collected.read < matched,
    withoutShape: collected.withoutShape,
    ...(options.rows ? { rows: collected.rows } : {}),
  }
}
