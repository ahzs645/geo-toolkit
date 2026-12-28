import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { albersToLngLat } from '../bc-albers.js'
import { browseServer, browseWms, createLiveLayer, describeLayer, filterOf, loadLayer, measureLayer, serviceLayers, wmsTiles, type LayerSource, type LiveOptions, type LiveState } from './index.js' // prettier-ignore

// A made-up server; only the shapes of its answers follow the real ones.
const url = 'https://maps.example.org/geo/ows'
const source: LayerSource = { kind: 'wfs', url, typeName: 'ex:plots' }
type Made = { id: number; x: number; y: number; kind: string }
const grid = (n: number, step = 0.1): Made[] => Array.from({ length: n * n }, (_, i) => ({ id: i + 1, x: -125 + (i % n) * step, y: 50 + Math.floor(i / n) * step, kind: i % 2 ? 'odd' : 'even' })) // prettier-ignore
const json = (body: unknown) => new Response(JSON.stringify(body))

function server(rows: Made[], { key = true, area = false, silent = false } = {}) {
  const asked: URLSearchParams[] = []
  const fetch = async (address: string) => {
    const { searchParams: q } = new URL(address)
    asked.push(q)
    if (q.get('request') === 'DescribeFeatureType')
      return json({ featureTypes: [{ properties: [{ name: 'KIND', type: 'xsd:string', localType: 'string' }, { name: 'SEEN', type: 'xsd:date', localType: 'date' }, ...(key ? [{ name: 'OBJECTID', type: 'xsd:number', localType: 'number' }] : []), { name: 'SHAPE', type: 'gml:Geometry', localType: 'Geometry' }] }] }) // prettier-ignore
    const filter = q.get('filter') ?? ''
    const corners = [...filter.matchAll(/Corner>([-\d.]+) ([-\d.]+)</g)].flatMap(([, x, y]) => [Number(x), Number(y)])
    const box = q.get('bbox')?.split(',').slice(0, 4).map(Number) ?? (corners.length ? corners : undefined)
    // As the server does, places are met in the system of the box.
    if (box && (q.get('bbox') ?? filter).includes('EPSG:3005')) box.splice(0, 4, ...albersToLngLat(box[0], box[1]), ...albersToLngLat(box[2], box[3])) // prettier-ignore
    const kind = /<fes:Literal>(\w+)</.exec(filter)?.[1]
    const met = rows.filter((r) => (!kind || r.kind === kind) && (!box || (r.x >= box[0] && r.x <= box[2] && r.y >= box[1] && r.y <= box[3]))) // prettier-ignore
    if (q.get('resultType') === 'hits')
      return silent ? new Response('no', { status: 500 }) : new Response(`<?xml version="1.0"?><wfs:FeatureCollection numberMatched="${met.length}" numberReturned="0"/>`) // prettier-ignore
    const s = 0.02
    return json({
      numberMatched: met.length,
      features: met.slice(0, Number(q.get('count'))).map(({ x, y, id, kind }) => ({ geometry: area ? { type: 'Polygon', coordinates: [[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]] } : { type: 'Point', coordinates: [x, y] }, properties: { KIND: kind, SEEN: '2024-05-31Z', ...(key ? { OBJECTID: id } : {}) } })), // prettier-ignore
    })
  }
  const states: LiveState[] = []
  const live = (options: Partial<LiveOptions> = {}) =>
    createLiveLayer({ url, typeName: 'ex:plots', dimension: area ? 2 : 0, key: key ? 'OBJECTID' : null, epsg: 4326, access: { fetch }, onChange: (s) => states.push(s), ...options }) // prettier-ignore
  return {
    asked,
    access: { fetch },
    live,
    states,
    reads: () =>
      asked.filter((q) => q.get('request') === 'GetFeature' && !q.get('resultType') && q.get('count') !== '1'),
  }
}

describe('a WFS layer', () => {
  it('has the extent that the server lists, and goes without where it lists none', async () => {
    const type = (name: string, west: number) => `<wfs:FeatureType xmlns:ex="https://example.org"><wfs:Name>${name}</wfs:Name><wfs:Title>Plots</wfs:Title><wfs:DefaultCRS>urn:ogc:def:crs:EPSG::3005</wfs:DefaultCRS><ows:WGS84BoundingBox><ows:LowerCorner>${west} 50</ows:LowerCorner><ows:UpperCorner>-120 55</ows:UpperCorner></ows:WGS84BoundingBox></wfs:FeatureType>` // prettier-ignore
    const listing = (xml: string, status = 200) => ({ fetch: async () => new Response(xml, { status }) })
    const xml = `<wfs:WFS_Capabilities>${type('ex:roads', -130)}${type('ex:plots', -125)}</wfs:WFS_Capabilities>`
    const plots = { name: 'plots', source, dimension: null }
    expect(await serviceLayers(source, { access: listing(xml) })).toEqual([{ ...plots, extent: [-125, 50, -120, 55], epsg: 3005 }]) // prettier-ignore
    expect(await serviceLayers(source, { access: listing('no', 500) })).toEqual([plots])
  })
  it('says what its fields and shapes are, by its first feature where the server only says that they are shapes', async () => {
    const { access, asked } = server(grid(3), { area: true })
    const said = await describeLayer(source, { access })
    expect(said).toMatchObject({ table: false, dimension: 2, key: 'OBJECTID', extent: null })
    expect(said.fields).toEqual([{ name: 'KIND', type: 'text' }, { name: 'SEEN', type: 'date' }, { name: 'OBJECTID', type: 'integer' }]) // prettier-ignore
    expect(asked.at(-1)!.get('count')).toBe('1')
    // What was said is not asked again.
    const before = asked.length
    expect(await describeLayer(source, { access, about: said.about })).toEqual(said)
    expect(asked).toHaveLength(before)
    expect((await describeLayer(source, { access: server([]).access })).unreadable?.message).toContain('no points')
  })
  it('is counted by a clause and a box, and can go without a count', async () => {
    const { access, asked } = server(grid(4))
    expect((await measureLayer(source, { access })).count).toBe(16)
    expect((await measureLayer(source, { access, where: "kind = 'odd'" })).count).toBe(8)
    expect(asked.at(-1)!.get('filter')).toContain('<fes:ValueReference>KIND</fes:ValueReference>')
    expect((await measureLayer(source, { access: server(grid(4), { silent: true }).access })).count).toBeNull()
  })
  it('is read whole without a box, with days as days', async () => {
    const { access } = server(grid(4))
    const layer = await loadLayer(source, { access, epsg: 4326, where: "KIND = 'odd'" })
    expect(layer.features.features).toHaveLength(8)
    expect(layer).toMatchObject({ matched: 8, truncated: false })
    expect(layer.features.features[0].properties).toMatchObject({ KIND: 'odd', SEEN: '2024-05-31' })
  })
  it('is refused in a filter that the standard has no words for', async () => {
    const { access } = server(grid(2))
    await expect(loadLayer(source, { access, epsg: 4326, where: 'UPPER(KIND) = 1' })).rejects.toThrow(RangeError)
  })
})

const view = (west: number, south: number, wide: number, zoom: number) => ({ box: [west, south, west + wide, south + wide] as [number, number, number, number], zoom }) // prettier-ignore
const settle = () => vi.advanceTimersByTimeAsync(400)
describe('a live WFS layer', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('is read whole where it is small, once', async () => {
    const { live, reads } = server(grid(10))
    const layer = live()
    layer.look('map', view(-125, 50, 0.3, 9))
    await settle()
    expect(layer.state()).toMatchObject({ whole: true, count: 100, cut: false })
    expect(reads()).toHaveLength(1)
  })
  it('is read in squares where it is large, one request for each, and not again for a closer look', async () => {
    const { live, reads } = server(grid(60), { area: true })
    const layer = live()
    layer.look('map', view(-124, 51, 0.5, 9))
    await settle()
    expect(layer.state()).toMatchObject({ whole: false, count: 3600, cut: false })
    const before = reads().length
    expect(before).toBeGreaterThan(0)
    // It would only send the same corners again.
    layer.look('map', view(-123.9, 51.1, 0.1, 11))
    await settle()
    expect(reads()).toHaveLength(before)
    layer.look('map', view(-121, 53, 0.5, 9))
    await settle()
    expect(reads().length).toBeGreaterThan(before)
  })
  it('reads nothing of a crowded square, says that there are more, and keeps what was read from closer by', async () => {
    const { live, reads } = server(grid(60, 0.001))
    const layer = live({ limits: { wholePoints: 10, squarePoints: 50 } })
    layer.look('map', view(-125, 50, 0.01, 12))
    await settle()
    expect(layer.state()).toMatchObject({ cut: true, features: [] })
    expect(reads()).toHaveLength(0)
    const wide = live({ limits: { wholePoints: 10, squarePoints: 1000 } })
    wide.look('map', view(-125, 50, 0.01, 14))
    await settle()
    const near = wide.state().features.length
    expect(near).toBeGreaterThan(0)
    wide.look('map', view(-125, 50, 0.05, 11))
    await settle()
    expect(wide.state().cut).toBe(true)
    expect(wide.state().features).toHaveLength(near)
  })
  it('reads the first of a crowded square where the server cannot count', async () => {
    const { live } = server(grid(60, 0.001), { silent: true })
    const layer = live({ limits: { wholePoints: 10, squarePoints: 50 } })
    layer.look('map', view(-125, 50, 0.01, 12))
    await settle()
    expect(layer.state().cut).toBe(true)
    expect(layer.state().features.length).toBeGreaterThan(0)
  })
  it('does not ask for a square that must hold far too many', async () => {
    const { live, reads } = server(grid(60), { area: true })
    const layer = live({ count: 7_000_000, extent: [-139, 48, -114, 60] })
    layer.look('map', view(-135, 48, 15, 4))
    await settle()
    expect(layer.state()).toMatchObject({ cut: true, features: [] })
    expect(reads()).toHaveLength(0)
    layer.look('map', view(-124, 51, 0.05, 12))
    await settle()
    expect(reads().length).toBeGreaterThan(0)
  })
  it('is read whole up to more features where nothing tells them apart', async () => {
    const { live } = server(grid(80), { key: false })
    const layer = live()
    layer.look('map', view(-125, 50, 0.3, 9))
    await settle()
    expect(layer.state()).toMatchObject({ whole: true, count: 6400 })
  })
})

describe('filterOf', () => {
  const fields = ['NAME', 'HA', 'SEEN']
  const inner = (where: string) => filterOf(where, { fields }).replace(/^<fes:Filter[^>]*>|<\/fes:Filter>$/g, '').replace(/fes:/g, '') // prettier-ignore
  const ref = (name: string) => `<ValueReference>${name}</ValueReference>`
  const value = (text: string) => `<Literal>${text}</Literal>`
  it('writes comparisons, and turns one that starts with its value', () => {
    expect(inner("name = 'O''Brien & <co>'")).toBe(`<PropertyIsEqualTo>${ref('NAME')}${value("O&apos;Brien &amp; &lt;co&gt;")}</PropertyIsEqualTo>`) // prettier-ignore
    expect(inner('HA >= -2.5')).toBe(`<PropertyIsGreaterThanOrEqualTo>${ref('HA')}${value('-2.5')}</PropertyIsGreaterThanOrEqualTo>`) // prettier-ignore
    expect(inner('10 < "HA"')).toBe(inner('HA > 10'))
    expect(inner("SEEN > timestamp '2024-05-31 00:00:00'")).toContain('2024-05-31T00:00:00')
  })
  it('keeps to the order of AND and OR', () => {
    const [a, b, c] = ['HA = 1', 'HA = 2', 'HA = 3'].map(inner)
    expect(inner('HA = 1 OR HA = 2 AND HA = 3')).toBe(`<Or>${a}<And>${b}${c}</And></Or>`)
    expect(inner('(HA = 1 OR HA = 2) AND NOT HA = 3')).toBe(`<And><Or>${a}${b}</Or><Not>${c}</Not></And>`)
  })
  it('writes LIKE, IN, BETWEEN and NULL', () => {
    expect(inner("NAME LIKE 'A_%'")).toBe(`<PropertyIsLike wildCard="%" singleChar="_" escapeChar="\\">${ref('NAME')}${value('A_%')}</PropertyIsLike>`) // prettier-ignore
    expect(inner('HA IN (1, 2)')).toBe(inner('HA = 1 OR HA = 2'))
    expect(inner('HA NOT IN (1)')).toBe(`<Not>${inner('HA = 1')}</Not>`)
    expect(inner('HA BETWEEN 1 AND 2 AND NAME IS NOT NULL')).toBe(
      `<And><PropertyIsBetween>${ref('HA')}<LowerBoundary>${value('1')}</LowerBoundary><UpperBoundary>${value('2')}</UpperBoundary></PropertyIsBetween><Not><PropertyIsNull>${ref('NAME')}</PropertyIsNull></Not></And>`,
    )
  })
  it('puts a box beside the clause', () => {
    const filter = filterOf('HA = 1', { fields, geometry: 'SHAPE', box: [1, 2, 3, 4], epsg: 3005 })
    expect(filter).toContain('<fes:And><fes:BBOX><fes:ValueReference>SHAPE</fes:ValueReference><gml:Envelope srsName="EPSG:3005"><gml:lowerCorner>1 2</gml:lowerCorner><gml:upperCorner>3 4</gml:upperCorner></gml:Envelope></fes:BBOX><fes:PropertyIsEqualTo>') // prettier-ignore
  })
  it.each(['', 'HA', 'HA =', 'OTHER = 1', 'HA + 1 = 2', "UPPER(NAME) = 'A'", 'HA = 1 HA = 2', '(HA = 1', 'HA = NAME', "NAME = 'open", 'HA = 1; DROP'])('refuses %j', (where) => expect(() => inner(where)).toThrow(RangeError)) // prettier-ignore
})

describe('a WMS', () => {
  const style = (name: string) => `<Style><Name>${name}</Name><Title>Style ${name}</Title><LegendURL width="20"><OnlineResource xmlns:xlink="x" xlink:href="${url}?request=GetLegendGraphic&amp;style=${name}"/></LegendURL></Style>` // prettier-ignore
  const xml = `<?xml version="1.0"?><WMS_Capabilities><Service><Name>WMS</Name><Title>Maps &amp; Pictures</Title></Service><Capability>
    <Layer><Title>Everything</Title><EX_GeographicBoundingBox><westBoundLongitude>-139</westBoundLongitude><eastBoundLongitude>-114</eastBoundLongitude><southBoundLatitude>48</southBoundLatitude><northBoundLatitude>60</northBoundLatitude></EX_GeographicBoundingBox>
      <Layer queryable="1"><Name>ex:health</Name><Title>Health</Title>${style('1_2')}${style('2')}</Layer>
      <Layer><Title>Forest</Title>${style('green')}<Layer><Name>ex:stands</Name><Title>Stands</Title><MaxScaleDenominator>50000.0</MaxScaleDenominator></Layer><Layer queryable="0"/></Layer>
    </Layer></Capability></WMS_Capabilities>`
  const access = { fetch: async () => new Response(xml) }
  it('lists its layers in their groups, with their styles and scales', async () => {
    const { title, layers } = await browseWms(url + '?SERVICE=WMS&REQUEST=GetCapabilities', { access })
    expect(title).toBe('Maps & Pictures')
    const [{ title: all, layers: inside }] = layers
    expect([all, ...inside.map((l) => l.title)]).toEqual(['Everything', 'Health', 'Forest'])
    expect(inside[0]).toMatchObject({ name: 'ex:health', extent: [-139, 48, -114, 60], scale: {} })
    expect(inside[0].styles).toEqual([
      { name: '1_2', title: 'Style 1_2', legend: url + '?request=GetLegendGraphic&style=1_2' },
      { name: '2', title: 'Style 2', legend: url + '?request=GetLegendGraphic&style=2' },
    ])
    expect(inside[1].name).toBeUndefined()
    // It has the style and the place of its group.
    expect(inside[1].layers[0]).toMatchObject({ name: 'ex:stands', scale: { max: 50000 }, extent: [-139, 48, -114, 60], styles: [{ name: 'green' }] }) // prettier-ignore
  })
  it('is refused where it has no layers', async () => {
    const empty = { fetch: async () => new Response('<?xml version="1.0"?><WMS_Capabilities/>') }
    await expect(browseWms(url, { access: empty })).rejects.toThrow('lists no WMS layers')
  })
  it('gives the pictures of a map, from the zoom at which there are any', () => {
    const tiles = wmsTiles(url + '?map=a&request=GetCapabilities', { name: 'ex:stands', extent: [-139, 48, -114, 60], scale: { max: 50000 } }, 'green') // prettier-ignore
    expect(tiles).toMatchObject({ size: 512, from: 13, to: 22, bounds: [-139, 48, -114, 60] })
    const { searchParams: q } = new URL(tiles.template)
    expect(Object.fromEntries(q)).toMatchObject({ map: 'a', request: 'GetMap', layers: 'ex:stands', styles: 'green', bbox: '{bbox-epsg-3857}' }) // prettier-ignore
    expect(tiles.template.endsWith('&bbox={bbox-epsg-3857}')).toBe(true)
    expect(wmsTiles(url, { name: 'a', extent: null }).from).toBe(0)
  })
})

it('a server’s list has where each WFS layer is, and the system it is kept in', async () => {
  const xml = `<?xml version="1.0"?><WFS_Capabilities><FeatureTypeList><FeatureType xmlns:ex="http://example.org"><Name>ex:plots</Name><Title>Plots</Title><DefaultCRS>urn:ogc:def:crs:EPSG::3005</DefaultCRS><ows:WGS84BoundingBox><ows:LowerCorner>-139.1 47.6</ows:LowerCorner><ows:UpperCorner>-110.3 60.5</ows:UpperCorner></ows:WGS84BoundingBox></FeatureType></FeatureTypeList></WFS_Capabilities>`
  const [layer] = await browseServer(source, { access: { fetch: async () => new Response(xml) } })
  expect(layer).toMatchObject({ kind: 'layer', name: 'Plots', extent: [-139.1, 47.6, -110.3, 60.5], epsg: 3005 })
})
