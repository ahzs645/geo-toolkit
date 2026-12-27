/** Reads a layer of a WFS 2.0 that can answer in GeoJSON, as GeoServer's can. */
import type { Geometry } from 'geojson'
import { ServiceError } from '../credentials/index.js'
import { ALBERS, moveBox, type Box } from './boxes.js'
import { filterOf } from './filter.js'
import { namesOf, type LayerDescription, type LayerMeasure, type LoadedLayer, type LoadOptions, type ServiceField } from './layers.js' // prettier-ignore
import { collector, dimensionOf, withParams, type Plan } from './pages.js'
import type { LayerSource, WfsVersion } from './records.js'
import { requestJson, requestXml, type RequestOptions } from './request.js'
import { thinned } from './thin.js'

export type WfsSource = Extract<LayerSource, { kind: 'wfs' }>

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
/** What a WFS says of a layer, and what its first feature is. */
export type WfsAbout = { properties: WfsProperty[]; dimension: 0 | 1 | 2 | null }
type WfsPage = {
  features?: Array<{ geometry: Geometry | null; properties: Record<string, unknown> | null }>
  numberMatched?: number | string
  /** What older versions call it. */
  totalFeatures?: number | string
  crs?: { properties?: { name?: string } } | null
}

const asked = (source: WfsSource, params: Record<string, string>) =>
  withParams(
    source.url,
    Object.fromEntries(
      Object.entries({
        service: 'WFS',
        version: '2.0.0',
        typeNames: source.typeName,
        ...params,
        ...(source.version && { version: source.version }),
      }) // prettier-ignore
        // Two parameters had other names before 2.0.
        .map(([name, value]) => [(source.version ?? '2.0.0') === '2.0.0' ? name : (older[name] ?? name), value]),
    ),
  )
const older: Record<string, string> = { typeNames: 'typeName', count: 'maxFeatures' }
const JSON_ONLY = { outputFormat: 'application/json' }
const isShape = ({ type }: WfsProperty) => type.startsWith('gml:')

const fieldsOf = ({ properties }: WfsAbout): ServiceField[] =>
  properties
    .filter((property) => !isShape(property))
    .map(({ name, localType }) => ({
      name,
      type: /^objectid$/i.test(name) ? 'integer' : (wfsTypes[localType] ?? 'other'),
    }))
// Every warehouse layer but a few small ones has this one unique number, which tells a feature read twice from a new one.
const keyOf = (fields: ServiceField[]) => fields.find(({ name }) => /^objectid$/i.test(name))?.name ?? null

async function propertiesOf(source: WfsSource, options: RequestOptions): Promise<WfsProperty[]> {
  const about = await requestJson(asked(source, { request: 'DescribeFeatureType', ...JSON_ONLY }), options)
  const properties = (about.featureTypes as Array<{ properties: WfsProperty[] }> | undefined)?.[0]?.properties
  const { host } = new URL(source.url)
  if (!properties?.length) throw new ServiceError('unsupported', `${host} does not describe this layer.`, host)
  return properties
}

/** Its fields, and the kind of shapes it has. Many servers say only that they are shapes, so the first one is looked at. */
export async function describeWfs(
  source: WfsSource,
  options: RequestOptions & { about?: WfsAbout } = {},
): Promise<LayerDescription> {
  let { about } = options
  if (!about) {
    const properties = await propertiesOf(source, options)
    const shape = properties.find(isShape)
    let dimension: WfsAbout['dimension'] = null
    if (shape) {
      dimension = /Point/.test(shape.type) ? 0 : /Curve|Line/.test(shape.type) ? 1 : /Surface|Polygon/.test(shape.type) ? 2 : null // prettier-ignore
      if (dimension === null) {
        const one = { request: 'GetFeature', count: '1', propertyName: shape.name, ...JSON_ONLY }
        const [first] = ((await requestJson(asked(source, one), options)) as WfsPage).features ?? []
        dimension = (first?.geometry && dimensionOf(first.geometry)) ?? null
      }
    }
    about = { properties, dimension }
  }
  const { host } = new URL(source.url)
  const fields = fieldsOf(about)
  return {
    table: false,
    dimension: about.dimension,
    key: keyOf(fields),
    ...(about.dimension === null
      ? { unreadable: new ServiceError('unsupported', `${host} has no points, lines or areas in this layer.`, host) }
      : {}),
    about,
    fields,
    extent: null,
    credit: '',
  }
}

/** How many features meet a clause, inside a box where one is given. Null if the server does not say, or not in time. */
export async function measureWfs(
  source: WfsSource,
  options: RequestOptions &
    Pick<LoadOptions, 'where'> & { box?: Box; boxEpsg?: 3005 | 4326; about?: WfsAbout; patience?: number } = {},
): Promise<LayerMeasure> {
  const { where, box, boxEpsg = 3005, patience = 10_000, signal } = options
  const same = await describeWfs(source, options)
  const about = same.about as WfsAbout
  const part = within(about, where, box, boxEpsg, source.version)
  const wait = { ...options, timeoutMs: patience }
  // A server that can't count can still be read.
  const none = () => {
    signal?.throwIfAborted()
    return undefined
  }
  if (source.version === '1.0.0') {
    // The oldest has no request for a count, but servers that answer in JSON say how many there are beside the first.
    const one = asked(source, { request: 'GetFeature', count: '1', ...part, ...JSON_ONLY })
    const total = Number(((await requestJson(one, wait).catch(none)) as WfsPage | undefined)?.totalFeatures ?? NaN)
    return { ...same, count: Number.isFinite(total) ? total : null }
  }
  const answer = await requestXml(asked(source, { request: 'GetFeature', resultType: 'hits', ...part }), wait).catch(none) // prettier-ignore
  const said = /\bnumber(?:Matched|OfFeatures)="(\d+)"/.exec(answer ?? '')?.[1]
  return { ...same, count: said === undefined ? null : Number(said) }
}
/** What a request asks for, by a box, a clause or both. */
function within(
  about: WfsAbout,
  where: string | undefined,
  box: Box | undefined,
  epsg: 3005 | 4326,
  version?: WfsVersion,
): Record<string, string> {
  if (!where?.trim()) return box ? { bbox: [...box, `EPSG:${epsg}`].join(',') } : {}
  const names = about.properties.filter((property) => !isShape(property)).map(({ name }) => name)
  return {
    filter: filterOf(where, { fields: names, geometry: about.properties.find(isShape)?.name, box, epsg, version }),
  }
}

/** A day as GeoServer writes it, with a mark of its time zone that no day needs. */
const day = /^(\d{4}-\d\d-\d\d)Z$/

export async function readWfs(source: WfsSource, plan: Plan): Promise<LoadedLayer> {
  const { box, epsg, cap, options } = plan
  const boxEpsg = plan.boxEpsg ?? epsg
  const { host } = new URL(source.url)
  const known = options.about && 'properties' in options.about ? options.about : undefined
  const about: WfsAbout = known ?? { properties: await propertiesOf(source, options), dimension: null }
  const fields = fieldsOf(about)
  const key = keyOf(fields)
  const wanted = namesOf(fields, key, options)
  const shape = about.properties.find(isShape)?.name
  const only = wanted && [...wanted, ...(options.shapes === false || !shape ? [] : [shape])].join(',')
  const days = fields.filter(({ type }) => type === 'date').map(({ name }) => name)
  const collected = collector(plan, key, host, about.dimension ?? undefined)
  let points = 0
  /** One request for part of the area, in whatever order the server likes. */
  async function read(part: Box | undefined, count: number, from?: number) {
    const page = (await requestJson(
      asked(source, {
        request: 'GetFeature',
        srsName: `EPSG:${epsg}`,
        ...within(about, options.where, part, boxEpsg, source.version),
        ...(only ? { propertyName: only } : {}),
        count: String(count),
        ...(from === undefined ? {} : { startIndex: String(from), sortBy: key! }),
        ...JSON_ONLY,
      }),
      options,
    )) as WfsPage
    const rows = page.features ?? []
    const said = /(\d+)$/.exec(page.crs?.properties?.name ?? '')?.[1]
    // CRS84 is longitude and latitude under another name.
    if (rows.length && said && Number(said) !== epsg && !(epsg === 4326 && /CRS84$/i.test(page.crs!.properties!.name!)))
      throw new ServiceError(
        'service',
        `${host} answered in EPSG:${said} instead of EPSG:${epsg}, so it was not used.`,
        host,
      )
    const counted = Number(page.numberMatched ?? page.totalFeatures ?? NaN)
    const matched = Number.isFinite(counted) ? counted : null
    collected.add(
      rows.map(({ geometry, properties }) => {
        const row = { ...properties }
        for (const name of days) if (typeof row[name] === 'string') row[name] = (row[name] as string).replace(day, '$1')
        if (options.maxPoints && geometry) points += cornersIn(geometry)
        return {
          geometry: geometry && options.detail ? thinned(geometry, options.detail / 2) : geometry,
          properties: row,
        }
      }),
    )
    return { matched, all: matched === null ? rows.length < count : rows.length >= matched }
  }
  // Rows without their shapes are small: many come at once, and any server can sort as many as are wanted here.
  const small = options.shapes === false && !!key && !version10(source)
  const page = small ? Math.max(plan.page, LONG_PAGE) : plan.page
  const first = await read(box, key ? Math.min(page, cap) : cap, small && !options.firstOnly ? 0 : undefined)
  const { matched } = first
  options.onProgress?.(collected.read, matched)
  if (small && !first.all && !options.firstOnly && matched !== null && matched <= cap) {
    const starts = Array.from({ length: Math.ceil(matched / page) - 1 }, (_, i) => (i + 1) * page)
    await Promise.all(starts.map((from) => read(box, page, from).then(() => options.onProgress?.(collected.read, matched)))) // prettier-ignore
  }
  /*
   * What does not fit one answer is read in smaller areas. Pages of one list would need the server to sort it, and
   * DataBC's does not finish that for a table as large as the forest inventory, even for a box that holds a hundred.
   */
  let whole = first.all
  const heavy = () => points >= (options.maxPoints ?? Infinity)
  const done = () => collected.read >= cap || heavy() || (matched !== null && collected.read >= matched)
  const enough =
    whole ||
    !key ||
    (small && done()) ||
    (options.shapes === false && matched !== null && matched > cap) ||
    (options.firstOnly && matched !== null && matched > cap)
  const area: Box = box ?? (epsg === 3005 ? moveBox(ALBERS, 4326, 3005) : [-180, -90, 180, 90])
  const waiting = enough ? [] : split(area, matched, plan.page).map((part) => ({ part, depth: 1 }))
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
    ...(options.rows ? { rows: collected.rows } : {}),
  }
}
const cornersIn = (geometry: Geometry): number => {
  const count = (c: unknown): number => (!Array.isArray(c) ? 0 : typeof c[0] === 'number' ? 1 : c.reduce((n: number, one) => n + count(one), 0)) // prettier-ignore
  return geometry.type === 'GeometryCollection' ? geometry.geometries.reduce((n, one) => n + cornersIn(one), 0) : count(geometry.coordinates) // prettier-ignore
}
/** Rows without shapes in one answer: DataBC gives no more. */
const LONG_PAGE = 10_000
/** The oldest version has no pages. */
const version10 = ({ version }: WfsSource) => version === '1.0.0'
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
