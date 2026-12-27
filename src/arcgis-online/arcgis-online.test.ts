import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadLayer, measureLayer } from '../catalogue/index.js'
import { layerAddress, readItem, readLayerItem, readWebMap, searchItems, type OnlineItem } from './index.js'
import { esriColor, esriLabels, esriPopup, esriRenderer, esriSymbol } from './symbols.js'
import { drawnWms, isEsriBasemap, tilesOf } from './tiles.js'

// Every item, map and service here is made up; only the shapes of the answers follow the real ones.
const host = 'https://services.example.org/abc/arcgis/rest/services'
const id = (n: number) => String(n).padStart(32, '0')
const mercator = { wkid: 102100, latestWkid: 3857 }
const red = { type: 'esriSFS', style: 'esriSFSSolid', color: [255, 0, 0, 128], outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [0, 0, 0, 255], width: 1 } } // prettier-ignore
const blue = { type: 'esriSMS', style: 'esriSMSSquare', color: [0, 0, 255, 255], size: 8 }
const plots = {
  id: 0, name: 'Plots', type: 'Feature Layer', geometryType: 'esriGeometryPolygon', capabilities: 'Query', objectIdField: 'FID', displayField: 'NAME', maxRecordCount: 2, copyrightText: 'Example Forest Service',
  minScale: 500000, maxScale: 0, advancedQueryCapabilities: { supportsPagination: true }, typeIdField: 'KIND', types: [{ id: 1, name: 'Planted' }, { id: 2, name: 'Natural' }], drawingInfo: { transparency: 30, renderer: { type: 'simple', symbol: red } },
  fields: [
    { name: 'FID', type: 'esriFieldTypeOID', alias: 'FID' }, { name: 'NAME', type: 'esriFieldTypeString', alias: 'Plot name', length: 40 }, { name: 'KIND', type: 'esriFieldTypeSmallInteger', alias: 'KIND' },
    { name: 'STATE', type: 'esriFieldTypeString', alias: 'STATE', domain: { type: 'codedValue', name: 'States', codedValues: [{ code: 'A', name: 'Active' }] } }, { name: 'SEEN', type: 'esriFieldTypeDate', alias: 'SEEN' },
  ],
} // prettier-ignore
let answers: Record<string, unknown>
let asked: URL[]
const item = (over: object = {}): Record<string, unknown> => ({ id: id(1), title: 'Forest map', type: 'Web Map', owner: 'someone', access: 'public', typeKeywords: [], tags: [''], extent: [[-120, 49], [-119, 50]], accessInformation: 'Example Forest Service', licenseInfo: '<p>Free to use.</p>', ...over }) // prettier-ignore
beforeEach(() => {
  asked = []
  answers = { [`${host}/Plots/FeatureServer/0`]: plots }
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input)
    asked.push(url)
    const known = answers[url.origin + url.pathname]
    const body = typeof known === 'function' ? (known as (url: URL) => unknown)(url) : known
    return new Response(JSON.stringify(body ?? { error: { code: 404, message: 'Not here' } }), {
      headers: { 'content-type': 'application/json' },
    })
  })
})
afterEach(() => vi.unstubAllGlobals())
const online = async (over: object = {}): Promise<OnlineItem> => {
  const json = item(over)
  answers[`https://www.arcgis.com/sharing/rest/content/items/${String(json.id)}`] = json
  return readItem(String(json.id))
}

describe('items', () => {
  it('searches only public items, by words, kinds and collection', async () => {
    answers['https://www.arcgis.com/sharing/rest/search'] = { total: 41, nextStart: 21, results: [item({ typeKeywords: ['Requires Subscription'], type: 'Image Service' })] } // prettier-ignore
    const found = await searchItems('fire AND "2024" (BC)', { in: 'living-atlas', types: ['Web Map'], sort: 'modified' }) // prettier-ignore
    const q = asked[0].searchParams.get('q')!
    expect(q).toMatch(/^fire and 2024 BC access:public group:[\da-f]{32} \(type:"Web Map"\)/)
    expect(asked[0].searchParams.get('sortField')).toBe('modified')
    expect(found).toMatchObject({ total: 41, more: true, items: [{ needs: 'subscription', credit: 'Example Forest Service', terms: 'Free to use.', tags: [] }] }) // prettier-ignore
  })
  it('finds one item by its address', async () => {
    answers['https://www.arcgis.com/sharing/rest/search'] = { total: 0, results: [] }
    await searchItems(`https://www.arcgis.com/home/item.html?id=${id(7)}`)
    expect(asked[0].searchParams.get('q')).toBe(`id:${id(7)} access:public`)
  })
})

describe('web maps', () => {
  const layer = (over: object) => ({ id: 'a', title: 'Plots', layerType: 'ArcGISFeatureLayer', url: `${host}/Plots/FeatureServer/0`, visibility: true, ...over }) // prettier-ignore
  it('puts the last layer on top, and takes from the service what the map does not say', async () => {
    const map = await readWebMap(await online(), {
      operationalLayers: [
        layer({ id: 'under' }),
        layer({ id: 'over', title: 'Named here', opacity: 0.25, visibility: false, layerDefinition: { minScale: 1000000, maxScale: 1000, definitionExpression: "KIND = 1", drawingInfo: { renderer: { type: 'uniqueValue', field1: 'KIND', uniqueValueInfos: [{ value: 1, label: 'Planted', symbol: red }], defaultSymbol: red, defaultLabel: 'Other' } } }, popupInfo: { title: '{NAME}', fieldInfos: [{ fieldName: 'NAME', label: 'Plot', visible: true }, { fieldName: 'FID', visible: false }] } }), // prettier-ignore
      ],
      baseMap: { title: 'Imagery', baseMapLayers: [{ id: 'base', layerType: 'ArcGISTiledMapServiceLayer', url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer', title: 'World Imagery' }] }, // prettier-ignore
      initialState: { viewpoint: { targetGeometry: { xmin: 0, ymin: 0, xmax: 10, ymax: 10, spatialReference: mercator } } }, // prettier-ignore
      bookmarks: [{ name: 'North', extent: { xmin: 1, ymin: 1, xmax: 2, ymax: 2, spatialReference: mercator } }],
      spatialReference: mercator,
    })
    const [top, under, base] = map.project.maps[0].layers
    expect([top.name, under.name, base.basemap]).toEqual(['Named here', 'Plots', true])
    expect(top).toMatchObject({ visible: false, transparency: 75, minScale: 1000000, maxScale: 1000, activeQuery: 'Query 1', queries: [{ where: 'KIND = 1' }], renderer: { type: 'unique', others: { label: 'Other' } }, popup: { on: true, title: '{NAME}', fields: [{ name: 'NAME', label: 'Plot' }] } }) // prettier-ignore
    expect(under).toMatchObject({ transparency: 30, minScale: 500000, queries: [], renderer: { type: 'simple' }, source: { kind: 'service', dataset: '0', workspace: `${host}/Plots/FeatureServer` } }) // prettier-ignore
    expect(layerAddress(under.source!)).toBe(`${host}/Plots/FeatureServer/0`)
    expect(map.project.maps[0]).toMatchObject({ name: 'Forest map', extent: { xmax: 10 }, bookmarks: [{ name: 'North' }] }) // prettier-ignore
    expect(map.left).toEqual([])
    // Nothing is asked of Esri's basemaps, and each service once.
    expect(asked.filter((url) => url.host !== 'www.arcgis.com').map((url) => url.href)).toEqual([`${host}/Plots/FeatureServer/0?f=json`]) // prettier-ignore
  })
  it('takes the look saved with the item of a layer, credits it, and keeps groups and tables', async () => {
    const service = item({ id: id(2), title: 'Plot layer', type: 'Feature Service', owner: 'crew' })
    answers[`https://www.arcgis.com/sharing/rest/content/items/${id(2)}`] = service
    answers[`https://www.arcgis.com/sharing/rest/content/items/${id(2)}/data`] = { layers: [{ id: 0, layerDefinition: { drawingInfo: { renderer: { type: 'simple', symbol: { ...red, color: [0, 255, 0, 255] } } } } }] } // prettier-ignore
    answers[`${host}/Plots/FeatureServer/1`] = { id: 1, name: 'Visits', type: 'Table', fields: plots.fields }
    const { project, credits } = await readWebMap(await online(), {
      operationalLayers: [{ id: 'g', title: 'Group', layerType: 'GroupLayer', layers: [layer({ itemId: id(2) })] }],
      tables: [{ id: 't', title: 'Visits', url: `${host}/Plots/FeatureServer/1` }],
    })
    const [group] = project.maps[0].layers
    expect(group).toMatchObject({ kind: 'group', layers: [{ name: 'Plots', renderer: { symbol: { layers: [{ kind: 'stroke' }, { kind: 'fill', color: { hex: '#00ff00' } }] } } }] }) // prettier-ignore
    expect(credits.a).toMatchObject({ owner: 'crew', credit: 'Example Forest Service', terms: 'Free to use.' })
    expect(project.maps[0].tables).toMatchObject([{ name: 'Visits', source: { dataset: '1', holds: 'table' } }])
  })
  it('names what it leaves out and why', async () => {
    answers[`${host}/Closed/FeatureServer/0`] = { error: { code: 499, message: 'Token Required' } }
    const { project, left } = await readWebMap(await online(), {
      operationalLayers: [
        layer({ id: 'x', title: 'Closed', url: `${host}/Closed/FeatureServer/0` }),
        { id: 'k', title: 'Smoke', layerType: 'KML', url: 'https://example.org/a.kml' },
        { id: 'i', title: 'World Imagery', layerType: 'ArcGISTiledMapServiceLayer', url: 'https://server.arcgisonline.com/x/MapServer' }, // prettier-ignore
        layer({ effect: 'bloom(1)', refreshInterval: 5, layerDefinition: { featureReduction: { type: 'cluster' } } }),
      ],
    })
    expect(project.maps[0].layers).toHaveLength(1)
    const said = Object.fromEntries(left.map(({ of, what }) => [of, what.join('; ')]))
    expect(said.Layers).toContain('Closed: it needs a sign-in to ArcGIS')
    expect(said.Layers).toContain('Smoke: a KML layer')
    expect(said.Layers).toContain('World Imagery: its maps need an ArcGIS account')
    expect(said.Plots).toMatch(/bloom effect.*clusters/)
    expect(project.maps[0].layers[0].refresh).toBe(5)
  })
  it('keeps features that lie in the map itself as a file beside it', async () => {
    const { project } = await readWebMap(await online(), {
      operationalLayers: [{ id: 'notes', title: 'Notes', featureCollection: { layers: [{ layerDefinition: { drawingInfo: { renderer: { type: 'simple', symbol: blue } } }, featureSet: { features: [{ attributes: { A: 1 }, geometry: { x: -13358338.9, y: 6446275.84, spatialReference: mercator } }] } }] } }], // prettier-ignore
    })
    const [notes] = project.maps[0].layers
    expect(notes.source).toMatchObject({ kind: 'file', dataset: 'notes' })
    const { features } = JSON.parse(await project.files[0].file.text())
    expect(features[0].geometry.coordinates[0]).toBeCloseTo(-120, 4)
    expect(features[0].geometry.coordinates[1]).toBeCloseTo(50, 4)
  })
  it('opens every layer and table of a layer item', async () => {
    const url = `${host}/Plots/FeatureServer`
    answers[url] = { layers: [{ id: 0, name: 'Plots', defaultVisibility: true }], tables: [{ id: 1, name: 'Visits' }] }
    answers[`${url}/1`] = { id: 1, name: 'Visits', type: 'Table', fields: [] }
    const { project } = await readLayerItem(await online({ type: 'Feature Service', url }))
    expect(project.maps[0].layers.map((l) => l.name)).toEqual(['Plots'])
    expect(project.maps[0].tables.map((t) => t.name)).toEqual(['Visits'])
  })
})

describe('symbols of web maps', () => {
  it('reads colours, simple symbols and hatches', () => {
    expect(esriColor([255, 0, 128, 51])).toEqual({ hex: '#ff0080', alpha: 0.2 })
    expect(esriSymbol(red)).toMatchObject({ geometry: 'polygon', layers: [{ kind: 'stroke', width: 1 }, { kind: 'fill' }] }) // prettier-ignore
    expect(esriSymbol(blue)).toMatchObject({ geometry: 'point', layers: [{ kind: 'marker', size: 8 }] })
    expect(esriSymbol({ ...red, style: 'esriSFSBackwardDiagonal' })!.layers[1]).toMatchObject({ kind: 'hatch', angle: 45 }) // prettier-ignore
  })
  it('reads the colours of CIM symbols, which a web map writes as numbers', () => {
    const line = (color: number[]) => ({ type: 'CIMSolidStroke', enable: true, width: 0.75, color })
    const hatch = { type: 'CIMHatchFill', enable: true, separation: 5, rotation: 45, lineSymbol: { type: 'CIMLineSymbol', symbolLayers: [line([235, 113, 7, 51])] } } // prettier-ignore
    const symbol = { type: 'CIMSymbolReference', symbol: { type: 'CIMPolygonSymbol', symbolLayers: [line([235, 113, 7, 255]), hatch] } } // prettier-ignore
    expect(esriSymbol(symbol)?.layers).toMatchObject([
      { kind: 'stroke', color: { hex: '#eb7107', alpha: 1 }, width: 0.75 },
      { kind: 'hatch', lines: [{ color: { hex: '#eb7107', alpha: 0.2 } }] },
    ])
  })

  it('reads classes, their upper ends and their labels', () => {
    const { renderer } = esriRenderer({ type: 'classBreaks', field: 'HA', minValue: 0, classBreakInfos: [{ classMaxValue: 5, symbol: red }, { classMaxValue: 20, label: 'large', symbol: red }] }) // prettier-ignore
    expect(renderer).toMatchObject({ type: 'breaks', by: 'color', field: 'HA', classes: [{ upper: 5, label: '0 - 5' }, { upper: 20, label: 'large' }] }) // prettier-ignore
  })
  it('draws even sizes in five steps and even colours unclassed', () => {
    const sized = esriRenderer({ type: 'simple', symbol: blue, visualVariables: [{ type: 'sizeInfo', field: 'N', minDataValue: 0, maxDataValue: 100, minSize: 10, maxSize: 30 }] }) // prettier-ignore
    const classes = sized.renderer?.type === 'breaks' ? sized.renderer.classes : []
    expect(classes.map((c) => (c.symbol?.layers[0].kind === 'marker' ? c.symbol.layers[0].size : 0))).toEqual([12, 16, 20, 24, 28]) // prettier-ignore
    expect(classes.slice(0, 4).map((c) => c.upper)).toEqual([20, 40, 60, 80])
    expect(sized.lost).toHaveLength(1)
    const shaded = esriRenderer({ type: 'simple', symbol: red, visualVariables: [{ type: 'colorInfo', field: 'N', stops: [{ value: 0, color: [255, 255, 255, 255] }, { value: 50, color: [0, 0, 0, 255] }] }] }) // prettier-ignore
    expect(shaded.renderer).toMatchObject({ type: 'unclassed', field: 'N', min: 0, max: 50 })
  })
  it('reads labels in both languages and what a pop-up lists', () => {
    const [arcade, old] = esriLabels([{ labelExpressionInfo: { expression: '$feature.NAME' }, symbol: { font: { size: 9, weight: 'bold' }, color: [0, 0, 0, 255] } }, { labelExpression: '[NAME] CONCAT " x"' }]) // prettier-ignore
    expect(arcade).toMatchObject({ language: 'Arcade', expression: '$feature.NAME', font: { size: 9, bold: true } })
    expect(old).toMatchObject({ language: 'VBScript', expression: '[NAME] & " x"' })
    const popup = esriPopup({ title: '<b>{NAME}</b>', popupElements: [{ type: 'text', text: 'Hello&nbsp;<i>{NAME}</i>' }, { type: 'fields', fieldInfos: [{ fieldName: 'HA', visible: true }] }, { type: 'attachments' }], fieldInfos: [{ fieldName: 'HA', label: 'Hectares', format: { places: 1, digitSeparator: true } }] }, true) // prettier-ignore
    expect(popup).toMatchObject({ title: '{NAME}', fields: [{ name: 'HA', label: 'Hectares', decimals: 1, thousands: true }], other: ['Attachments'] }) // prettier-ignore
    expect(popup!.text).toMatch(/^Hello\s\{NAME\}$/)
  })
})

describe('layers of pictures', () => {
  it('takes only tiles cut the usual way', () => {
    const lods = [0, 1, 2].map((level) => ({ level, resolution: 156543.03392804097 / 2 ** level }))
    const tileInfo = { rows: 256, cols: 256, origin: { x: -20037508.342787, y: 20037508.342787 }, spatialReference: mercator, lods } // prettier-ignore
    expect(tilesOf('https://x.org/MapServer', { tileInfo })).toMatchObject({ template: 'https://x.org/MapServer/tile/{z}/{y}/{x}', from: 0, to: 2 }) // prettier-ignore
    expect(tilesOf('https://x.org/MapServer', { tileInfo: { ...tileInfo, spatialReference: { wkid: 3005 } } })).toMatch(/cut in another way/) // prettier-ignore
  })
  it('asks a WMS for the layers that a map shows', () => {
    const made = drawnWms({ url: 'http://example.org/ows?map=a&service=WMS', layers: [{ name: 'one' }, { name: 'two' }], visibleLayers: ['two'] }) // prettier-ignore
    const url = typeof made === 'string' ? '' : made.template
    expect(url).toMatch(/^https:\/\/example\.org\/ows\?map=a&service=WMS&request=GetMap/)
    expect(url).toContain('layers=two&')
    expect(url).toContain('bbox={bbox-epsg-3857}')
  })
  it('knows basemaps of Esri, which need an account', () => {
    for (const url of ['https://services.arcgisonline.com/arcgis/rest/x', 'https://ibasemaps-api.arcgis.com/x', 'https://fly.maptiles.arcgis.com/x']) expect(isEsriBasemap(url)).toBe(true) // prettier-ignore
    for (const url of ['https://tiles.arcgis.com/tiles/abc', 'https://services6.arcgis.com/x', 'https://example.org/arcgisonline.com/']) expect(isEsriBasemap(url)).toBe(false) // prettier-ignore
  })
})

describe('layers of features far from British Columbia', () => {
  const url = `${host}/Plots/FeatureServer/0`
  const row = (n: number) => ({
    attributes: { FID: n, NAME: 'P' + n, KIND: 1, SEEN: 0 },
    geometry: { x: 5 + n, y: 52 },
  })
  const query = (all: number) => (at: URL) => {
    const q = at.searchParams
    if (q.get('returnCountOnly')) return { count: all }
    if (q.get('returnExtentOnly'))
      return { extent: { xmin: 5, ymin: 51, xmax: 9, ymax: 53, spatialReference: { wkid: 4326 } } }
    const start = Number(q.get('resultOffset') ?? 0)
    const rows = Array.from({ length: Math.min(Number(q.get('resultRecordCount')), all - start) }, (_, i) => row(start + i + 1)) // prettier-ignore
    return { spatialReference: { wkid: 4326 }, features: rows, exceededTransferLimit: start + rows.length < all }
  }
  it('reads all pages without a box, with a clause, and the names of codes', async () => {
    answers[url + '/query'] = query(5)
    const read = await loadLayer({ kind: 'arcgis', url }, { epsg: 4326, where: 'KIND = 1' })
    expect(read).toMatchObject({ matched: 5, truncated: false })
    expect(read.features.features.map((f) => f.id)).toEqual([1, 2, 3, 4, 5])
    expect(asked.filter((a) => a.pathname.endsWith('query')).every((a) => a.searchParams.get('where') === 'KIND = 1' && !a.searchParams.has('geometry'))).toBe(true) // prettier-ignore
    expect(read.fields).toMatchObject([{ name: 'FID', stored: 'OID' }, { name: 'NAME', alias: 'Plot name', length: 40 }, { name: 'KIND', codes: [{ code: 1, name: 'Planted' }, { code: 2, name: 'Natural' }] }, { name: 'STATE', codes: [{ code: 'A', name: 'Active' }] }, { name: 'SEEN', type: 'date' }]) // prettier-ignore
  })
  it('asks in degrees for a box in degrees, and says when it stops short', async () => {
    answers[url + '/query'] = query(9)
    const read = await loadLayer({ kind: 'arcgis', url }, { box: [4, 51, 20, 53], boxEpsg: 4326, epsg: 4326, maxFeatures: 4 }) // prettier-ignore
    expect(read).toMatchObject({ matched: 9, truncated: true })
    const first = asked.find((a) => a.searchParams.has('geometry'))!
    expect([first.searchParams.get('geometry'), first.searchParams.get('inSR')]).toEqual(['4,51,20,53', '4326'])
  })
  it('measures a layer before it is read, and reads the rows of a table', async () => {
    answers[url + '/query'] = query(3)
    expect(await measureLayer(url)).toMatchObject({ table: false, count: 3, extent: [5, 51, 9, 53], credit: 'Example Forest Service' }) // prettier-ignore
    answers[url] = { ...plots, type: 'Table' }
    answers[url + '/query'] = () => ({ features: [{ attributes: { FID: 1, NAME: 'a' } }] })
    await expect(loadLayer({ kind: 'arcgis', url }, { epsg: 4326 })).rejects.toThrow(/pictures only/)
    const table = await loadLayer({ kind: 'arcgis', url }, { epsg: 4326, rows: true })
    expect(table.rows).toEqual([{ FID: 1, NAME: 'a' }])
  })
})
