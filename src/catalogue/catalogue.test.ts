import type { Feature } from 'geojson'
import { describe, expect, it } from 'vitest'
import { albersToLngLat } from '../bc-albers.js'
import { createCredentials } from '../credentials/index.js'
import { axisOrder, moveBox } from './boxes.js'
import { fromEsri } from './esri-geometry.js'
import {
  browseServer,
  loadLayer,
  readRecord,
  searchCatalogue,
  serviceLayers,
  type LayerSource,
  type LoadedLayer,
} from './index.js'

// Every record, layer and value here is made up; only the shapes of the answers follow the real services.
const TABLE = 'WHSE_EXAMPLE.SAMPLE_PLOT_SP'
const wms = {
  id: 'r-wms',
  name: 'WMS getCapabilities request',
  format: 'wms',
  bcdc_type: 'webservice',
  object_name: TABLE,
  url: `https://openmaps.gov.bc.ca/geo/pub/${TABLE}/ows?service=WMS&request=GetCapabilities`,
}
const order = {
  id: 'r-order',
  name: 'BC Geographic Warehouse Custom Download',
  format: 'multiple',
  bcdc_type: 'geographic',
  url: '',
}
const zip = {
  id: 'r-zip',
  name: 'Plots',
  format: 'fgdb',
  bcdc_type: 'geographic',
  url: 'https://files.example.org/plots.zip',
}
const guide = {
  id: 'r-doc',
  name: 'Guide',
  format: 'pdf',
  bcdc_type: 'document',
  url: 'https://files.example.org/guide.pdf',
}
const record = (over: object = {}) => ({
  id: 'abc',
  name: 'sample-plots',
  title: 'Sample Plots',
  notes: 'Made up.',
  license_title: 'Open Government Licence - British Columbia',
  license_url: 'https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc',
  view_audience: 'Public',
  download_audience: 'Public',
  security_class: 'PUBLIC',
  record_last_modified: '2026-12-01',
  metadata_modified: '2026-12-02T10:00:00.000000',
  organization: { title: 'Example Branch' },
  contacts: [{ name: 'Someone', email: 'someone@example.org' }],
  resources: [guide, order, zip, wms],
  ...over,
})
const wfs: LayerSource = {
  kind: 'wfs',
  url: `https://openmaps.gov.bc.ca/geo/pub/${TABLE}/wfs`,
  typeName: 'pub:' + TABLE,
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
/** Answers each request with a function of its address, and remembers what was asked. */
function mock(answer: (url: URL) => Response | Promise<Response>) {
  const asked: URL[] = []
  return {
    asked,
    access: {
      fetch: async (url: string, init?: RequestInit) => {
        init?.signal?.throwIfAborted()
        asked.push(new URL(url))
        return answer(asked.at(-1)!)
      },
    },
  }
}

describe('records', () => {
  it('sorts the ways in by use, with WFS worked out from the WMS', () => {
    const read = readRecord(record())
    expect(read.resources.map(({ id, use }) => [id, use])).toEqual([
      ['r-wms', 'service'],
      ['r-zip', 'file'],
      ['r-order', 'order'],
      ['r-doc', 'page'],
    ])
    expect(read.resources[0].source).toEqual(wfs)
    expect(read).toMatchObject({
      access: 'open',
      modified: '2026-12-01',
      organization: 'Example Branch',
      licence: { title: 'Open Government Licence - British Columbia' },
      url: 'https://catalogue.data.gov.bc.ca/dataset/sample-plots',
    })
    expect(JSON.stringify(read)).not.toContain('someone@example.org')
  })

  it.each([
    [{ view_audience: 'Government', download_audience: 'Government' }, 'restricted', 'Only Government can view'],
    [{ download_audience: 'Government' }, 'restricted', 'only Government can download'],
    [{ download_audience: 'Not downloadable' }, 'not-downloadable', 'Not downloadable'],
    [{ resources: [order, guide] }, 'order-only', 'By order only'],
    [{ resources: [zip] }, 'files', 'Download the file'],
    [{ resources: [guide] }, 'no-data', 'no layer'],
    [{ download_audience: 'NA' }, 'no-data', 'no layer'],
    [{ download_audience: undefined }, 'restricted', 'Not stated'],
  ])('says plainly when %j cannot simply be loaded', (over, access, note) => {
    const read = readRecord(record(over))
    expect(read.access).toBe(access)
    expect(read.accessNote).toContain(note)
    expect(read.resources.every(({ use }) => use !== 'service')).toBe(true)
  })

  it('accepts ArcGIS addresses it can read, and no unsafe links', () => {
    const uses = (url: string) =>
      readRecord(record({ resources: [{ id: 'a', name: 'A', format: 'arcgis_rest', url }] })).resources[0]
    expect(uses('https://maps.example.org/arcgis/rest/services/A/MapServer/3?f=pjson').source).toEqual({
      kind: 'arcgis',
      url: 'https://maps.example.org/arcgis/rest/services/A/MapServer/3',
    })
    expect(uses('https://x.maps.arcgis.com/home/item.html?id=0123456789abcdef0123456789abcdef').use).toBe('service')
    expect(uses('https://experience.arcgis.com/experience/0123').use).toBe('page')
    expect(uses('javascript:alert(1)').url).toBeNull()
  })

  it('searches by page, with filters, and words the search server can take', async () => {
    const { asked, access } = mock(() => json({ success: true, result: { count: 41, results: [record()] } }))
    const found = await searchCatalogue('plots: (north', {
      access,
      page: 2,
      layersOnly: true,
      openOnly: true,
      sort: 'title',
    })
    expect(Object.fromEntries(asked[0].searchParams)).toEqual({
      q: 'plots   north',
      fq: 'res_format:(wms OR arcgis_rest) AND view_audience:Public AND download_audience:Public',
      sort: 'title_string asc',
      rows: '10',
      start: '20',
    })
    expect(found).toMatchObject({ total: 41, page: 2, more: true })
    expect(found.records[0].title).toBe('Sample Plots')
  })
})

/** A square plot in BC Albers, `n` of them along a line. */
const square = (n: number) => {
  const x = 1_200_000 + n * 10
  return [
    [
      [x, 1_000_000],
      [x + 5, 1_000_000],
      [x + 5, 1_000_005],
      [x, 1_000_005],
      [x, 1_000_000],
    ],
  ]
}
const described = json({
  featureTypes: [
    {
      properties: [
        { name: 'PLOT_NAME', type: 'xsd:string', localType: 'string' },
        { name: 'SHAPE', type: 'gml:Geometry', localType: 'Geometry' },
        { name: 'OBJECTID', type: 'xsd:number', localType: 'number' },
      ],
    },
  ],
})
const box = {
  box: [1_199_000, 999_000, 1_210_000, 1_001_000] as [number, number, number, number],
  boxEpsg: 3005 as const,
}

/** Plots along a line, or `stacked` all in one place, given in another order at each request as an unsorted table may be. */
function geoserver(
  total: number,
  over: {
    crs?: string
    swap?: boolean
    key?: boolean
    epsg4326?: boolean
    uncounted?: boolean
    stacked?: boolean
  } = {},
) {
  let asked = 0
  return mock(({ searchParams: q }) => {
    if (q.get('request') === 'DescribeFeatureType') {
      return over.key === false
        ? json({ featureTypes: [{ properties: [{ name: 'PLOT_NAME', type: 'xsd:string', localType: 'string' }] }] })
        : described.clone()
    }
    const [west, , east] = q.get('bbox')!.split(',').map(Number)
    const met = Array.from({ length: total }, (_, i) => i + 1).filter((n) => {
      const x = square(over.stacked ? 1 : n)[0][0][0]
      return over.epsg4326 || (x <= east && x + 5 >= west)
    })
    const turn = asked++ % (met.length || 1)
    const rows = [...met.slice(turn), ...met.slice(0, turn)].slice(0, Number(q.get('count')))
    const place = (p: number[]) => (over.epsg4326 ? albersToLngLat(p[0], p[1]) : p)
    return json({
      type: 'FeatureCollection',
      numberMatched: over.uncounted ? 'unknown' : met.length,
      crs: rows.length
        ? { type: 'name', properties: { name: over.crs ?? `urn:ogc:def:crs:${q.get('srsName')!.replace(':', '::')}` } }
        : null,
      features: rows.map((n) => ({
        type: 'Feature',
        id: `x.fid-${Math.random()}`,
        geometry: {
          type: 'Polygon',
          coordinates: square(over.stacked ? 1 : n).map((ring) =>
            ring.map(place).map((p) => (over.swap ? [p[1], p[0]] : p)),
          ),
        },
        properties: { PLOT_NAME: 'Plot ' + n, OBJECTID: n },
      })),
    })
  })
}

describe('WFS', () => {
  const ids = (layer: LoadedLayer) => layer.features.features.map(({ id }) => Number(id)).sort((a, b) => a - b)
  const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

  it('reads what fits one answer with one request, in BC Albers', async () => {
    const { asked, access } = geoserver(9)
    const layer = await loadLayer(wfs, { ...box, access, pageSize: 10 })
    expect(layer).toMatchObject({ epsg: 3005, key: 'OBJECTID', matched: 9, truncated: false })
    expect(ids(layer)).toEqual(upTo(9))
    expect(layer.features.features.find(({ id }) => id === 1)!.geometry).toEqual({
      type: 'Polygon',
      coordinates: square(1),
    })
    expect(layer.fields).toEqual([
      { name: 'PLOT_NAME', type: 'text' },
      { name: 'OBJECTID', type: 'integer' },
    ])
    expect(asked).toHaveLength(2)
    expect(Object.fromEntries(asked[1].searchParams)).toMatchObject({
      srsName: 'EPSG:3005',
      bbox: '1199000,999000,1210000,1001000,EPSG:3005',
      count: '10',
    })
  })

  it('reads more than one answer by area, never by sorting, with nothing twice and nothing missed', async () => {
    const { asked, access } = geoserver(250)
    const progress: Array<[number, number | null]> = []
    const layer = await loadLayer(wfs, { ...box, access, pageSize: 10, onProgress: (...p) => progress.push(p) })
    expect(ids(layer)).toEqual(upTo(250))
    expect(layer).toMatchObject({ matched: 250, truncated: false })
    expect(asked.some(({ searchParams: q }) => q.has('sortBy') || q.has('startIndex'))).toBe(false)
    expect(progress[0]).toEqual([10, 250])
    expect(progress.at(-1)).toEqual([250, 250])
  })

  it('does the same for a server that does not count', async () => {
    const layer = await loadLayer(wfs, { ...box, access: geoserver(35, { uncounted: true }).access, pageSize: 10 })
    expect(ids(layer)).toEqual(upTo(35))
    expect(layer).toMatchObject({ matched: null, truncated: false })
  })

  it('asks for features that lie in one spot together', async () => {
    const { asked, access } = geoserver(35, { stacked: true })
    const layer = await loadLayer(wfs, { ...box, access, pageSize: 10 })
    expect(ids(layer)).toEqual(upTo(35))
    expect(asked.length).toBeLessThan(60)
  })

  it('stops at the cap and says how many there were', async () => {
    const layer = await loadLayer(wfs, { ...box, access: geoserver(25).access, pageSize: 10, maxFeatures: 12 })
    expect(new Set(ids(layer)).size).toBe(12)
    expect(layer).toMatchObject({ matched: 25, truncated: true })
  })

  it('reads one page, and admits it, when nothing orders the features', async () => {
    const { asked, access } = geoserver(25, { key: false })
    const layer = await loadLayer(wfs, { ...box, access, maxFeatures: 20 })
    expect(asked).toHaveLength(2)
    expect(asked[1].searchParams.has('startIndex')).toBe(false)
    expect(layer).toMatchObject({ key: null, truncated: true, matched: 25 })
  })

  it('asks with a BC Albers box even for a longitude and latitude one', async () => {
    const { asked, access } = geoserver(3, { epsg4326: true })
    const layer = await loadLayer(wfs, { box: moveBox(box.box, 3005, 4326), boxEpsg: 4326, epsg: 4326, access })
    expect(asked[1].searchParams.get('bbox')).toMatch(/,EPSG:3005$/)
    expect(asked[1].searchParams.get('srsName')).toBe('EPSG:4326')
    const [lng, lat] = (layer.features.features[0].geometry as { coordinates: number[][][] }).coordinates[0][0]
    expect([Math.round(lng), Math.round(lat)]).toEqual([-123, 54])
  })

  it('puts latitude-first answers right, and refuses another system or place', async () => {
    const options = { box: moveBox(box.box, 3005, 4326), boxEpsg: 4326 as const, epsg: 4326 as const }
    const swapped = await loadLayer(wfs, { ...options, access: geoserver(1, { epsg4326: true, swap: true }).access })
    expect((swapped.features.features[0].geometry as { coordinates: number[][][] }).coordinates[0][0][0]).toBeLessThan(
      -100,
    )
    await expect(
      loadLayer(wfs, { ...box, access: geoserver(1, { crs: 'urn:ogc:def:crs:EPSG::26910' }).access }),
    ).rejects.toThrow('EPSG:26910 instead of EPSG:3005')
    await expect(loadLayer(wfs, { ...options, access: geoserver(1).access })).rejects.toThrow('outside the area')
  })

  it('returns an empty layer for an empty box', async () => {
    const layer = await loadLayer(wfs, { ...box, access: geoserver(0).access })
    expect(layer).toMatchObject({ matched: 0, truncated: false, features: { features: [] } })
  })

  it('admits it when the areas together held less than was counted', async () => {
    const { access } = geoserver(20)
    const losing = {
      fetch: async (url: string, init?: RequestInit) => {
        const body = await (await access.fetch(url, init)).json()
        // Plot 20 was deleted while reading.
        if (body.features) body.features = body.features.filter((f: Feature) => f.properties!.OBJECTID !== 20)
        return json(body)
      },
    }
    const layer = await loadLayer(wfs, { ...box, access: losing, pageSize: 10 })
    expect(ids(layer)).toEqual(upTo(19))
    expect(layer).toMatchObject({ matched: 20, truncated: true })
  })

  it('stops between pages', async () => {
    const stop = new AbortController()
    const { asked, access } = geoserver(100)
    const reading = loadLayer(wfs, {
      ...box,
      access,
      pageSize: 10,
      signal: stop.signal,
      onProgress: () => stop.abort(),
    })
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
    expect(asked).toHaveLength(2)
  })
})

const item: LayerSource = {
  kind: 'arcgis',
  url: 'https://x.maps.arcgis.com/home/item.html?id=0123456789abcdef0123456789abcdef',
}
const service = 'https://maps.example.org/arcgis/rest/services/Plots/MapServer'
function arcgis(
  total: number,
  over: { wkid?: number; about?: object; count?: Response; /** Fails for longer pages. */ most?: number } = {},
) {
  return mock((url) => {
    const q = url.searchParams
    if (url.pathname.includes('/content/items/')) return json({ type: 'Map Service', url: service })
    if (url.pathname.endsWith('/MapServer'))
      return json({
        layers: [
          { id: 0, name: 'All', subLayerIds: [1, 2], type: 'Group Layer' },
          { id: 1, name: 'Plots', subLayerIds: null, geometryType: 'esriGeometryPolygon' },
          { id: 2, name: 'Trails', subLayerIds: null, geometryType: 'esriGeometryPolyline' },
        ],
      })
    if (!url.pathname.endsWith('/query'))
      return json({
        type: 'Feature Layer',
        capabilities: 'Map,Query,Data',
        maxRecordCount: 10,
        fields: [
          { name: 'OBJECTID', type: 'esriFieldTypeOID' },
          { name: 'VISITED', type: 'esriFieldTypeDate' },
          { name: 'SHAPE', type: 'esriFieldTypeGeometry' },
        ],
        advancedQueryCapabilities: { supportsPagination: true },
        ...over.about,
      })
    if (q.get('returnCountOnly')) return over.count?.clone() ?? json({ count: total })
    if (Number(q.get('resultRecordCount')) > (over.most ?? Infinity))
      return json({ error: { code: 500, message: 'Error performing query operation' } })
    const start = Number(q.get('resultOffset') ?? 0)
    const rows = Array.from(
      { length: Math.min(Number(q.get('resultRecordCount') ?? 10), total - start) },
      (_, i) => start + i + 1,
    )
    return json({
      spatialReference: {
        wkid: 102190,
        latestWkid: 3005,
        ...(over.wkid && { wkid: over.wkid, latestWkid: over.wkid }),
      },
      exceededTransferLimit: start + rows.length < total,
      features: rows.map((n) => ({
        attributes: { OBJECTID: n, VISITED: Date.UTC(2026, 0, 2) },
        geometry: { rings: square(n).map((ring) => [...ring].reverse()) },
      })),
    })
  })
}

describe('ArcGIS REST', () => {
  it('finds the layers behind an ArcGIS Online item', async () => {
    const layers = await serviceLayers(item, { access: arcgis(1).access })
    expect(layers).toEqual([
      { name: 'Plots', dimension: 2, source: { kind: 'arcgis', url: service + '/1' } },
      { name: 'Trails', dimension: 1, source: { kind: 'arcgis', url: service + '/2' } },
    ])
    const other = mock(() => json({ type: 'Web Experience', url: 'https://experience.arcgis.com/x' }))
    await expect(serviceLayers(item, other)).rejects.toThrow('Web Experience')
  })

  it('reads every page, whatever the service calls BC Albers', async () => {
    const { asked, access } = arcgis(25)
    const layer = await loadLayer({ kind: 'arcgis', url: service + '/1' }, { ...box, access })
    expect(layer).toMatchObject({ matched: 25, truncated: false, epsg: 3005, key: 'OBJECTID' })
    expect(layer.features.features).toHaveLength(25)
    expect(layer.features.features[0]).toMatchObject({
      id: 1,
      properties: { OBJECTID: 1, VISITED: '2026-01-02T00:00:00.000Z' },
      geometry: { type: 'Polygon', coordinates: square(1) },
    })
    expect(asked.filter((url) => url.searchParams.has('returnCountOnly'))).toHaveLength(1)
  })

  it('does not count when one page was everything', async () => {
    const { asked, access } = arcgis(4)
    expect(await loadLayer({ kind: 'arcgis', url: service + '/1' }, { ...box, access })).toMatchObject({
      matched: 4,
      truncated: false,
    })
    expect(asked).toHaveLength(2)
  })

  it('says it stopped even when the service will not count', async () => {
    const { access } = arcgis(25, { count: json({ error: { code: 500, message: 'no' } }) })
    const layer = await loadLayer({ kind: 'arcgis', url: service + '/1' }, { ...box, access, maxFeatures: 15 })
    expect(layer).toMatchObject({ matched: null, truncated: true })
    expect(layer.features.features).toHaveLength(15)
  })

  it('stops after the page that brings its shapes to a number of points', async () => {
    const { access } = arcgis(25)
    const layer = await loadLayer({ kind: 'arcgis', url: service + '/1' }, { ...box, access, maxPoints: 60 })
    expect(layer).toMatchObject({ matched: 25, truncated: true })
    // Five points each, so the second page is a short one.
    expect(layer.features.features).toHaveLength(12)
  })

  it('asks for smaller pages where a service fails with long ones, and says why where it fails with those too', async () => {
    const read = (most: number) =>
      loadLayer({ kind: 'arcgis', url: service + '/1' }, { ...box, access: arcgis(25, { most }).access })
    const layer = await read(4)
    expect(layer).toMatchObject({ matched: 25, truncated: false })
    expect(layer.features.features).toHaveLength(25)
    await expect(read(0)).rejects.toThrow('Error performing query operation')
  })

  it('takes one page from a service without paging, and says there was more', async () => {
    const { access } = arcgis(25, { about: { advancedQueryCapabilities: { supportsPagination: false } } })
    const layer = await loadLayer({ kind: 'arcgis', url: service + '/1' }, { ...box, access })
    expect(layer).toMatchObject({ matched: 25, truncated: true })
    expect(layer.features.features).toHaveLength(10)
  })

  it('refuses another system, a whole service and pictures', async () => {
    const one = { kind: 'arcgis' as const, url: service + '/1' }
    await expect(loadLayer(one, { ...box, access: arcgis(1, { wkid: 102100 }).access })).rejects.toThrow(
      '102100 instead',
    )
    await expect(loadLayer({ kind: 'arcgis', url: service }, { ...box, access: arcgis(1).access })).rejects.toThrow(
      'several layers',
    )
    await expect(
      loadLayer(one, { ...box, access: arcgis(1, { about: { type: 'Raster Layer' } }).access }),
    ).rejects.toThrow('pictures only')
  })
})

describe('browsing a server', () => {
  it('lists the layers of a WFS by their titles', async () => {
    const xml = `<?xml version="1.0"?><wfs:WFS_Capabilities><FeatureTypeList>
      <FeatureType><Name>ex:plots</Name><Title>Plots &amp; stands</Title></FeatureType>
      <FeatureType><Name>ex:trails</Name></FeatureType></FeatureTypeList></wfs:WFS_Capabilities>`
    const { asked, access } = mock(() => new Response(xml))
    const layers = await browseServer(
      { kind: 'wfs', url: 'https://maps.example.org/geo/wfs', typeName: '' },
      { access },
    )
    expect(layers.map(({ name }) => name)).toEqual(['Plots & stands', 'ex:trails'])
    expect(layers[0].source).toEqual({ kind: 'wfs', url: 'https://maps.example.org/geo/wfs', typeName: 'ex:plots' })
    expect(asked[0].searchParams.get('request')).toBe('GetCapabilities')
    await expect(
      browseServer(
        { ...wfs },
        mock(() => new Response('<html>Sign in</html>')),
      ),
    ).rejects.toMatchObject({ code: 'service' })
  })
  it('opens ArcGIS folders and services level by level', async () => {
    const root = 'https://maps.example.org/arcgis/rest/services'
    const { access } = mock((url) =>
      json(
        url.pathname.endsWith('/services')
          ? { folders: ['Field'], services: [] }
          : {
              folders: [],
              services: [
                { name: 'Field/Plots', type: 'MapServer' },
                { name: 'Field/Print', type: 'GPServer' },
              ],
            },
      ),
    )
    const [folder] = await browseServer({ kind: 'arcgis', url: root }, { access })
    expect(folder).toMatchObject({ kind: 'folder', name: 'Field' })
    expect(await browseServer(folder.source, { access })).toEqual([
      { kind: 'service', name: 'Plots', source: { kind: 'arcgis', url: root + '/Field/Plots/MapServer' } },
    ])
  })
})

describe('what services say when they refuse', () => {
  const from = (answer: () => Response | Promise<Response>, options = {}) =>
    searchCatalogue('x', { access: mock(answer).access, ...options })
  it.each([
    [() => json({ error: { code: 499, message: 'Token Required' } }), 'sign-in'],
    [() => json({ error: { code: 498, message: 'Invalid Token' } }), 'sign-in'],
    [() => json({ error: { code: 403, message: 'no' } }), 'forbidden'],
    [() => new Response('', { status: 401 }), 'sign-in'],
    [() => json({ message: 'Upstream service error' }, 500), 'service'],
    [() => Promise.reject(new TypeError('Failed to fetch')), 'unreachable'],
  ])('names the kind of refusal', async (answer, code) => {
    await expect(from(answer)).rejects.toMatchObject({ name: 'ServiceError', code, host: 'catalogue.data.gov.bc.ca' })
  })

  it('quotes a GeoServer report in one line', async () => {
    const xml =
      '<ows:ExceptionReport><ows:Exception><ows:ExceptionText>Unknown\n   layer</ows:ExceptionText></ows:Exception></ows:ExceptionReport>'
    await expect(from(() => new Response(xml, { status: 400 }))).rejects.toThrow(
      'catalogue.data.gov.bc.ca said: Unknown layer',
    )
  })

  it('gives up on a slow answer', async () => {
    const access = {
      fetch: (_: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) =>
          init!.signal!.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))),
        ),
    }
    await expect(searchCatalogue('x', { access, timeoutMs: 5 })).rejects.toMatchObject({ code: 'timeout' })
  })

  it('hides a credential the service repeats', async () => {
    const access = createCredentials({
      fetch: async (_, init) =>
        json({ error: { code: 400, message: 'Bad header ' + new Headers(init?.headers).get('authorization') } }),
    })
    await access.set('https://catalogue.data.gov.bc.ca', { kind: 'bearer', token: 'made-up-secret-77' })
    await expect(searchCatalogue('x', { access })).rejects.toThrow('Bad header Bearer [hidden]')
  })
})

describe('geometry', () => {
  const ring = (x: number, y: number, size: number, clockwise: boolean) => {
    const out = [
      [x, y],
      [x, y + size],
      [x + size, y + size],
      [x + size, y],
      [x, y],
    ]
    return clockwise ? out : out.reverse()
  }
  it('gives each hole to the ring it cuts', () => {
    const island = ring(3, 3, 2, true)
    const shape = fromEsri({ rings: [ring(0, 0, 10, true), ring(2, 2, 4, false), island, ring(20, 0, 5, true)] })
    expect(shape?.type).toBe('MultiPolygon')
    const parts = (shape as { coordinates: number[][][][] }).coordinates
    expect(parts.map((part) => part.length).sort()).toEqual([1, 1, 2])
    expect(parts.find((part) => part.length === 2)![1]).toEqual([...ring(2, 2, 4, false)].reverse())
  })
  it('keeps a ring drawn the wrong way round, and nothing for an empty shape', () => {
    expect(fromEsri({ rings: [ring(0, 0, 1, false)] })).toEqual({
      type: 'Polygon',
      coordinates: [ring(0, 0, 1, false)],
    })
    expect([fromEsri({ rings: [] }), fromEsri({ x: 'NaN', y: 'NaN' }), fromEsri(null)]).toEqual([null, null, null])
    expect(
      fromEsri({
        paths: [
          [
            [0, 0],
            [1, 1],
          ],
        ],
      })?.type,
    ).toBe('LineString')
    expect(fromEsri({ x: 1, y: 2 })).toEqual({ type: 'Point', coordinates: [1, 2] })
  })
  it('covers a longitude and latitude box, curves included', () => {
    const [west, south, east, north] = moveBox([-124, 54, -122, 55], 4326, 3005)
    for (const [x, y] of [
      [-123, 54],
      [-124, 55],
      [-122, 54.5],
    ]) {
      const inside = moveBox([x, y, x + 1e-9, y + 1e-9], 4326, 3005)
      expect(inside[0]).toBeGreaterThanOrEqual(west - 1e-3)
      expect(inside[1]).toBeGreaterThanOrEqual(south - 1)
      expect(inside[2]).toBeLessThanOrEqual(east + 1e-3)
      expect(inside[3]).toBeLessThanOrEqual(north + 1e-3)
    }
    expect(axisOrder({ type: 'Point', coordinates: [54, -123] }, [-124, 53, -122, 55])).toBe('swapped')
    // ArcGIS gives a neighbour too, as the box is larger in the system of its layer. Half a world away is a mistake.
    expect(axisOrder({ type: 'Point', coordinates: [-114.3, 49.1] }, [-112.5, 48.9, -101.2, 55.8])).toBe('beside')
    expect(axisOrder({ type: 'Point', coordinates: [10, 10] }, [-124, 53, -122, 55])).toBe('elsewhere')
  })
})
