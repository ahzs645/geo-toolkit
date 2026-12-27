/**
 * Reads the features of a published layer inside a box, from a WFS or an ArcGIS REST service, some at a time.
 *
 * The box travels in BC Albers: DataBC's WFS does not finish a longitude and latitude box. Only an ArcGIS service that
 * is asked for degrees gets a box of degrees as it is, since most of the world has no place in BC Albers. Features come
 * back in the system asked for, which is checked against what the server says and where the shapes really lie.
 * A read that stops at the cap, or that the service cut short, says so.
 */
import type { FeatureCollection, Geometry } from 'geojson'
import { ServiceError, isAbort } from '../credentials/index.js'
import { ALBERS, moveBox, type Box, type LayerEpsg } from './boxes.js'
import { fromEsri, type EsriGeometry, pointsIn } from './esri-geometry.js'
import { collector, withParams, type Plan } from './pages.js'
import { requestJson, requestXml, type RequestOptions } from './request.js'
import { collectionsOf, describeCollection, measureCollection, readCollection, type CollectionAbout } from './collections.js' // prettier-ignore
import type { LayerSource, WfsVersion } from './records.js'
import { describeWfs, measureWfs, readWfs, type WfsAbout } from './wfs.js'
import { plainText as plain } from './wms.js'

export type { Box, LayerEpsg } from './boxes.js'

export type ServiceField = {
  name: string
  type: 'text' | 'integer' | 'number' | 'date' | 'other'
  /** What an ArcGIS service says besides: its own type, the heading, the longest text, and the names of coded values. */
  stored?: string
  alias?: string
  length?: number
  codes?: { code: string | number; name: string }[]
  editable?: boolean
}

/** One layer that can be read, with the name its service gives it. */
export type ServiceLayer = {
  name: string
  source: LayerSource
  dimension: 0 | 1 | 2 | null
  /** Around all that a WFS says of it, in degrees, and the system it keeps it in where that is one of the two here. */
  extent?: Box
  epsg?: LayerEpsg
}

export type LoadOptions = RequestOptions & {
  /** Everything when left out. */
  box?: Box
  /** The system `box` is in. BC Albers when left out. */
  boxEpsg?: LayerEpsg
  /**
   * Only what meets this clause of SQL, as an ArcGIS service writes it. A WFS is asked by the same words where they
   * compare fields with values; for others `filterOf` throws a `RangeError`.
   */
  where?: string
  /** Rows without shapes are kept in `rows`: for a table of an ArcGIS service, or features that have no place. */
  rows?: boolean
  /** The system the features should come back in. BC Albers when left out. */
  epsg?: LayerEpsg
  /** Stops here and reports it. 5,000 when left out. */
  maxFeatures?: number
  /** Stops after the page that brings the shapes to this many points, and reports it. */
  maxPoints?: number
  /** Where a WFS counts more than `maxFeatures`, its first page is enough, and the rest up to the cap is not read. */
  firstOnly?: boolean
  /** Features per request. 1,000 when left out, or the service's own limit if lower. */
  pageSize?: number
  /** Only these fields, and the one that tells features apart: a table of hundreds takes far longer than its shapes. */
  fields?: readonly string[]
  /** Without shapes: every feature is then one `withoutShape`, and in `rows` where those are asked for. */
  shapes?: false
  /**
   * Corners that stray from the line by less than this are left out, in units of `epsg`: for a picture, not for
   * measuring. An ArcGIS service does that itself; what others send is thinned here.
   */
  detail?: number
  /** What `measureLayer` found the service to say of the layer, so that it is not asked again. */
  about?: LayerAbout
  onProgress?(read: number, matched: number | null): void
}

export type LoadedLayer = {
  features: FeatureCollection<Geometry>
  epsg: LayerEpsg
  fields: ServiceField[]
  /** The field that tells features apart, also used as their id. */
  key: string | null
  /** How many the service counted in the box; null if it did not say. */
  matched: number | null
  /** True when the box holds more than was read. */
  truncated: boolean
  /** Rows left out for having no shape. */
  withoutShape: number
  /** Those rows, where they were asked for. */
  rows?: Record<string, unknown>[]
}

const PAGE = 1000
const CAP = 5000
const ITEM = /\/home\/item\.html$/

const dimensions: Record<string, 0 | 1 | 2 | undefined> = {
  esriGeometryPoint: 0,
  esriGeometryMultipoint: 0,
  esriGeometryPolyline: 1,
  esriGeometryPolygon: 2,
}

/** The fields to ask for, or none where all are wanted. */
export function namesOf(fields: readonly ServiceField[], key: string | null, options: Pick<LoadOptions, 'fields'>) {
  if (!options.fields) return
  const wanted = new Set([...options.fields, ...(key ? [key] : [])].map((name) => name.toLowerCase()))
  return fields.map(({ name }) => name).filter((name) => wanted.has(name.toLowerCase()))
}

/** What a WFS says of its layers. */
async function wfsLayers(url: string, options: RequestOptions, version?: WfsVersion): Promise<ServiceLayer[]> {
  const xml = await requestXml(
    withParams(url, { service: 'WFS', version: version ?? '2.0.0', request: 'GetCapabilities' }),
    options,
  )
  return [...xml.matchAll(/<(?:\w+:)?FeatureType(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?FeatureType>/g)].flatMap(
    ([, part]) => {
      const inner = (tag: string) => plain(new RegExp(`<(?:\\w+:)?${tag}>([\\s\\S]*?)</`).exec(part)?.[1] ?? '')
      const typeName = inner('Name')
      // The oldest version writes the box as four attributes.
      const sides = /<(?:\w+:)?LatLongBoundingBox([^>]*)/.exec(part)?.[1]
      const corners = sides
        ? ['minx', 'miny', 'maxx', 'maxy'].map((side) => Number(new RegExp(`${side}="([^"]+)"`).exec(sides)?.[1]))
        : [inner('LowerCorner'), inner('UpperCorner')].flatMap((corner) => corner.split(/\s+/).map(Number))
      const system = /(\d+)$/.exec(inner('DefaultCRS') || inner('DefaultSRS') || inner('SRS'))?.[1]
      return typeName
        ? [
            {
              name: inner('Title') || typeName,
              source: { kind: 'wfs' as const, url, typeName, ...(version && { version }) },
              dimension: null,
              ...(corners.length === 4 && corners.every(Number.isFinite) ? { extent: corners as Box } : {}),
              ...(system === '3005' || system === '4326' ? { epsg: Number(system) as LayerEpsg } : {}),
            },
          ]
        : []
    },
  )
}

/**
 * The layers behind a source. A WFS source is one layer already, whose extent is looked up; an ArcGIS one may be an ArcGIS Online item or
 * a service with several, which are looked up here.
 */
export async function serviceLayers(source: LayerSource, options: RequestOptions = {}): Promise<ServiceLayer[]> {
  if (source.kind === 'wfs') {
    const plainName = (name: string) => name.replace(/^.*:/, '')
    // Where the layer lies helps, but it can be read without: a server that won't list it may still give it.
    const listed = await wfsLayers(source.url, options, source.version).catch((error: unknown) => {
      if (isAbort(error)) throw error
      return []
    })
    const { extent, epsg } =
      listed.find(
        (layer) => layer.source.kind === 'wfs' && plainName(layer.source.typeName) === plainName(source.typeName),
      ) ?? {}
    return [
      { name: plainName(source.typeName), source, dimension: null, ...(extent && { extent }), ...(epsg && { epsg }) },
    ]
  }
  if (source.kind === 'ogcapi')
    return (await collectionsOf(source.url, options)).filter(
      (layer) => layer.source.kind === 'ogcapi' && layer.source.collection === source.collection,
    )
  let address = source.url
  const page = new URL(address)
  if (ITEM.test(page.pathname)) {
    const id = page.searchParams.get('id') ?? ''
    const item = await requestJson(
      `${page.origin}/sharing/rest/content/items/${encodeURIComponent(id)}?f=json`,
      options,
    )
    if (!/^(Feature|Map) Service$/.test(String(item.type)) || typeof item.url !== 'string')
      throw new ServiceError(
        'unsupported',
        `This item is a ${item.type ?? 'page'}, not a layer of features.`,
        page.host,
      )
    address = item.url.replace(/^http:/, 'https:').replace(/\/$/, '')
  }
  const { host } = new URL(address)
  const about = await requestJson(withParams(address, { f: 'json' }), options)
  const layer = (row: Record<string, unknown>, url: string): ServiceLayer => ({
    name: String(row.name ?? 'Layer'),
    source: { kind: 'arcgis', url },
    dimension: dimensions[String(row.geometryType)] ?? null,
  })
  if (/\/\d+$/.test(address)) return [layer(about, address)]
  const layers = (Array.isArray(about.layers) ? (about.layers as Array<Record<string, unknown>>) : [])
    // Group layers hold others and have no features of their own.
    .filter((row) => !(Array.isArray(row.subLayerIds) && row.subLayerIds.length) && row.type !== 'Group Layer')
    .map((row) => layer(row, `${address}/${row.id}`))
  if (!layers.length) throw new ServiceError('unsupported', `${host} lists no layers of features here.`, host)
  return layers
}

export type ServiceEntry =
  /** Opens into more entries: give its `source` to `browseServer`. */
  { kind: 'folder' | 'service'; name: string; source: LayerSource } | ({ kind: 'layer' } & ServiceLayer)

/**
 * What a server offers, one level at a time: the layers of a WFS (its `typeName` is not used), or the folders,
 * services and layers under an ArcGIS address such as `https://host/arcgis/rest/services`.
 */
export async function browseServer(server: LayerSource, options: RequestOptions = {}): Promise<ServiceEntry[]> {
  const { host, pathname, origin } = new URL(server.url)
  if (server.kind === 'wfs') {
    const layers = (await wfsLayers(server.url, options, server.version)).map((layer) => ({
      kind: 'layer' as const,
      ...layer,
    }))
    if (!layers.length) throw new ServiceError('unsupported', `${host} lists no WFS layers here.`, host)
    return layers
  }
  if (server.kind === 'ogcapi')
    return (await collectionsOf(server.url, options)).map((layer) => ({ kind: 'layer', ...layer }))
  const root = /^(.*\/rest\/services)(?:\/|$)/i.exec(pathname)?.[1]
  if (!root) throw new ServiceError('unsupported', 'An ArcGIS Server address has /rest/services in it.', host)
  if (/\/(FeatureServer|MapServer)(\/\d+)?\/?$/i.test(pathname))
    return (await serviceLayers({ kind: 'arcgis', url: server.url.replace(/\/$/, '') }, options)).map((layer) => ({
      kind: 'layer',
      ...layer,
    }))
  const about = await requestJson(withParams(server.url, { f: 'json' }), options)
  const at = (path: string): LayerSource => ({ kind: 'arcgis', url: `${origin}${root}/${path}` })
  const services = Array.isArray(about.services) ? (about.services as Array<{ name: string; type: string }>) : []
  return [
    ...(Array.isArray(about.folders) ? (about.folders as string[]) : []).map((name) => ({
      kind: 'folder' as const,
      name,
      source: at(name),
    })),
    ...services
      .filter(({ type }) => type === 'FeatureServer' || type === 'MapServer')
      .map(({ name, type }) => ({
        kind: 'service' as const,
        name: name.replace(/^.*\//, ''),
        source: at(`${name}/${type}`),
      })),
  ]
}

const inAlbers = (box: Box) => box[0] >= ALBERS[0] && box[1] >= ALBERS[1] && box[2] <= ALBERS[2] && box[3] <= ALBERS[3]

/** Reads the features touching a box. Give one layer: see `serviceLayers` for a service or item with several. */
export async function loadLayer(source: LayerSource, options: LoadOptions): Promise<LoadedLayer> {
  const { box, epsg = 3005, boxEpsg = 3005 } = options
  const sizes = {
    epsg,
    cap: Math.max(1, Math.floor(options.maxFeatures ?? CAP)),
    page: Math.max(1, Math.floor(options.pageSize ?? PAGE)),
    options,
  }
  const read = (plan: Plan) =>
    source.kind === 'wfs' ? readWfs(source, plan) : source.kind === 'ogcapi' ? readCollection(source, plan) : readArcgis(source.url, plan) // prettier-ignore
  if (!box) return read(sizes)
  if (!(box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3]))
    throw new RangeError('The box needs west, south, east and north, in that order.')
  // An OGC API is asked in degrees whatever comes of it.
  if (source.kind === 'ogcapi') {
    const degrees = moveBox(box, boxEpsg, 4326)
    return read({ ...sizes, box: degrees, expected: degrees, boxEpsg: 4326 })
  }
  if (epsg === 4326 && boxEpsg === 4326 && (source.kind === 'arcgis' || !inAlbers(box)))
    return read({ ...sizes, box, expected: box, boxEpsg })
  const albers = moveBox(box, boxEpsg, 3005)
  if (!albers.every(Number.isFinite)) throw new RangeError('This box has no place in BC Albers.')
  return read({ ...sizes, box: albers, expected: moveBox(albers, 3005, epsg), boxEpsg: 3005 })
}

const esriTypes: Record<string, ServiceField['type']> = {
  esriFieldTypeString: 'text',
  esriFieldTypeGUID: 'text',
  esriFieldTypeGlobalID: 'text',
  esriFieldTypeOID: 'integer',
  esriFieldTypeInteger: 'integer',
  esriFieldTypeSmallInteger: 'integer',
  esriFieldTypeBigInteger: 'integer',
  esriFieldTypeDouble: 'number',
  esriFieldTypeSingle: 'number',
  esriFieldTypeDate: 'date',
  esriFieldTypeDateOnly: 'date',
}
/** Esri's own numbers for the systems asked for, from before they had EPSG ones. */
const esriSame: Record<LayerEpsg, number[]> = { 3005: [3005, 102190], 4326: [4326] }

type EsriField = {
  name: string
  type: string
  alias?: string
  length?: number
  editable?: boolean
  domain?: { type?: string; codedValues?: Array<{ code: string | number; name: string }> } | null
}
function esriField({ name, type, alias, length, editable, domain }: EsriField): ServiceField {
  const codes = domain?.codedValues?.filter((v) => v.code !== undefined && v.name !== undefined)
  return {
    name,
    type: esriTypes[type] ?? 'other',
    stored: type.replace(/^esriFieldType/, ''),
    ...(alias && alias !== name ? { alias } : {}),
    ...(length && esriTypes[type] === 'text' ? { length } : {}),
    ...(codes?.length ? { codes: codes.map(({ code, name }) => ({ code, name: String(name) })) } : {}),
    ...(editable === undefined ? {} : { editable }),
  }
}
type EsriAbout = {
  type?: string
  geometryType?: string
  capabilities?: string
  maxRecordCount?: number
  objectIdField?: string
  fields?: EsriField[]
  advancedQueryCapabilities?: { supportsPagination?: boolean }
  supportsPagination?: boolean
  /** Subtypes, or what the features of the service are drawn as. */
  typeIdField?: string
  types?: Array<{ id: string | number; name: string }>
  copyrightText?: string
  extent?: unknown
}
/** A service's own description of a layer, to hand back to `loadLayer`. */
export type LayerAbout = EsriAbout | WfsAbout | CollectionAbout
/** What was kept, where it is of a service of this kind. */
const wfsAbout = (about: LayerAbout | undefined) => (about && 'properties' in about ? about : undefined)
const collectionAbout = (about: LayerAbout | undefined) => (about && 'queryables' in about ? about : undefined)
const esriAbout = (about: LayerAbout | undefined) =>
  about && ('properties' in about || 'queryables' in about) ? undefined : about
/** Why the features of a layer can't be read, where they can't. */
function unreadable({ type = '', capabilities = '' }: EsriAbout, host: string, rows?: boolean) {
  const kinds = ['Feature Layer', 'Annotation Layer', ...(rows ? ['Table'] : [])]
  if (kinds.includes(type) && /\b(Query|Data)\b/i.test(capabilities)) return
  return new ServiceError('unsupported', `${host} shows this layer as pictures only, with no features to read.`, host)
}
const keyOf = ({ objectIdField, fields = [] }: EsriAbout) =>
  objectIdField ?? fields.find(({ type }) => type === 'esriFieldTypeOID')?.name ?? null
/** With the names of its types for the field that says which one a feature is of. */
function fieldsOf({ fields = [], typeIdField, types = [] }: EsriAbout): ServiceField[] {
  return fields
    .filter(({ type }) => type !== 'esriFieldTypeGeometry')
    .map(esriField)
    .map((field) =>
      !field.codes && types.length && field.name.toLowerCase() === typeIdField?.toLowerCase()
        ? { ...field, codes: types.map(({ id, name }) => ({ code: id, name: String(name) })) }
        : field,
    )
}
type EsriPage = {
  features?: Array<{ attributes: Record<string, unknown>; geometry?: EsriGeometry }>
  exceededTransferLimit?: boolean
  spatialReference?: { wkid?: number; latestWkid?: number }
}

/** Decimals that tell places a tenth of this apart. */
const digitsFor = (detail: number) => Math.min(8, Math.max(0, Math.ceil(1 - Math.log10(detail))))

async function readArcgis(url: string, plan: Plan): Promise<LoadedLayer> {
  const { box, epsg, cap, options } = plan
  const { host, pathname } = new URL(url)
  if (!/\/\d+$/.test(pathname))
    throw new ServiceError('unsupported', 'This is a service with several layers. Choose one of them.', host)
  const about = esriAbout(options.about) ?? ((await requestJson(withParams(url, { f: 'json' }), options)) as EsriAbout)
  const problem = unreadable(about, host, options.rows)
  if (problem) throw problem
  const columns = about.fields ?? []
  const fields = fieldsOf(about)
  const key = keyOf(about)
  const wanted = namesOf(fields, key, options)
  const dates = columns.filter(({ type }) => type === 'esriFieldTypeDate').map(({ name }) => name)
  const pages = !!key && !!(about.advancedQueryCapabilities?.supportsPagination ?? about.supportsPagination)
  const ask = (params: Record<string, string>) =>
    requestJson(
      withParams(url + '/query', {
        where: options.where?.trim() || '1=1',
        ...(box
          ? {
              geometry: box.join(','),
              geometryType: 'esriGeometryEnvelope',
              inSR: String(plan.boxEpsg),
              spatialRel: 'esriSpatialRelIntersects',
            }
          : {}),
        f: 'json',
        ...params,
      }),
      options,
    )
  let matched: number | null = null
  let counting: Promise<void> | undefined
  const collected = collector(plan, key, host)
  const most = Math.min(plan.page, about.maxRecordCount || PAGE)
  // How detailed the shapes are shows in a first short page.
  let size = options.maxPoints ? Math.min(most, 100) : most
  let retries = 2
  let start = 0
  let points = 0
  let more = false
  for (;;) {
    const page = (await ask({
      outFields: wanted?.join(',') || '*',
      outSR: String(epsg),
      // To a millimetre or less. More digits than that make an answer nearly twice as long.
      geometryPrecision: String(options.detail ? digitsFor(options.detail) : epsg === 4326 ? 8 : 4),
      ...(options.detail ? { maxAllowableOffset: String(options.detail) } : {}),
      returnGeometry: String(options.shapes !== false),
      returnZ: 'false',
      returnM: 'false',
      ...(pages
        ? { orderByFields: key!, resultOffset: String(start), resultRecordCount: String(Math.min(size, cap - start)) }
        : {}),
    }).catch((error: unknown) => {
      if (!pages || size < 2 || !retries-- || !(error instanceof ServiceError) || error.code !== 'service') throw error
    })) as EsriPage | undefined
    if (!page) {
      // Shapes too large to send together make some services fail, so the rest is asked for in smaller pages.
      const { count } = await ask({ returnCountOnly: 'true' })
      const left = typeof count === 'number' ? count - start : size
      size = Math.max(1, Math.floor(Math.min(size, left) / 8))
      continue
    }
    const rows = page.features ?? []
    const said = page.spatialReference
    if (
      options.shapes !== false &&
      rows.some((row) => row.geometry) &&
      ![said?.latestWkid, said?.wkid].some((id) => id !== undefined && esriSame[epsg].includes(id))
    )
      throw new ServiceError(
        'service',
        `${host} answered in ${said?.latestWkid ?? said?.wkid ?? 'an unnamed system'} instead of EPSG:${epsg}, so it was not used.`,
        host,
      )
    const room = rows.slice(0, cap - start)
    for (const { geometry } of room) points += pointsIn(geometry)
    const added = collected.add(
      room.map(({ attributes, geometry }) => {
        const properties = { ...attributes }
        for (const name of dates)
          if (typeof properties[name] === 'number')
            properties[name] = new Date(properties[name] as number).toISOString()
        return { geometry: fromEsri(geometry), properties }
      }),
    )
    start += room.length
    if (options.maxPoints && points && retries === 2)
      size = Math.min(most, Math.max(1, Math.ceil(((options.maxPoints - points) * start) / points)))
    more = !!page.exceededTransferLimit || room.length < rows.length
    // Counting can take longer than reading, so it is asked for only when one page was not everything, beside
    // the pages that follow. It is a courtesy: if it fails, the layer still loads and still knows there was more.
    if (more)
      counting ??= ask({ returnCountOnly: 'true' }).then(
        (answer) => void (matched = typeof answer.count === 'number' ? answer.count : null),
        () => {},
      )
    options.onProgress?.(collected.read, matched)
    // A page with nothing new means the service ignores the offset: stop rather than go round for ever.
    if (!pages || !more || !added || start >= cap || points >= (options.maxPoints ?? Infinity)) break
  }
  await counting
  options.signal?.throwIfAborted()
  if (!more) matched ??= collected.read
  return {
    features: { type: 'FeatureCollection', features: collected.features },
    epsg,
    fields,
    key,
    matched,
    truncated: more || (matched !== null && collected.read < matched),
    withoutShape: collected.withoutShape,
    ...(options.rows ? { rows: collected.rows } : {}),
  }
}

/** What a service says of a layer or table. */
export type LayerDescription = {
  table: boolean
  /** Points 0, lines 1, polygons 2; null for a table. */
  dimension: 0 | 1 | 2 | null
  /** The field that tells features apart. */
  key: string | null
  /** Set where its features can't be read. */
  unreadable?: ServiceError
  about: LayerAbout
  fields: ServiceField[]
  /** Around all that the service says it has, in degrees. It need not have looked. */
  extent: Box | null
  /** Whom the service credits. */
  credit: string
}
/** What a layer or table holds, before any of it is read. */
export type LayerMeasure = LayerDescription & {
  /** How many meet the clause. Null if the service does not say, or not in time. */
  count: number | null
  /**
   * Around those, in degrees. Around all that the service says it has where they are too many to ask for. Null for a
   * table, for none, and where the service does not say.
   */
  extent: Box | null
}
/** Asking where features are makes a service go through all of them, so it is not asked about more than these. */
const MEASURED = 5000
/** Asks a service about a layer, or reads what it said before. An address alone is one of an ArcGIS service. */
export async function describeLayer(
  layer: string | LayerSource,
  options: RequestOptions & Pick<LoadOptions, 'about'> = {},
): Promise<LayerDescription> {
  if (typeof layer !== 'string' && layer.kind === 'wfs')
    return describeWfs(layer, { ...options, about: wfsAbout(options.about) })
  if (typeof layer !== 'string' && layer.kind === 'ogcapi')
    return describeCollection(layer, { ...options, about: collectionAbout(options.about) })
  const url = typeof layer === 'string' ? layer : layer.url
  const about = esriAbout(options.about) ?? ((await requestJson(withParams(url, { f: 'json' }), options)) as EsriAbout)
  const problem = unreadable(about, new URL(url).host, true)
  return {
    table: about.type === 'Table',
    dimension: dimensions[about.geometryType ?? ''] ?? null,
    key: keyOf(about),
    ...(problem ? { unreadable: problem } : {}),
    about,
    fields: fieldsOf(about),
    extent: extentOf(about.extent),
    credit: about.copyrightText?.trim() ?? '',
  }
}
/** Asks a service for a layer's fields, and how many features meet a clause and where they are. A WFS doesn't say where. */
export async function measureLayer(
  layer: string | LayerSource,
  options: RequestOptions &
    Pick<LoadOptions, 'where' | 'box' | 'boxEpsg' | 'about'> & {
      /** Milliseconds to wait for a count. 10,000 when left out. */ patience?: number
      /** Whether to ask where they are, too. */ around?: boolean
    } = {},
): Promise<LayerMeasure> {
  const { where, box, boxEpsg = 3005, patience = 10_000, around: asks = true, signal } = options
  if (typeof layer !== 'string' && layer.kind === 'wfs') {
    // The province's own system goes wrong far from it.
    const degrees = box && moveBox(box, boxEpsg, 4326)
    const far = degrees && !(degrees[0] >= ALBERS[0] && degrees[1] >= ALBERS[1] && degrees[2] <= ALBERS[2] && degrees[3] <= ALBERS[3]) // prettier-ignore
    return measureWfs(layer, { ...options, about: wfsAbout(options.about), box: far ? degrees : box && moveBox(box, boxEpsg, 3005), boxEpsg: far ? 4326 : 3005 }) // prettier-ignore
  }
  if (typeof layer !== 'string' && layer.kind === 'ogcapi')
    return measureCollection(layer, { ...options, about: collectionAbout(options.about), box: box && moveBox(box, boxEpsg, 4326) }) // prettier-ignore
  const url = typeof layer === 'string' ? layer : layer.url
  const same = await describeLayer(url, options)
  if (same.unreadable) return { ...same, count: null }
  const ask = (params: Record<string, string>) =>
    requestJson(
      withParams(url + '/query', {
        where: where?.trim() || '1=1',
        ...params,
        f: 'json',
        ...(box ? { geometry: box.join(','), geometryType: 'esriGeometryEnvelope', inSR: String(boxEpsg) } : {}),
      }),
      { ...options, timeoutMs: patience },
    ).catch((): Record<string, unknown> => {
      // A service that can't count can still be read.
      signal?.throwIfAborted()
      return {}
    })
  const answer = await ask({ returnCountOnly: 'true' })
  const count = typeof answer.count === 'number' ? answer.count : null
  const some = !same.table && count !== 0
  const around = asks && some && count !== null && count <= MEASURED ? extentOf((await ask({ returnExtentOnly: 'true', outSR: '4326' })).extent) : null // prettier-ignore
  return {
    ...same,
    count,
    extent: around ?? (some ? same.extent : null),
  }
}
/** An extent of Esri's in degrees, where it is in degrees or in Web Mercator. */
function extentOf(value: unknown): Box | null {
  const { xmin, ymin, xmax, ymax, spatialReference } = (value ?? {}) as Record<string, unknown>
  const box = [xmin, ymin, xmax, ymax].map((side) => (typeof side === 'number' ? side : NaN)) as Box
  if (!box.every(Number.isFinite) || box[0] > box[2]) return null
  const { wkid, latestWkid } = (spatialReference ?? { wkid: 4326 }) as { wkid?: number; latestWkid?: number }
  const system = latestWkid ?? wkid ?? 0
  if (system === 4326 || system === 4269) return box
  if (system === 3005 || system === 102190) return moveBox(box, 3005, 4326)
  if (![3857, 102100, 102113].includes(system)) return null
  const lng = (x: number) => ((x / 6378137) * 180) / Math.PI
  const lat = (y: number) => ((2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180) / Math.PI
  return [lng(box[0]), lat(box[1]), lng(box[2]), lat(box[3])]
}
