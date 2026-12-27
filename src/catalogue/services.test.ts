import { describe, expect, it } from 'vitest'
import { browseServer, browseWcs, browseWms, browseWmts, createLiveLayer, describeLayer, filterOf, loadLayer, measureLayer, readCoverage, wmsInfo, wmsTiles, type LayerSource, type LiveState } from './index.js' // prettier-ignore
import { moveBox, type Box } from './boxes.js'
import { thinPath, thinned } from './thin.js'

// Made-up servers; only the shapes of their answers follow real ones.
const json = (body: unknown) => new Response(JSON.stringify(body))
const xml = (body: string) => new Response('<?xml version="1.0"?>' + body)
function site(answer: (url: URL) => Response) {
  const asked: URL[] = []
  return { asked, access: { fetch: async (address: string) => (asked.push(new URL(address)), answer(asked.at(-1)!)) } }
}
const settled = async (states: LiveState[], when: (s: LiveState) => boolean) => {
  for (let i = 0; i < 200 && !(states.length && when(states.at(-1)!)); i++) await new Promise((r) => setTimeout(r, 20))
  return states.at(-1)!
}

describe('a WFS asked in an older version', () => {
  const url = 'https://maps.example.org/ows'
  const listed = (version: string) =>
    version === '1.0.0'
      ? '<FeatureType><Name>ex:plots</Name><Title>Plots</Title><SRS>EPSG:3005</SRS><LatLongBoundingBox minx="-125" miny="50" maxx="-120" maxy="55"/></FeatureType>'
      : '<wfs:FeatureType><wfs:Name>ex:plots</wfs:Name><wfs:Title>Plots</wfs:Title><wfs:DefaultSRS>urn:x-ogc:def:crs:EPSG:3005</wfs:DefaultSRS><ows:WGS84BoundingBox><ows:LowerCorner>-125 50</ows:LowerCorner><ows:UpperCorner>-120 55</ows:UpperCorner></ows:WGS84BoundingBox></wfs:FeatureType>'
  const make = () =>
    site(({ searchParams: q }) => {
      if (q.get('request') === 'GetCapabilities') return xml(`<WFS_Capabilities>${listed(q.get('version')!)}</WFS_Capabilities>`) // prettier-ignore
      if (q.get('request') === 'DescribeFeatureType') return json({ featureTypes: [{ properties: [{ name: 'KIND', type: 'xsd:string', localType: 'string' }, { name: 'LONG', type: 'xsd:string', localType: 'string' }, { name: 'OBJECTID', type: 'xsd:number', localType: 'number' }, { name: 'SHAPE', type: 'gml:Point', localType: 'Point' }] }] }) // prettier-ignore
      if (q.get('resultType') === 'hits') return xml('<wfs:FeatureCollection numberOfFeatures="7"/>')
      return json({ totalFeatures: 7, features: [{ geometry: { type: 'Point', coordinates: [-123, 52] }, properties: { KIND: 'odd', OBJECTID: 1 } }] }) // prettier-ignore
    })
  it.each(['1.1.0', '1.0.0'] as const)('lists, counts and reads by the names of %s', async (version) => {
    const { access, asked } = make()
    const [plots] = await browseServer({ kind: 'wfs', url, typeName: '', version }, { access })
    expect(plots).toMatchObject({ name: 'Plots', extent: [-125, 50, -120, 55], epsg: 3005, source: { version } })
    expect((await measureLayer(plots.source, { access })).count).toBe(7)
    const box = { box: [-124, 51, -122, 53] as [number, number, number, number], boxEpsg: 4326 as const, epsg: 4326 as const } // prettier-ignore
    await loadLayer(plots.source, { access, where: "KIND = 'odd'", fields: ['kind'], ...box, maxFeatures: 3 })
    const q = asked.at(-1)!.searchParams
    expect([q.get('version'), q.get('typeName'), q.get('typeNames'), q.get('maxFeatures'), q.get('count')]).toEqual([version, 'ex:plots', null, '3', null]) // prettier-ignore
    expect(q.get('propertyName')).toBe('KIND,OBJECTID,SHAPE')
    expect(q.get('filter')).toContain('<ogc:PropertyName>KIND</ogc:PropertyName>')
    expect(q.get('filter')).toContain(version === '1.0.0' ? '<gml:Box ' : '<gml:Envelope ')
    expect(q.get('filter')).not.toContain('fes:')
  })
  it('names the escape of LIKE as each version does', () => {
    const like = (version: '2.0.0' | '1.1.0' | '1.0.0') => filterOf("KIND LIKE 'a%'", { fields: ['KIND'], version })
    expect(like('2.0.0')).toContain('<fes:PropertyIsLike wildCard="%" singleChar="_" escapeChar=')
    expect(like('1.1.0')).toContain('<ogc:PropertyIsLike wildCard="%" singleChar="_" escapeChar=')
    expect(like('1.0.0')).toContain(' escape=')
  })
})

describe('fields and shapes that are not wanted', () => {
  it('are not asked of an ArcGIS service, nor kept where it sends them all the same', async () => {
    const url = 'https://gis.example.org/rest/services/A/FeatureServer/0'
    const fields = ['OBJECTID', 'KIND', 'LONG'].map((name) => ({ name, type: name === 'OBJECTID' ? 'esriFieldTypeOID' : 'esriFieldTypeString' })) // prettier-ignore
    const { access, asked } = site(({ pathname }) =>
      json(pathname.endsWith('/query') ? { spatialReference: { wkid: 4326 }, features: [{ attributes: { OBJECTID: 4, KIND: 'a' }, geometry: { x: 1, y: 2 } }] } : { type: 'Feature Layer', capabilities: 'Query', geometryType: 'esriGeometryPoint', objectIdField: 'OBJECTID', fields })) // prettier-ignore
    const read = await loadLayer({ kind: 'arcgis', url }, { access, epsg: 4326, fields: ['KIND', 'gone'], shapes: false, rows: true }) // prettier-ignore
    expect(read.rows).toEqual([{ OBJECTID: 4, KIND: 'a' }])
    expect(asked.at(-1)!.searchParams.get('outFields')).toBe('OBJECTID,KIND')
    expect(asked.at(-1)!.searchParams.get('returnGeometry')).toBe('false')
  })
})

describe('the rows of a WFS layer without their shapes', () => {
  it('come in long pages, all of them once', async () => {
    const { access, asked } = site(({ searchParams: q }) => {
      if (q.get('request') === 'DescribeFeatureType') return json({ featureTypes: [{ properties: [{ name: 'OBJECTID', type: 'xsd:number', localType: 'number' }, { name: 'KIND', type: 'xsd:string', localType: 'string' }] }] }) // prettier-ignore
      const [from, count] = [Number(q.get('startIndex')), Number(q.get('count'))]
      return json({ numberMatched: 23_000, features: Array.from({ length: Math.min(count, 23_000 - from) }, (_, i) => ({ geometry: null, properties: { OBJECTID: from + i, KIND: 'a' } })) }) // prettier-ignore
    })
    const source: LayerSource = { kind: 'wfs', url: 'https://maps.example.org/ows', typeName: 'ex:plots' }
    const read = await loadLayer(source, { access, fields: ['KIND'], shapes: false, rows: true, maxFeatures: 50_000 })
    expect([read.rows!.length, new Set(read.rows!.map((row) => row.OBJECTID)).size, read.truncated]).toEqual([23_000, 23_000, false]) // prettier-ignore
    expect(asked.slice(1).map((u) => [u.searchParams.get('startIndex'), u.searchParams.get('sortBy')])).toEqual([['0', 'OBJECTID'], ['10000', 'OBJECTID'], ['20000', 'OBJECTID']]) // prettier-ignore
    // One with more than is wanted is not read on.
    const more = await loadLayer(source, { access, fields: ['KIND'], shapes: false, rows: true, maxFeatures: 15_000 })
    expect([more.truncated, asked.length]).toEqual([true, 6])
  })
})

describe('a record of a WFS with every field', () => {
  it('is a row without its shape, though the server sends that too', async () => {
    const { access } = site(({ searchParams: q }) =>
      json(
        q.get('request') === 'DescribeFeatureType'
          ? { featureTypes: [{ properties: [{ name: 'OBJECTID', type: 'xsd:number', localType: 'number' }, { name: 'KIND', type: 'xsd:string', localType: 'string' }] }] }
          : { numberMatched: 1, features: [{ geometry: { type: 'Point', coordinates: [1_200_000, 700_000] }, properties: { OBJECTID: 5, KIND: 'a' } }] },
      ),
    ) // prettier-ignore
    const read = await loadLayer({ kind: 'wfs', url: 'https://maps.example.org/ows', typeName: 'ex:plots' }, { access, where: 'OBJECTID IN (5)', shapes: false, rows: true }) // prettier-ignore
    expect([read.rows, read.features.features.length]).toEqual([[{ OBJECTID: 5, KIND: 'a' }], 0])
  })
})

describe('a large WFS layer', () => {
  /** 4,000 lines along a row, with as many corners as asked for. */
  function crowd(corners = 2) {
    const url = 'https://maps.example.org/ows'
    const spots = Array.from({ length: 4000 }, (_, i) => ({ id: i + 1, x: -127.7 + (i % 80) * 0.1, y: 46.5 + Math.floor(i / 80) * 0.1 })) // prettier-ignore
    const { access, asked } = site(({ searchParams: q }) => {
      const said = q.get('bbox')!.split(',')
      const [w, s, e, n] = moveBox(said.slice(0, 4).map(Number) as Box, Number(said[4].slice(5)) as 3005 | 4326, 4326)
      const met = spots.filter(({ x, y }) => x >= w && x <= e && y >= s && y <= n)
      if (q.get('resultType') === 'hits') return xml(`<wfs:FeatureCollection numberMatched="${met.length}"/>`)
      const names = q.get('propertyName')?.split(',') ?? ['A', 'B', 'OBJECTID', 'SHAPE']
      return json({ numberMatched: met.length, features: met.slice(0, Number(q.get('count'))).map(({ id, x, y }) => ({ geometry: { type: 'LineString', coordinates: Array.from({ length: corners }, (_, i) => [x + (0.05 * i) / (corners - 1), y]) }, properties: Object.fromEntries(names.filter((name) => name !== 'SHAPE').map((name) => [name, id])) })) }) // prettier-ignore
    })
    const states: LiveState[] = []
    const property = (name: string) => ({ name, type: name === 'SHAPE' ? 'gml:LineString' : 'xsd:int', localType: 'int' }) // prettier-ignore
    const live = (limits: object, fields?: string[]) => createLiveLayer({ url, typeName: 'ex:lines', dimension: 1, key: 'OBJECTID', epsg: 4326, access, about: { properties: ['A', 'B', 'OBJECTID', 'SHAPE'].map(property), dimension: 1 }, count: 4000, width: 3, limits: { squareShapes: 1500, ...limits }, fields, onChange: (s) => states.push(s) }) // prettier-ignore
    return { asked, live, states, reads: () => asked.filter((u) => !u.searchParams.has('resultType')) }
  }
  const view = { box: [-127.55, 46.65, -119.95, 51.25] as [number, number, number, number], zoom: 5.5 }
  it('is read in parts of a square where the square has too many, and all of it is there', async () => {
    const { live, states, reads } = crowd()
    const layer = live({})
    layer.look('map', view)
    const { cut, features } = await settled(states, (s) => !s.reading && s.features.length > 0)
    layer.dispose()
    expect(cut).toBe(false)
    const seen = features.filter(({ geometry }) => { const [x, y] = (geometry as { coordinates: number[][] }).coordinates[0]; return x > view.box[0] && x < view.box[2] && y > view.box[1] && y < view.box[3] }) // prettier-ignore
    expect(seen.length).toBe(76 * 46)
    expect(reads().every((u) => Number(u.searchParams.get('count')) === 1500)).toBe(true)
  })
  it('is read in parts of a square that was too full when it was a part itself, before the map came closer', async () => {
    const { live, states } = crowd()
    const layer = live({})
    layer.look('map', { ...view, zoom: 4.5 })
    expect((await settled(states, (s) => !s.reading && !!s.readAt)).cut).toBe(true)
    layer.look('map', view)
    const { cut, features } = await settled(states, (s) => !s.reading && s.features.length > 0)
    layer.dispose()
    expect([cut, features.length > 76 * 46]).toEqual([false, true])
  })
  it('brings only the fields that are of use, and the others once they are', async () => {
    const { live, states, reads } = crowd()
    const layer = live({}, ['A'])
    layer.look('map', view)
    const first = await settled(states, (s) => !s.reading && s.features.length > 0)
    expect(first.fields).toEqual(['A'])
    expect(Object.keys(first.features[0].properties!).sort()).toEqual(['A', 'OBJECTID'])
    const before = reads().length
    // Fewer than are here need no reading.
    layer.need([])
    await new Promise((r) => setTimeout(r, 200))
    expect(reads().length).toBe(before)
    layer.need(undefined)
    expect(states.at(-1)!.features.length).toBeGreaterThan(0)
    const all = await settled(states, (s) => !s.reading && !s.fields)
    layer.dispose()
    expect(Object.keys(all.features[0].properties!).sort()).toEqual(['A', 'B', 'OBJECTID'])
    expect(states.every((s, i) => !i || !states[i - 1].features.length || s.features.length > 0)).toBe(true)
  })
  it('loses corners that can’t be told apart where there are very many', async () => {
    const { live, states } = crowd(9)
    const layer = live({ squareCorners: 2000 })
    layer.look('map', view)
    const { features } = await settled(states, (s) => !s.reading && s.features.length > 0)
    layer.dispose()
    expect(new Set(features.map(({ geometry }) => (geometry as { coordinates: number[][] }).coordinates.length))).toEqual(new Set([2])) // prettier-ignore
  })
})

describe('thinner lines', () => {
  it('stay within reach of what they were, and closed where they were', () => {
    expect(thinPath([[0, 0], [1, 0.01], [2, 0], [2, 5]], 0.1)).toEqual([[0, 0], [2, 0], [2, 5]]) // prettier-ignore
    const round = Array.from({ length: 361 }, (_, i) => [Math.cos((i * Math.PI) / 180), Math.sin((i * Math.PI) / 180)])
    round[360] = [...round[0]]
    const { coordinates } = thinned({ type: 'Polygon', coordinates: [round] }, 0.01) as { coordinates: number[][][] }
    expect(coordinates[0].length).toBeLessThan(40)
    expect(coordinates[0][0]).toEqual(coordinates[0].at(-1))
    // Smaller than a dot, it is still an area.
    expect((thinned({ type: 'Polygon', coordinates: [round] }, 50) as { coordinates: number[][][] }).coordinates[0]).toHaveLength(4) // prettier-ignore
  })
})

describe('an OGC API', () => {
  const url = 'https://api.example.org/data'
  const source: LayerSource = { kind: 'ogcapi', url, collection: 'wells' }
  const all = Array.from({ length: 25 }, (_, i) => ({ id: 'W' + i, geometry: { type: 'Point', coordinates: [-123 + i * 0.01, 52] }, properties: { NUMBER: 'W' + i, DEPTH: i } })) // prettier-ignore
  const make = (more: { conformsTo?: string[]; next?: string } = {}) =>
    site(({ pathname, searchParams: q }) => {
      if (pathname.endsWith('/collections')) return json({ collections: [{ id: 'wells', title: 'Wells', extent: { spatial: { bbox: [[-123, 52, 0, -122, 53, 9]] } } }, { id: 'dem', itemType: 'coverage' }] }) // prettier-ignore
      if (pathname.endsWith('/conformance')) return json({ conformsTo: more.conformsTo ?? [] })
      if (pathname.endsWith('/queryables')) return json({ properties: { geometry: { format: 'geometry-any' }, DEPTH: { type: 'integer', title: 'Depth (m)' } } }) // prettier-ignore
      if (!pathname.endsWith('/items')) return json({ id: 'wells', extent: { spatial: { bbox: [[-123, 52, -122, 53]] } } }) // prettier-ignore
      const [from, limit] = [Number(q.get('offset') ?? 0), Number(q.get('limit'))]
      const rest = from + limit < all.length
      return json({ numberMatched: all.length, features: all.slice(from, from + limit), links: rest ? [{ rel: 'next', href: `${more.next ?? url}/collections/wells/items?f=json&limit=${limit}&offset=${from + limit}` }] : [] }) // prettier-ignore
    })
  it('lists its collections of features, whichever of its pages it is given', async () => {
    const { access } = make()
    const wells = { kind: 'layer', name: 'Wells', source, dimension: null, extent: [-123, 52, -122, 53] }
    for (const page of ['', '/', '/collections', '/collections/wells/items'])
      expect(await browseServer({ kind: 'ogcapi', url: url + page, collection: '' }, { access })).toEqual([wells])
  })
  it('knows the property that has the ids, counts, and reads page after page', async () => {
    const { access } = make()
    const said = await measureLayer(source, { access })
    expect(said).toMatchObject({ key: 'NUMBER', dimension: 0, count: 25, extent: [-123, 52, -122, 53] })
    expect(said.fields).toEqual([{ name: 'DEPTH', type: 'integer', alias: 'Depth (m)' }, { name: 'NUMBER', type: 'text' }]) // prettier-ignore
    const read = await loadLayer(source, { access, epsg: 3005, pageSize: 10, about: said.about })
    expect([read.features.features.length, read.truncated, read.features.features[3].id]).toEqual([25, false, 'W3'])
    expect(read.features.features[0].geometry).toMatchObject({ type: 'Point' })
    expect((read.features.features[0].geometry as { coordinates: number[] }).coordinates[0]).toBeGreaterThan(1e6)
  })
  it('follows no link to another site, and says that there is more', async () => {
    const { access, asked } = make({ next: 'https://elsewhere.example.com' })
    const read = await loadLayer(source, { access, epsg: 4326, pageSize: 10 })
    expect([read.features.features.length, read.truncated]).toEqual([10, true])
    expect(asked.every((one) => one.host === 'api.example.org')).toBe(true)
  })
  it('is asked by a clause only where it says that it can be', async () => {
    await expect(loadLayer(source, { ...make(), epsg: 4326, where: 'DEPTH > 3' })).rejects.toThrow(RangeError)
    const { access, asked } = make({ conformsTo: ['http://x/conf/cql2-text', 'http://x/conf/features-filter'] })
    await loadLayer(source, { access, epsg: 4326, where: 'DEPTH > 3', maxFeatures: 5 })
    expect(asked.at(-1)!.searchParams.get('filter')).toBe('DEPTH > 3')
    expect((await describeLayer(source, { access })).about).toMatchObject({ filters: true })
  })
})

describe('a WMS', () => {
  const layer = { name: 'ex:plots', extent: null }
  const template = wmsTiles('https://maps.example.org/ows', layer, 'red').template
  it('says what is at a place, at the zoom of the map', async () => {
    const { access, asked } = site(() => json({ features: [{ id: 'plots.4', properties: { KIND: 'odd' } }] }))
    expect(await wmsInfo(template, { lng: -123, lat: 52, zoom: 8 }, { access })).toEqual({ features: [{ id: 'plots.4', properties: { KIND: 'odd' } }] }) // prettier-ignore
    const q = asked[0].searchParams
    expect(['request', 'layers', 'query_layers', 'styles', 'x', 'y', 'width'].map((name) => q.get(name))).toEqual(['GetFeatureInfo', 'ex:plots', 'ex:plots', 'red', '50', '50', '101']) // prettier-ignore
    const [west, , east] = q.get('bbox')!.split(',').map(Number)
    expect((east - west) / 101).toBeCloseTo(40075016.68 / 512 / 256, 3)
    expect((west + east) / 2).toBeCloseTo(-123 * 111319.49, -1)
  })
  it('is asked in the words of 1.3.0, and gives its own words where it can’t write features', async () => {
    const { access, asked } = site(({ searchParams: q }) => new Response(q.get('info_format') === 'text/plain' ? 'KIND = odd' : '<e/>')) // prettier-ignore
    const newer = wmsTiles('https://maps.example.org/ows', layer, '', '1.3.0').template
    expect(newer).toContain('&crs=EPSG%3A3857')
    expect(await wmsInfo(newer, { lng: 0, lat: 0, zoom: 3 }, { access })).toEqual({ features: [], text: 'KIND = odd' })
    expect([asked[0].searchParams.get('i'), asked[0].searchParams.get('x')]).toEqual(['50', null])
  })
  it('lists its layers in the version that is asked for', async () => {
    const { access, asked } = site(() => xml('<WMT_MS_Capabilities><Layer><Name>a</Name><Title>A</Title><LatLonBoundingBox minx="-125" miny="50" maxx="-120" maxy="55"/></Layer></WMT_MS_Capabilities>')) // prettier-ignore
    const { layers } = await browseWms('https://maps.example.org/ows', { access, version: '1.1.1' })
    expect(layers[0].extent).toEqual([-125, 50, -120, 55])
    expect(asked[0].searchParams.get('version')).toBe('1.1.1')
  })
})

describe('a WMTS', () => {
  const whole = 559082264.0287178
  const set = (id: string, crs: string, prefix = '') => `<TileMatrixSet><ows:Identifier>${id}</ows:Identifier><ows:SupportedCRS>${crs}</ows:SupportedCRS>${[0, 1, 2].map((z) => `<TileMatrix><ows:Identifier>${prefix}${z}</ows:Identifier><ScaleDenominator>${whole / 2 ** z}</ScaleDenominator><TopLeftCorner>-20037508.34 20037508.34</TopLeftCorner><TileWidth>256</TileWidth></TileMatrix>`).join('')}</TileMatrixSet>` // prettier-ignore
  const layer = (id: string, sets: string[], more = '') => `<Layer><ows:Title>The ${id}</ows:Title><ows:WGS84BoundingBox><ows:LowerCorner>-180 -90</ows:LowerCorner><ows:UpperCorner>180 90</ows:UpperCorner></ows:WGS84BoundingBox><ows:Identifier>${id}</ows:Identifier><Style isDefault="true"><ows:Title>Plain</ows:Title><ows:Identifier>plain</ows:Identifier></Style><Format>image/jpeg</Format><Format>image/png</Format>${sets.map((s) => `<TileMatrixSetLink><TileMatrixSet>${s}</TileMatrixSet></TileMatrixSetLink>`).join('')}${more}</Layer>` // prettier-ignore
  const web = 'urn:ogc:def:crs:EPSG::3857'
  it('gives the addresses of its pictures, and says of a layer in another grid why there are none', async () => {
    const time = '<Dimension><ows:Identifier>Time</ows:Identifier><Default>2024-05-31</Default></Dimension><ResourceURL format="image/png" resourceType="tile" template="https://t.example.org/roads/{Style}/{Time}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png"/>' // prettier-ignore
    const { access } = site(() => xml(`<Capabilities><ows:ServiceIdentification><ows:Title>Pictures</ows:Title></ows:ServiceIdentification><Contents>${layer('roads', ['albers', 'web'], time)}${layer('lakes', ['albers'])}${layer('hills', ['named'])}${set('web', web)}${set('albers', 'urn:ogc:def:crs:EPSG::3005')}${set('named', web, 'EPSG:3857:')}</Contents></Capabilities>`)) // prettier-ignore
    const { title, layers } = await browseWmts('https://t.example.org/wmts', { access })
    expect([title, layers.map((l) => l.title)]).toEqual(['Pictures', ['The roads', 'The lakes', 'The hills']])
    expect(layers[0].styles[0]).toMatchObject({ name: 'plain', title: 'Plain', tiles: { template: 'https://t.example.org/roads/plain/2024-05-31/web/{z}/{y}/{x}.png', size: 256, from: 0, to: 2 } }) // prettier-ignore
    expect(layers[1]).toMatchObject({ styles: [], problem: expect.stringContaining('grid') })
    expect(layers[2].styles[0].tiles.template).toContain('&layer=hills&style=plain&format=image%2Fpng&tilematrixset=named&tilematrix=EPSG%3A3857%3A{z}&tilerow={y}&tilecol={x}') // prettier-ignore
  })
})

describe('a WCS', () => {
  const about = '<wcs:CoverageDescriptions><gml:Envelope srsName="http://www.opengis.net/def/crs/EPSG/0/4326" axisLabels="lat long"><gml:lowerCorner>40 -130</gml:lowerCorner><gml:upperCorner>60 -110</gml:upperCorner></gml:Envelope><gml:offsetVector>0 0.01</gml:offsetVector><gml:offsetVector>-0.01 0</gml:offsetVector></wcs:CoverageDescriptions>' // prettier-ignore
  const make = () => site(({ searchParams: q }) => q.get('request') === 'GetCoverage' ? new Response(new Uint8Array([73, 73, 42, 0]), { headers: { 'content-type': 'image/tiff' } }) : xml(q.get('request') === 'GetCapabilities' ? '<wcs:Capabilities><wcs:CoverageSummary><wcs:CoverageId>dem</wcs:CoverageId></wcs:CoverageSummary></wcs:Capabilities>' : about)) // prettier-ignore
  const url = 'https://c.example.org/wcs'
  it('lists its rasters, and gives the cells of a box within one', async () => {
    const { access, asked } = make()
    expect((await browseWcs(url, { access })).layers).toEqual([{ name: 'dem', title: 'dem', extent: null }])
    const { file, coarser } = await readCoverage(url, 'dem', { access, box: [-140, 50, -120, 55] })
    expect([file.byteLength, coarser]).toEqual([4, false])
    expect(asked.at(-1)!.searchParams.getAll('subset')).toEqual(['long(-130,-120)', 'lat(50,55)'])
    expect((await readCoverage(url, 'dem', { access, box: [-130, 50, -120, 55], most: 500 })).coarser).toBe(true)
    expect(asked.at(-1)!.searchParams.get('scaleFactor')).toBe('0.5')
    await expect(readCoverage(url, 'dem', { access, box: [0, 0, 1, 1] })).rejects.toThrow('nothing in this area')
  })
})
