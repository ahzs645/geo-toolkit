import JSZip from 'jszip'
import type { MultiPolygon } from 'geojson'
import { describe, expect, it } from 'vitest'
import { albersToLngLat } from '../bc-albers'
import { createVectorFiles, detectDatasets, expandZips } from '../vector-files'
import { blobSource, FileGeodatabase } from './index'
import { projectBox, projection, touches } from './project'
import { polygonsFromRings } from './rings'
import { Bytes, bytes, field, guidBytes, objectId, table, text } from './tables.test.helper'

const WKT = 'PROJCS["NAD_1983_BC_Environment_Albers",GEOGCS["GCS_North_American_1983"]]'
const [X, Y, SCALE] = [900_000, 500_000, 1000]
const shape = () =>
  bytes().short('SHAPE').short('').u8(7, 0, 1).i16(WKT.length * 2).wide(WKT).u8(1)
    .f64(X, Y, SCALE, 0.001, X, Y, X + 1000, Y + 1000).u8(0).u32(1).f64(0) // prettier-ignore

type Ring = Array<[number, number]>
/** Rings in metres from the corner of the layer's grid, clockwise for areas. */
function polygon(rings: Ring[], curves?: Bytes, curveCount = 0) {
  const all = rings.flat().map(([x, y]) => [Math.round(x * SCALE), Math.round(y * SCALE)])
  const [xs, ys] = [all.map((p) => p[0]), all.map((p) => p[1])]
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)]
  const out = bytes().varuint(curves ? 51 + 0x20000000 : 5).varuint(all.length).varuint(rings.length) // prettier-ignore
  if (curves) out.varuint(curveCount)
  out.varuint(x0).varuint(y0).varuint(Math.max(...xs) - x0).varuint(Math.max(...ys) - y0) // prettier-ignore
  rings.slice(0, -1).forEach((ring) => out.varuint(ring.length))
  let [px, py] = [0, 0]
  for (const [x, y] of all) {
    out.varint(x - px).varint(y - py)
    ;[px, py] = [x, y]
  }
  if (curves) out.bytes(curves)
  return bytes().varuint(out.out.length).bytes(out)
}
const square = (x: number, y: number, size: number): Ring => [
  [x, y], [x, y + size], [x + size, y + size], [x + size, y], [x, y],
] // prettier-ignore
const hole = (ring: Ring): Ring => [...ring].reverse()

const POLYGONS = '{70737809-852C-4A03-9E22-2CECEA5B9BFA}'
const RASTER = '{5ED667A3-9CA9-44A2-8029-D95BF23704B9}'
/** A geodatabase holding one layer, named Blocks. */
const CODED = '{8C368B12-A12E-4C7E-9638-C9C64E69E98F}'
const RANGE = '{C29DA988-8C3E-45F7-8B5C-18E51EE7BEB4}'
const RANGE_XML = `<typens:GPRangeDomain2 xsi:type='x'><DomainName>Rates</DomainName><FieldType>esriFieldTypeSingle</FieldType><Description>Per year</Description>
  <MaxValue xsi:type='xs:float'>4.5</MaxValue><MinValue xsi:type='xs:float'>0</MinValue></typens:GPRangeDomain2>`
const SUBTYPES_XML = `<AliasName>City blocks</AliasName><SubtypeFieldName>Kind</SubtypeFieldName><DefaultSubtypeCode>2</DefaultSubtypeCode><Subtypes xsi:type='x'>
  <Subtype xsi:type='x'><SubtypeName>Park &amp; ride</SubtypeName><SubtypeCode>1</SubtypeCode><FieldInfos xsi:type='x'></FieldInfos></Subtype>
  <Subtype xsi:type='x'><SubtypeName>Street</SubtypeName><SubtypeCode>2</SubtypeCode><FieldInfos xsi:type='x'>
  <SubtypeFieldInfo xsi:type='x'><FieldName>Rate</FieldName><DomainName>Rates</DomainName><DefaultValue xsi:type='xs:float'>1.5</DefaultValue></SubtypeFieldInfo></FieldInfos></Subtype></Subtypes>
  <EditorTrackingEnabled>true</EditorTrackingEnabled><CreatorFieldName>Made_By</CreatorFieldName><CreatedAtFieldName>Made</CreatedAtFieldName><EditorFieldName></EditorFieldName><IsTimeInUTC>true</IsTimeInUTC>
  <AttributeRules xsi:type='x'><AttributeRule xsi:type='x'><Id>1</Id><Name>Fill in</Name><Type>esriARTCalculation</Type><FieldName>Ha</FieldName><SubtypeCode>-1</SubtypeCode><Description></Description>
  <ErrorNumber>-1</ErrorNumber><IsEnabled>true</IsEnabled><ScriptExpression>$feature.Rate &lt; 2</ScriptExpression><TriggeringEvents>esriARTEInsert|esriARTEUpdate</TriggeringEvents><Batch>false</Batch></AttributeRule>
  <AttributeRule xsi:type='x'><Id>2</Id><Name>Low</Name><Type>esriARTValidation</Type><SubtypeCode>-1</SubtypeCode><ErrorNumber>7</ErrorNumber><ErrorMessage>Too high</ErrorMessage><IsEnabled>true</IsEnabled>
  <ScriptExpression>$feature.Rate &lt; 9</ScriptExpression><Batch>true</Batch><Severity>2</Severity></AttributeRule></AttributeRules>`
const LAYER_XML = `<DEFeatureClassInfo><GPFieldInfoExs xsi:type='x'><GPFieldInfoEx xsi:type='x'><Name>Name</Name><FieldType>esriFieldTypeString</FieldType></GPFieldInfoEx>
  <GPFieldInfoEx xsi:type='x'><Name>Ha</Name><DomainName>Sizes</DomainName><DefaultValueNumeric>0.96</DefaultValueNumeric><IsNullable>false</IsNullable></GPFieldInfoEx>
  <GPFieldInfoEx xsi:type='x'><Name>Rate</Name><DomainName>Rates</DomainName></GPFieldInfoEx></GPFieldInfoExs>${SUBTYPES_XML}<SpatialReference><WKID>102190</WKID></SpatialReference></DEFeatureClassInfo>`
const DOMAIN_XML = `<typens:GPCodedValueDomain2 xsi:type='x'><DomainName>Sizes</DomainName><FieldType>esriFieldTypeDouble</FieldType><CodedValues>
  <CodedValue xsi:type='x'><Name>Under &lt; 1</Name><Code xsi:type='xs:double'>0.96</Code></CodedValue>
  <CodedValue xsi:type='x'><Name>Big</Name><Code xsi:type="xs:string">B</Code></CodedValue></CodedValues></typens:GPCodedValueDomain2>`
function geodatabase(layer: ReturnType<typeof table>, blocks = POLYGONS) {
  const names = ['GDB_SystemCatalog', 'GDB_Items', 'Blocks', 'Gone']
  const catalog = table(0, [objectId(), text('Name')], names.map((n, i) => ({ id: i + 1, body: bytes().u8(0).text(n) }))) // prettier-ignore
  const type = bytes().short('Type').short('').u8(10, 38, 0)
  const items = table(0, [objectId(), type, text('Name'), text('Definition')], [
    { id: 1, body: bytes().u8(0).bytes(guidBytes(blocks)).text('Blocks').text(LAYER_XML) },
    { id: 3, body: bytes().u8(0).bytes(guidBytes(CODED)).text('Sizes').text(DOMAIN_XML) },
    { id: 5, body: bytes().u8(0).bytes(guidBytes(RANGE)).text('Rates').text(RANGE_XML) },
    { id: 2, body: bytes().u8(0).bytes(guidBytes(POLYGONS)).text('Gone').text('') },
    { id: 4, body: bytes().u8(0).bytes(guidBytes(RASTER)).text('Slope').text('') },
  ]) // prettier-ignore
  const files = new Map<string, Blob>()
  ;[catalog, items, layer].forEach(({ data, index }, i) => {
    files.set(`a0000000${i + 1}.gdbtable`, new Blob([data]))
    files.set(`a0000000${i + 1}.gdbtablx`, new Blob([index]))
  })
  return files
}
const open = (files: Map<string, Blob>) => new FileGeodatabase(new Map([...files].map(([n, b]) => [n, blobSource(b)])))

const FIELDS = [
  objectId(), shape(), text('Name', 'Name of block'), field('Ha', 3, 8), field('Rate', 2, 4), field('Big', 13, 8), field('Cut', 5, 8),
] // prettier-ignore
const row = (geometry: Bytes, name: string, ha: number) =>
  bytes()
    .u8(0)
    .bytes(geometry)
    .text(name)
    .f64(ha)
    .f32(0.1)
    .i64(2n ** 60n)
    .f64(45413.5)
const area = (g: unknown) =>
  (g as MultiPolygon).coordinates.flat().reduce((sum, ring) => {
    const [x0, y0] = ring[0]
    return sum + ring.slice(1).reduce((s, [x, y], i) => s + ((ring[i][0] - x0) * (y - y0) - (x - x0) * (ring[i][1] - y0)) / 2, 0) // prettier-ignore
  }, 0)
const plain = () =>
  geodatabase(
    table(4, FIELDS, [
      { id: 1, body: row(polygon([square(0, 0, 100), hole(square(40, 40, 20))]), 'Été', 0.96) },
      { id: 2, body: row(polygon([square(0, 0, 1)]), 'deleted', 0), deleted: true },
      { id: 5000, body: row(polygon([square(500, 500, 10)]), 'far', 0.01) },
      { id: 5001, body: bytes().u8(0b111111) },
    ]),
  )

describe('reading a File Geodatabase', () => {
  it('lists the layers it holds, without those whose files are gone', async () => {
    const gdb = open(plain())
    expect(await gdb.layerNames()).toEqual(['Blocks'])
    expect(await gdb.rasterNames()).toEqual(['Slope'])
    const layer = await gdb.layer('Blocks')
    expect([layer.geometry, layer.wkid, layer.hasZ]).toEqual(['polygon', 3005, false])
    expect(layer.fields.map((f) => [f.name, f.type])).toEqual([
      ['Name', 'string'], ['Ha', 'float64'], ['Rate', 'float32'], ['Big', 'int64'], ['Cut', 'datetime'],
    ]) // prettier-ignore
  })

  it('names the rasters it holds and does not list them as layers', async () => {
    const files = geodatabase(table(4, FIELDS, [{ id: 1, body: row(polygon([square(0, 0, 1)]), 'cell', 1) }]), RASTER)
    const gdb = open(files)
    expect([await gdb.layerNames(), await gdb.rasterNames()]).toEqual([[], ['Blocks', 'Slope']])
    const picked = [...files].map(([name, blob]) => ({ path: 'dem.gdb/' + name, file: new File([blob], name) }))
    const [dataset] = detectDatasets(picked, 'r')
    // GDAL is not asked: the answer is that there are rasters only.
    const gis = createVectorFiles(() => Promise.reject(new Error('GDAL was loaded')))
    expect([await gis.listLayers([dataset], dataset), await gis.listRasters(dataset)]).toEqual([
      [],
      ['Blocks', 'Slope'],
    ])
  })

  it('gives aliases, lengths and the descriptions of coded values', async () => {
    const [name, ha, rate] = (await open(plain()).layer('Blocks')).fields
    expect(name).toEqual({ name: 'Name', alias: 'Name of block', type: 'string', length: 255 })
    expect(ha.domain).toEqual({ name: 'Sizes', codes: [[0.96, 'Under < 1'], ['B', 'Big']] }) // prettier-ignore
    expect(rate.domain).toBeUndefined()
  })

  it('gives subtypes, ranges, defaults, editor tracking and attribute rules', async () => {
    const gdb = open(plain())
    const layer = await gdb.layer('Blocks')
    const [, ha, rate] = layer.fields
    expect([layer.alias, ha.default, ha.required, rate.range]).toEqual([
      'City blocks', 0.96, true, { name: 'Rates', min: 0, max: 4.5 },
    ]) // prettier-ignore
    expect(layer.subtypes).toEqual({
      field: 'Kind',
      default: 2,
      list: [
        { code: 1, name: 'Park & ride', fields: {} },
        { code: 2, name: 'Street', fields: { Rate: { domain: 'Rates', default: 1.5 } } },
      ],
    })
    expect(layer.tracking).toEqual({ creator: 'Made_By', created: 'Made', utc: true })
    expect(layer.rules).toEqual([
      { name: 'Fill in', type: 'calculation', field: 'Ha', expression: '$feature.Rate < 2', triggers: ['insert', 'update'], enabled: true, batch: false },
      { name: 'Low', type: 'validation', expression: '$feature.Rate < 9', triggers: [], errorNumber: 7, errorMessage: 'Too high', severity: 2, enabled: true, batch: true },
    ]) // prettier-ignore
    expect((await gdb.domains()).map(({ name, description, fieldType }) => [name, description, fieldType])).toEqual([
      ['Sizes', undefined, 'float64'],
      ['Rates', 'Per year', 'float32'],
    ])
  })

  it('reads shapes, holes and values, keeps ids across gaps and leaves deleted rows out', async () => {
    const { features } = await open(plain()).read('Blocks')
    expect(features.map((f) => f.id)).toEqual([1, 5000, 5001])
    expect(area(features[0].geometry)).toBeCloseTo(9600, 6)
    expect((features[0].geometry as MultiPolygon).coordinates.map((p) => p.length)).toEqual([2])
    // A 32-bit 0.1 is 0.1, and a 64-bit whole number past 2^53 keeps all its digits.
    expect(features[0].properties).toEqual({ Name: 'Été', Ha: 0.96, Rate: 0.1, Big: '1152921504606846976', Cut: '2024-05-01T12:00:00' }) // prettier-ignore
    expect(features[2].geometry).toBeNull()
    expect(Object.values(features[2].properties!)).toEqual([null, null, null, null, null])
  })

  it('reads only the area and the fields asked for', async () => {
    const box: [number, number, number, number] = [X + 505, Y + 505, X + 506, Y + 506]
    const { features } = await open(plain()).read('Blocks', { fields: ['Name'], boxes: [box] })
    expect(features.map((f) => f.properties)).toEqual([{ Name: 'far' }])
    await expect(open(plain()).read('Blocks', { fields: ['Nme'] })).rejects.toThrow('no field named Nme')
  })

  it('finds rows by 64-bit id in a sparse table', async () => {
    const ids = [3, 123_456, 1_234_567_890]
    const rows = ids.map((id) => ({ id, body: row(polygon([square(0, 0, 1)]), String(id), 1) }))
    const { features } = await open(geodatabase(table(4, FIELDS, rows, 4))).read('Blocks')
    expect(features.map((f) => [f.id, f.properties!.Name])).toEqual(ids.map((id) => [id, String(id)]))
  })

  it('follows true curves to within the deviation asked for', async () => {
    // A circle of 50 m from two half arcs: one by its centre, one through a point on it.
    const [cx, cy] = [X + 100, Y + 100]
    const curves = bytes()
      .varuint(0).varuint(1).f64(cx, cy).i32(0)
      .varuint(1).varuint(1).f64(cx, cy - 50).i32(0x80) // prettier-ignore
    const ring: Ring = [[50, 100], [150, 100], [50, 100]] // prettier-ignore
    const files = () => geodatabase(table(4, FIELDS, [{ id: 1, body: row(polygon([ring], curves, 2), 'pad', 1) }]))
    const fine = await open(files()).read('Blocks')
    expect(fine.curved).toBe(1)
    expect(area(fine.features[0].geometry)).toBeCloseTo(Math.PI * 2500, 0)
    const rough = await open(files()).read('Blocks', { deviation: 1 })
    const points = (rough.features[0].geometry as MultiPolygon).coordinates[0][0]
    expect(points.length).toBeLessThan(40)
    for (const [x, y] of points) expect(Math.hypot(x - cx, y - cy)).toBeCloseTo(50, 6)
  })

  it('says a compressed layer has to be uncompressed, and that a missing file is missing', async () => {
    const files = plain()
    files.delete('a00000003.gdbtablx')
    await expect(open(files).layer('Blocks')).rejects.toThrow('no a00000003.gdbtablx')
    files.set('a00000003.gdbtable.cdf', new Blob([]))
    await expect(open(files).layer('Blocks')).rejects.toThrow('compressed')
  })

  it('reports a damaged shape and still reads the rest', async () => {
    const bad = bytes().varuint(4).varuint(5).varuint(9999).varuint(1).u8(0) // prettier-ignore
    const rows = [bad, polygon([square(0, 0, 1)])].map((g, i) => ({ id: i + 1, body: row(g, 'x', 1) }))
    const { features, unreadable } = await open(geodatabase(table(4, FIELDS, rows))).read('Blocks')
    expect(unreadable.map((u) => u.id)).toEqual([1])
    expect(features.map((f) => !!f.geometry)).toEqual([false, true])
  })
})

describe('polygons from rings', () => {
  const at = (ring: Ring) => ring.map((p) => [...p])
  it('gives a hole to the ring that holds it, wherever it is listed', () => {
    const rings = [square(0, 0, 100), square(200, 0, 10), hole(square(10, 10, 5)), square(11, 11, 1)].map(at)
    expect(polygonsFromRings(rings).map((p) => p.length)).toEqual([2, 1, 1])
  })
  it('finds the holes of a ring with very many points', () => {
    // A comb of 1,000 teeth: a hole in every tooth, and an area in every gap between two.
    const teeth = 1000
    const comb: Ring = [[0, 0]]
    for (let i = 0; i < teeth; i++) comb.push([i * 10, 10], [i * 10, 100], [i * 10 + 6, 100], [i * 10 + 6, 10])
    comb.push([teeth * 10, 0], [0, 0])
    const holes = Array.from({ length: teeth }, (_, i) => hole(square(i * 10 + 1, 50, 2)))
    const islands = Array.from({ length: teeth - 1 }, (_, i) => square(i * 10 + 7, 50, 2))
    const polygons = polygonsFromRings([...holes, comb, ...islands].map(at))
    expect(polygons.map((p) => p.length)).toEqual([teeth + 1, ...islands.map(() => 1)])
    // Holes of those areas go to them, not to the comb, whose bounds hold them too.
    const small = islands.map(([[x, y]]) => hole(square(x + 0.5, y + 0.5, 1)))
    expect(polygonsFromRings([comb, ...small, ...islands].map(at)).map((p) => p.length)).toEqual([
      1,
      ...islands.map(() => 2),
    ])
  })
  it('goes by nesting when every ring runs the same way', () => {
    for (const turn of [(r: Ring) => r, hole]) {
      const rings = [square(10, 10, 5), square(0, 0, 100), square(11, 11, 1)].map((r) => at(turn(r)))
      const polygons = polygonsFromRings(rings)
      expect(polygons.map((p) => p.length)).toEqual([2, 1])
      expect(area({ coordinates: polygons })).toBeCloseTo(10_000 - 25 + 1, 6)
    }
  })
})

describe('through vector-files', () => {
  const noGdal = createVectorFiles(async () => {
    throw new Error('GDAL was asked for')
  })
  async function zipped(files: Map<string, Blob>) {
    const zip = new JSZip()
    for (const [name, blob] of files) zip.file(`out/B.gdb/${name}`, await blob.arrayBuffer())
    const data = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    const file = new File([data as Uint8Array<ArrayBuffer>], 'in.zip')
    return expandZips(detectDatasets([{ file, path: 'in.zip' }], 'z'))
  }

  it('reads a zipped geodatabase without downloading GDAL', async () => {
    const all = await zipped(plain())
    expect(await noGdal.listLayers(all, all[0])).toMatchObject([
      { name: 'Blocks', geometryType: 'MultiPolygon', epsg: 3005, crs: 'NAD83 / BC Albers', extent: expect.any(Array) },
    ])
    expect(await noGdal.listRasters(all[0])).toEqual(['Slope'])
    const read = await noGdal.readLayer(all, all[0], 'Blocks', { fields: ['name'], targetEpsg: 4326 })
    const [lng, lat] = (read.features[0].geometry as MultiPolygon).coordinates[0][0][0]
    const expected = albersToLngLat(X, Y)
    expect(lng).toBeCloseTo(expected[0], 8)
    expect(lat).toBeCloseTo(expected[1], 8)
    expect(read.features[0].properties).toEqual({ Name: 'Été' })
  })

  it('opens the layers beside a compressed one, and says why that one is left out', async () => {
    const files = plain()
    files.set('a00000004.gdbtable.cdf', new Blob([]))
    const all = await zipped(files)
    expect((await noGdal.listLayers(all, all[0])).map(({ name }) => name)).toEqual(['Blocks'])
    expect(await noGdal.listUnread(all[0])).toEqual([{ name: 'Gone', why: expect.stringContaining('compressed') }])
    // With nothing else to open, the reason is the answer.
    for (const end of ['gdbtable', 'gdbtablx']) files.delete('a00000003.' + end)
    files.set('a00000003.gdbtable.cdf', new Blob([]))
    const none = await zipped(files)
    await expect(noGdal.listLayers(none, none[0])).rejects.toThrow('compressed')
  })

  it('goes by the shape, not its bounds, inside a box', async () => {
    const all = await zipped(plain())
    const read = (box: [number, number, number, number]) => noGdal.readLayer(all, all[0], 'Blocks', { fields: [], boxes: [box] }) // prettier-ignore
    expect((await read([X + 45, Y + 45, X + 50, Y + 50])).features).toHaveLength(0)
    expect((await read([X + 5, Y + 5, X + 6, Y + 6])).features).toHaveLength(1)
  })

  it('leaves a datum shift to GDAL', async () => {
    const all = await zipped(plain())
    await expect(noGdal.readLayer(all, all[0], 'Blocks', { fields: [], targetEpsg: 4267 })).rejects.toThrow('GDAL was asked for') // prettier-ignore
    expect(projection(3005, 4267)).toBeNull()
  })

  it('covers a box that bends in the other system', () => {
    const back = projection(3005, 4326)!
    const [west, south, east, north] = projectBox([500_000, 500_000, 1_500_000, 1_500_000], back)
    const [, top] = back(1_000_000, 1_500_000)
    expect(north).toBeGreaterThan(top)
    expect([west < east, south < north]).toEqual([true, true])
    expect(touches({ type: 'LineString', coordinates: [[0, 0], [10, 10]] }, [4, 5, 6, 7])).toBe(true) // prettier-ignore
    expect(touches({ type: 'LineString', coordinates: [[0, 0], [10, 10]] }, [6, 1, 9, 4])).toBe(false) // prettier-ignore
  })
})
