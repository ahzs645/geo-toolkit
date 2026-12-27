/**
 * Reads the features of a published layer inside a box, from a WFS or an ArcGIS REST service, some at a time.
 *
 * The box travels in BC Albers: DataBC's WFS does not finish a longitude and latitude box. Only an ArcGIS service that
 * is asked for degrees gets a box of degrees as it is, since most of the world has no place in BC Albers. Features come
 * back in the system asked for, which is checked against what the server says and where the shapes really lie.
 * A read that stops at the cap, or that the service cut short, says so.
 */
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { ServiceError } from '../credentials/index.js'
import { axisOrder, moveBox, swapAxes, type Box, type LayerEpsg } from './boxes.js'
import { fromEsri, type EsriGeometry, pointsIn } from './esri-geometry.js'
import { requestJson, requestXml, type RequestOptions } from './request.js'
import type { LayerSource } from './records.js'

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
export type ServiceLayer = { name: string; source: LayerSource; dimension: 0 | 1 | 2 | null }

export type LoadOptions = RequestOptions & {
  /** Everything when left out, which only an ArcGIS service can be asked for. */
  box?: Box
  /** The system `box` is in. BC Albers when left out. */
  boxEpsg?: LayerEpsg
  /** Only what meets this clause of SQL, as an ArcGIS service writes it. */
  where?: string
  /** Rows without shapes are kept in `rows`: for a table of an ArcGIS service, or features that have no place. */
  rows?: boolean
  /** The system the features should come back in. BC Albers when left out. */
  epsg?: LayerEpsg
  /** Stops here and reports it. 5,000 when left out. */
  maxFeatures?: number
  /** Stops after the page that brings an ArcGIS layer's shapes to this many points, and reports it. */
  maxPoints?: number
  /** Features per request. 1,000 when left out, or the service's own limit if lower. */
  pageSize?: number
  /**
   * An ArcGIS service leaves out corners that stray from the line by less than this, in units of `epsg`: for a picture,
   * not for measuring.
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

function withParams(base: string, params: Record<string, string>) {
  const url = new URL(base)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  return url.href
}

const dimensions: Record<string, 0 | 1 | 2 | undefined> = {
  esriGeometryPoint: 0,
  esriGeometryMultipoint: 0,
  esriGeometryPolyline: 1,
  esriGeometryPolygon: 2,
}

/**
 * The layers behind a source. A WFS source is one layer already; an ArcGIS one may be an ArcGIS Online item or
 * a service with several, which are looked up here.
 */
export async function serviceLayers(source: LayerSource, options: RequestOptions = {}): Promise<ServiceLayer[]> {
  if (source.kind === 'wfs') return [{ name: source.typeName.replace(/^.*:/, ''), source, dimension: null }]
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

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plain = (xml: string) =>
  xml
    .replace(/<!\[CDATA\[([\s\S]*?)]]>/g, '$1')
    .replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) =>
      code ? String.fromCodePoint(Number(code)) : (entities[name] ?? all),
    )
    .trim()

/**
 * What a server offers, one level at a time: the layers of a WFS (its `typeName` is not used), or the folders,
 * services and layers under an ArcGIS address such as `https://host/arcgis/rest/services`.
 */
export async function browseServer(server: LayerSource, options: RequestOptions = {}): Promise<ServiceEntry[]> {
  const { host, pathname, origin } = new URL(server.url)
  if (server.kind === 'wfs') {
    const xml = await requestXml(
      withParams(server.url, { service: 'WFS', version: '2.0.0', request: 'GetCapabilities' }),
      options,
    )
    const layers = [...xml.matchAll(/<(?:\w+:)?FeatureType>([\s\S]*?)<\/(?:\w+:)?FeatureType>/g)].flatMap(
      ([, part]) => {
        const inner = (tag: string) => plain(new RegExp(`<(?:\\w+:)?${tag}>([\\s\\S]*?)</`).exec(part)?.[1] ?? '')
        const typeName = inner('Name')
        return typeName
          ? [
              {
                kind: 'layer' as const,
                name: inner('Title') || typeName,
                source: { kind: 'wfs' as const, url: server.url, typeName },
                dimension: null,
              },
            ]
          : []
      },
    )
    if (!layers.length) throw new ServiceError('unsupported', `${host} lists no WFS layers here.`, host)
    return layers
  }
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

/** Reads the features touching a box. Give one layer: see `serviceLayers` for a service or item with several. */
export async function loadLayer(source: LayerSource, options: LoadOptions): Promise<LoadedLayer> {
  const { box, epsg = 3005, boxEpsg = 3005 } = options
  const sizes = {
    epsg,
    cap: Math.max(1, Math.floor(options.maxFeatures ?? CAP)),
    page: Math.max(1, Math.floor(options.pageSize ?? PAGE)),
    options,
  }
  if (!box) {
    if (source.kind === 'wfs') throw new RangeError('A WFS is read inside a box.')
    return readArcgis(source.url, sizes)
  }
  if (!(box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3]))
    throw new RangeError('The box needs west, south, east and north, in that order.')
  if (source.kind === 'arcgis' && epsg === 4326 && boxEpsg === 4326)
    return readArcgis(source.url, { ...sizes, box, expected: box, boxEpsg })
  const albers = moveBox(box, boxEpsg, 3005)
  if (!albers.every(Number.isFinite)) throw new RangeError('This box has no place in BC Albers.')
  const plan = { ...sizes, box: albers, expected: moveBox(albers, 3005, epsg), boxEpsg: 3005 as const }
  return source.kind === 'wfs' ? readWfs(source, plan) : readArcgis(source.url, plan)
}

type Sizes = { epsg: LayerEpsg; cap: number; page: number; options: LoadOptions }
type Boxed = Sizes & { box: Box; /** Where its features should lie. */ expected: Box; boxEpsg: LayerEpsg }
type Plan = Sizes & Partial<Boxed>

/** Collects pages up to the cap: checks where they lie, drops repeats, and counts what it is given. */
function collector(plan: Plan, key: string | null, host: string) {
  const features: Array<Feature<Geometry>> = []
  const seen = new Set<string | number>()
  let order: 'straight' | 'swapped' | undefined
  let withoutShape = 0
  const rows: Record<string, unknown>[] = []
  return {
    features,
    rows,
    get read() {
      return features.length + withoutShape
    },
    get withoutShape() {
      return withoutShape
    },
    /** How many of the page were new. */
    add(page: Array<{ geometry: Geometry | null; properties: Record<string, unknown> }>) {
      const before = features.length + withoutShape
      for (const { geometry, properties } of page) {
        const id = key ? (properties[key] as string | number | null | undefined) : undefined
        // The server's own ids change from one request to the next; only the key tells features apart.
        if (id !== undefined && id !== null) {
          if (seen.has(id)) continue
          seen.add(id)
        }
        if (features.length + withoutShape >= plan.cap) break
        if (!geometry) {
          withoutShape++
          if (plan.options.rows) rows.push(properties)
          continue
        }
        if (!order) {
          const found = plan.expected ? axisOrder(geometry, plan.expected) : 'straight'
          if (found === 'elsewhere')
            throw new ServiceError(
              'service',
              `${host} answered with shapes outside the area asked for, so they were not used.`,
              host,
            )
          // One beside the box says nothing of how the others are written.
          if (found !== 'beside') order = found
        }
        features.push({
          type: 'Feature',
          id: id ?? features.length + 1,
          properties,
          geometry: order === 'swapped' ? swapAxes(geometry) : geometry,
        })
      }
      return features.length + withoutShape - before
    },
  }
}

const wfsTypes: Record<string, ServiceField['type']> = {
  string: 'text',
  int: 'integer',
  integer: 'integer',
  long: 'integer',
  short: 'integer',
  number: 'number',
  decimal: 'number',
  double: 'number',
  float: 'number',
  date: 'date',
  dateTime: 'date',
  'date-time': 'date',
}
type WfsProperty = { name: string; type: string; localType: string }
type WfsPage = {
  features?: Array<{ geometry: Geometry | null; properties: Record<string, unknown> | null }>
  numberMatched?: number | string
  crs?: { properties?: { name?: string } } | null
}

async function readWfs(source: Extract<LayerSource, { kind: 'wfs' }>, plan: Boxed): Promise<LoadedLayer> {
  const { box: albers, epsg, cap, options } = plan
  const { host } = new URL(source.url)
  const ask = (params: Record<string, string>) =>
    requestJson(
      withParams(source.url, {
        service: 'WFS',
        version: '2.0.0',
        typeNames: source.typeName,
        outputFormat: 'application/json',
        ...params,
      }),
      options,
    )
  const about = await ask({ request: 'DescribeFeatureType' })
  const properties = (about.featureTypes as Array<{ properties: WfsProperty[] }> | undefined)?.[0]?.properties
  if (!properties?.length) throw new ServiceError('unsupported', `${host} does not describe this layer.`, host)
  const fields = properties
    .filter(({ type }) => !type.startsWith('gml:'))
    .map(({ name, localType }) => ({ name, type: wfsTypes[localType] ?? ('other' as const) }))
  // Every warehouse layer has this one unique number, which tells a feature read twice from a new one.
  const key = fields.find(({ name }) => /^objectid$/i.test(name))?.name ?? null
  const collected = collector(plan, key, host)
  /** One request for part of the area, in whatever order the server likes. */
  async function read(part: Box, count: number) {
    const page = (await ask({
      request: 'GetFeature',
      srsName: `EPSG:${epsg}`,
      bbox: [...part, 'EPSG:3005'].join(','),
      count: String(count),
    })) as WfsPage
    const rows = page.features ?? []
    const said = /(\d+)$/.exec(page.crs?.properties?.name ?? '')?.[1]
    // CRS84 is longitude and latitude under another name.
    if (rows.length && said && Number(said) !== epsg && !(epsg === 4326 && /CRS84$/i.test(page.crs!.properties!.name!)))
      throw new ServiceError(
        'service',
        `${host} answered in EPSG:${said} instead of EPSG:${epsg}, so it was not used.`,
        host,
      )
    const counted = Number(page.numberMatched ?? NaN)
    const matched = Number.isFinite(counted) ? counted : null
    collected.add(rows.map(({ geometry, properties: row }) => ({ geometry, properties: row ?? {} })))
    return { matched, all: matched === null ? rows.length < count : rows.length >= matched }
  }
  const first = await read(albers, key ? Math.min(plan.page, cap) : cap)
  const { matched } = first
  options.onProgress?.(collected.read, matched)
  /*
   * What does not fit one answer is read in smaller areas. Pages of one list would need the server to sort it, and
   * DataBC's does not finish that for a table as large as the forest inventory, even for a box that holds a hundred.
   */
  let whole = first.all
  const done = () => collected.read >= cap || (matched !== null && collected.read >= matched)
  const waiting = whole || !key ? [] : split(albers, matched, plan.page).map((part) => ({ part, depth: 1 }))
  if (waiting.length) whole = true
  while (waiting.length && !done()) {
    const { part, depth } = waiting.shift()!
    // Where features crowd together, larger answers get there sooner than ever smaller areas. Many in one spot can't
    // be told apart by area at all, so in the end that spot is asked for whole.
    const last = depth > DEEPEST
    const size = last ? cap : Math.min(cap, plan.page * 2 ** (depth - 1))
    const found = await read(part, size)
    options.onProgress?.(collected.read, matched)
    if (found.all) continue
    if (last) whole = false
    else waiting.unshift(...split(part, found.matched, size).map((each) => ({ part: each, depth: depth + 1 })))
  }
  return {
    features: { type: 'FeatureCollection', features: collected.features },
    epsg,
    fields,
    key,
    matched,
    truncated: matched === null ? !whole || waiting.length > 0 || collected.read >= cap : collected.read < matched,
    withoutShape: collected.withoutShape,
  }
}
/** How often an area is divided again before it is asked for whole. */
const DEEPEST = 4
/** The area in equal parts, enough of them for each to fit one page with some room, two by two at least. */
function split([west, south, east, north]: Box, matched: number | null, page: number): Box[] {
  const n = Math.min(8, Math.max(2, Math.ceil(Math.sqrt((1.5 * (matched ?? 0)) / page))))
  const x = (i: number) => (i === n ? east : west + ((east - west) * i) / n)
  const y = (i: number) => (i === n ? north : south + ((north - south) * i) / n)
  return Array.from({ length: n * n }, (_, i): Box => {
    const column = i % n
    const row = Math.floor(i / n)
    return [x(column), y(row), x(column + 1), y(row + 1)]
  })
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
export type LayerAbout = EsriAbout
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
  const about = options.about ?? ((await requestJson(withParams(url, { f: 'json' }), options)) as EsriAbout)
  const problem = unreadable(about, host, options.rows)
  if (problem) throw problem
  const columns = about.fields ?? []
  const fields = fieldsOf(about)
  const key = keyOf(about)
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
      outFields: '*',
      outSR: String(epsg),
      // To a millimetre or less. More digits than that make an answer nearly twice as long.
      geometryPrecision: String(options.detail ? digitsFor(options.detail) : epsg === 4326 ? 8 : 4),
      ...(options.detail ? { maxAllowableOffset: String(options.detail) } : {}),
      returnGeometry: 'true',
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

/** What an ArcGIS service says of a layer or table. */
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
/** What a layer or table of an ArcGIS service holds, before any of it is read. */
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
/** Asks an ArcGIS service about a layer, or reads what it said before. */
export async function describeLayer(
  url: string,
  options: RequestOptions & Pick<LoadOptions, 'about'> = {},
): Promise<LayerDescription> {
  const about = options.about ?? ((await requestJson(withParams(url, { f: 'json' }), options)) as EsriAbout)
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
/** Asks a layer of an ArcGIS service for its fields, and how many features meet a clause and where they are. */
export async function measureLayer(
  url: string,
  options: RequestOptions &
    Pick<LoadOptions, 'where' | 'box' | 'boxEpsg' | 'about'> & {
      /** Milliseconds to wait for a count. 10,000 when left out. */ patience?: number
      /** Whether to ask where they are, too. */ around?: boolean
    } = {},
): Promise<LayerMeasure> {
  const { where, box, boxEpsg = 3005, patience = 10_000, around: asks = true, signal } = options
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
