import JSZip from 'jszip'
import type { MultiPolygon } from 'geojson'
import { describe, expect, it } from 'vitest'
import { albersToLngLat } from '../bc-albers'
import { createVectorFiles, detectDatasets, expandZips } from '../vector-files'
import { blobSource, FileGeodatabase } from './index'
import { projectBox, projection, touches } from './project'
import { polygonsFromRings } from './rings'

/** Writes little-endian values: just enough of the format to test the reader against known answers. */
class Bytes {
  out: number[] = []
  add(size: number, write: (view: DataView) => void) {
    const view = new DataView(new ArrayBuffer(size))
    write(view)
    this.out.push(...new Uint8Array(view.buffer))
    return this
  }
  u8 = (...v: number[]) => (this.out.push(...v), this)
  i16 = (v: number) => this.add(2, (d) => d.setInt16(0, v, true))
  i32 = (v: number) => this.add(4, (d) => d.setInt32(0, v, true))
  u32 = (v: number) => this.add(4, (d) => d.setUint32(0, v, true))
  i64 = (v: number | bigint) => this.add(8, (d) => d.setBigInt64(0, BigInt(v), true))
  f32 = (v: number) => this.add(4, (d) => d.setFloat32(0, v, true))
  f64 = (...v: number[]) => (v.forEach((n) => this.add(8, (d) => d.setFloat64(0, n, true))), this)
  bytes = (v: Bytes) => (this.out.push(...v.out), this)
  short = (text: string) => this.u8(text.length).wide(text)
  wide = (text: string) => ([...text].forEach((c) => this.i16(c.charCodeAt(0))), this)
  varuint(v: number) {
    while (v > 127) {
      this.out.push((v % 128) | 128)
      v = Math.floor(v / 128)
    }
    return this.u8(v)
  }
  varint(v: number) {
    const [sign, size] = [v < 0 ? 64 : 0, Math.abs(v)]
    if (size < 64) return this.u8(sign | size)
    this.u8(128 | sign | (size % 64))
    return this.varuint(Math.floor(size / 64))
  }
  text = (v: string) => {
    const utf8 = [...new TextEncoder().encode(v)]
    return this.varuint(utf8.length).u8(...utf8)
  }
}
const bytes = () => new Bytes()

const WKT = 'PROJCS["NAD_1983_BC_Environment_Albers",GEOGCS["GCS_North_American_1983"]]'
const [X, Y, SCALE] = [900_000, 500_000, 1000]
const field = (name: string, type: number, width: number, nullable = true) =>
  bytes()
    .short(name)
    .short('')
    .u8(type, width, nullable ? 1 : 0, 0)
const text = (name: string, alias = '') => bytes().short(name).short(alias).u8(4).i32(255).u8(1, 0)
const objectId = () => bytes().short('OBJECTID').short('').u8(6, 4, 2)
const shape = () =>
  bytes().short('SHAPE').short('').u8(7, 0, 1).i16(WKT.length * 2).wide(WKT).u8(1)
    .f64(X, Y, SCALE, 0.001, X, Y, X + 1000, Y + 1000).u8(0).u32(1).f64(0) // prettier-ignore

type Row = { id: number; body: Bytes; deleted?: boolean }
/** A table and its index: version 3 with a map of the blocks present, or version 4 with 64-bit ids. */
function table(kind: number, fields: Bytes[], rows: Row[], version = 3) {
  const header = bytes().i32(4).u32((0x100 | kind) >>> 0).i16(fields.length) // prettier-ignore
  fields.forEach((f) => header.bytes(f))
  const data = bytes().i32(version).i32(rows.length).i32(0).i32(0).i64(rows.length).i64(0).i64(40)
  data.i32(header.out.length).bytes(header)
  const at = new Map<number, number>()
  for (const { id, body, deleted } of rows) {
    at.set(id, data.out.length)
    data.i32(deleted ? -body.out.length : body.out.length).bytes(body)
  }
  const blocks = [...new Set(rows.map(({ id }) => Math.floor((id - 1) / 1024)))].sort((a, b) => a - b)
  const last = Math.max(...rows.map(({ id }) => id))
  const index = bytes().i32(version).i32(blocks.length).i32(version === 3 ? last : 0).i32(5) // prettier-ignore
  for (const block of blocks)
    for (let i = 1; i <= 1024; i++) {
      const offset = at.get(block * 1024 + i) ?? 0
      index.u32(offset).u8(0)
    }
  const mark = (list: number[], size: number) => {
    const map = new Array<number>(size).fill(0)
    for (const bit of list) map[bit >> 3] |= 1 << (bit & 7)
    return map
  }
  if (version === 3) {
    const total = Math.floor((last - 1) / 1024) + 1
    index
      .i32(1)
      .i32(total)
      .i32(blocks.length)
      .i32(0)
      .u8(...mark(blocks, Math.ceil(total / 8)))
  } else {
    const stretches = [...new Set(blocks.map((b) => Math.floor(b / 8192)))]
    const map = bytes().u8(...new Array<number>(22).fill(0))
    const area = new Array<number>(32768).fill(0)
    stretches.forEach((s, i) =>
      mark(
        blocks.filter((b) => Math.floor(b / 8192) === s).map((b) => b % 8192),
        1024,
      ).forEach((v, k) => (area[i * 1024 + k] = v)),
    )
    for (let i = 0; i < area.length; i += 1024) map.u8(...area.slice(i, i + 1024))
    map.i32(stretches.length)
    stretches.forEach((s) => map.i64(s).i64(0).i64(0).i64(0))
    map.u8(...new Array<number>(16).fill(0))
    index.i64(last).i32(map.out.length).bytes(map)
  }
  return { data: new Uint8Array(data.out), index: new Uint8Array(index.out) }
}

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
const guidBytes = (guid: string) => {
  const h = guid.replace(/[{}-]/g, '').match(/../g)!.map((v) => parseInt(v, 16)) // prettier-ignore
  return bytes().u8(h[3], h[2], h[1], h[0], h[5], h[4], h[7], h[6], ...h.slice(8))
}
/** A geodatabase holding one layer, named Blocks. */
const CODED = '{8C368B12-A12E-4C7E-9638-C9C64E69E98F}'
const LAYER_XML = `<DEFeatureClassInfo><GPFieldInfoExs xsi:type='x'><GPFieldInfoEx xsi:type='x'><Name>Name</Name><FieldType>esriFieldTypeString</FieldType></GPFieldInfoEx>
  <GPFieldInfoEx xsi:type='x'><Name>Ha</Name><DomainName>Sizes</DomainName></GPFieldInfoEx></GPFieldInfoExs><SpatialReference><WKID>102190</WKID></SpatialReference></DEFeatureClassInfo>`
const DOMAIN_XML = `<typens:GPCodedValueDomain2 xsi:type='x'><DomainName>Sizes</DomainName><FieldType>esriFieldTypeDouble</FieldType><CodedValues>
  <CodedValue xsi:type='x'><Name>Under &lt; 1</Name><Code xsi:type='xs:double'>0.96</Code></CodedValue>
  <CodedValue xsi:type='x'><Name>Big</Name><Code xsi:type="xs:string">B</Code></CodedValue></CodedValues></typens:GPCodedValueDomain2>`
function geodatabase(layer: ReturnType<typeof table>, blocks = POLYGONS) {
  const names = ['GDB_SystemCatalog', 'GDB_Items', 'Blocks']
  const catalog = table(0, [objectId(), text('Name')], names.map((n, i) => ({ id: i + 1, body: bytes().u8(0).text(n) }))) // prettier-ignore
  const type = bytes().short('Type').short('').u8(10, 38, 0)
  const items = table(0, [objectId(), type, text('Name'), text('Definition')], [
    { id: 1, body: bytes().u8(0).bytes(guidBytes(blocks)).text('Blocks').text(LAYER_XML) },
    { id: 3, body: bytes().u8(0).bytes(guidBytes(CODED)).text('Sizes').text(DOMAIN_XML) },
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
