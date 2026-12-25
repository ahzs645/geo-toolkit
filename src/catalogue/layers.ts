/**
 * Reads the features of a published layer inside a box, from a WFS or an ArcGIS REST service, some at a time.
 *
 * The box always travels in BC Albers: DataBC's WFS does not finish a longitude and latitude box. Features come
 * back in the system asked for, which is checked against what the server says and where the shapes really lie.
 * A read that stops at the cap, or that the service cut short, says so.
 */
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { ServiceError } from '../credentials/index.js'
import { axisOrder, moveBox, swapAxes, type Box, type LayerEpsg } from './boxes.js'
import { fromEsri, type EsriGeometry } from './esri-geometry.js'
import { requestJson, requestXml, type RequestOptions } from './request.js'
import type { LayerSource } from './records.js'

export type { Box, LayerEpsg } from './boxes.js'

export type ServiceField = { name: string; type: 'text' | 'integer' | 'number' | 'date' | 'other' }

/** One layer that can be read, with the name its service gives it. */
export type ServiceLayer = { name: string; source: LayerSource; dimension: 0 | 1 | 2 | null }

export type LoadOptions = RequestOptions & {
  box: Box
  /** The system `box` is in. */
  boxEpsg: LayerEpsg
  /** The system the features should come back in. BC Albers when left out. */
  epsg?: LayerEpsg
  /** Stops here and reports it. 5,000 when left out. */
  maxFeatures?: number
  /** Features per request. 1,000 when left out, or the service's own limit if lower. */
  pageSize?: number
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
}

const PAGE = 1000
const CAP = 5000
const ITEM = /\/home\/item\.html$/

function withParams(base: string, params: Record<string, string>) {
  const url = new URL(base)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  return url.href
}

const dimensions: Record<string, 0 | 1 | 2> = {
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
  const { box, epsg = 3005 } = options
  if (!(box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3]))
    throw new RangeError('The box needs west, south, east and north, in that order.')
  const albers = moveBox(box, options.boxEpsg, 3005)
  if (!albers.every(Number.isFinite)) throw new RangeError('This box has no place in BC Albers.')
  const plan: Plan = {
    albers,
    expected: moveBox(albers, 3005, epsg),
    epsg,
    cap: Math.max(1, Math.floor(options.maxFeatures ?? CAP)),
    page: Math.max(1, Math.floor(options.pageSize ?? PAGE)),
    options,
  }
  return source.kind === 'wfs' ? readWfs(source, plan) : readArcgis(source.url, plan)
}

type Plan = { albers: Box; expected: Box; epsg: LayerEpsg; cap: number; page: number; options: LoadOptions }

/** Collects pages up to the cap: checks where they lie, drops repeats, and counts what it is given. */
function collector(plan: Plan, key: string | null, host: string) {
  const features: Array<Feature<Geometry>> = []
  const seen = new Set<string | number>()
  let order: 'straight' | 'swapped' | undefined
  let withoutShape = 0
  return {
    features,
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
          continue
        }
        if (!order) {
          const found = axisOrder(geometry, plan.expected)
          if (found === 'elsewhere')
            throw new ServiceError(
              'service',
              `${host} answered with shapes outside the area asked for, so they were not used.`,
              host,
            )
          order = found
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

async function readWfs(source: Extract<LayerSource, { kind: 'wfs' }>, plan: Plan): Promise<LoadedLayer> {
  const { albers, epsg, cap, options } = plan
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

type EsriAbout = {
  type?: string
  capabilities?: string
  maxRecordCount?: number
  objectIdField?: string
  fields?: Array<{ name: string; type: string }>
  advancedQueryCapabilities?: { supportsPagination?: boolean }
  supportsPagination?: boolean
}
type EsriPage = {
  features?: Array<{ attributes: Record<string, unknown>; geometry?: EsriGeometry }>
  exceededTransferLimit?: boolean
  spatialReference?: { wkid?: number; latestWkid?: number }
}

async function readArcgis(url: string, plan: Plan): Promise<LoadedLayer> {
  const { albers, epsg, cap, options } = plan
  const { host, pathname } = new URL(url)
  if (!/\/\d+$/.test(pathname))
    throw new ServiceError('unsupported', 'This is a service with several layers. Choose one of them.', host)
  const about = (await requestJson(withParams(url, { f: 'json' }), options)) as EsriAbout
  if (about.type !== 'Feature Layer' || !/\bQuery\b/i.test(about.capabilities ?? ''))
    throw new ServiceError('unsupported', `${host} shows this layer as pictures only, with no features to read.`, host)
  const columns = about.fields ?? []
  const fields = columns
    .filter(({ type }) => type !== 'esriFieldTypeGeometry')
    .map(({ name, type }) => ({ name, type: esriTypes[type] ?? ('other' as const) }))
  const key = about.objectIdField ?? columns.find(({ type }) => type === 'esriFieldTypeOID')?.name ?? null
  const dates = columns.filter(({ type }) => type === 'esriFieldTypeDate').map(({ name }) => name)
  const pages = !!key && !!(about.advancedQueryCapabilities?.supportsPagination ?? about.supportsPagination)
  const ask = (params: Record<string, string>) =>
    requestJson(
      withParams(url + '/query', {
        where: '1=1',
        geometry: albers.join(','),
        geometryType: 'esriGeometryEnvelope',
        inSR: '3005',
        spatialRel: 'esriSpatialRelIntersects',
        f: 'json',
        ...params,
      }),
      options,
    )
  let matched: number | null = null
  let counting: Promise<void> | undefined
  const collected = collector(plan, key, host)
  const size = Math.min(plan.page, about.maxRecordCount || PAGE)
  let start = 0
  let more = false
  for (;;) {
    const page = (await ask({
      outFields: '*',
      outSR: String(epsg),
      returnGeometry: 'true',
      returnZ: 'false',
      returnM: 'false',
      ...(pages
        ? { orderByFields: key!, resultOffset: String(start), resultRecordCount: String(Math.min(size, cap - start)) }
        : {}),
    })) as EsriPage
    const rows = page.features ?? []
    const said = page.spatialReference
    if (rows.length && ![said?.latestWkid, said?.wkid].some((id) => id !== undefined && esriSame[epsg].includes(id)))
      throw new ServiceError(
        'service',
        `${host} answered in ${said?.latestWkid ?? said?.wkid ?? 'an unnamed system'} instead of EPSG:${epsg}, so it was not used.`,
        host,
      )
    const room = rows.slice(0, cap - start)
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
    if (!pages || !more || !added || start >= cap) break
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
  }
}
