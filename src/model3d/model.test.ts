import { describe, expect, it } from 'vitest'
import {
  cityJsonSolids,
  hexColor,
  modelBounds,
  modelTiles,
  orient,
  srgbToLinear,
  triangleCount,
  writeGlb,
  type CitySolidOptions,
  type Model3d,
  type ModelTilesOptions,
} from './index.js'

const header = {
  type: 'CityJSON',
  version: '2.0',
  metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/3157', geographicalExtent: [0, 0, 0, 0, 0, 0] },
  transform: { scale: [0.5, 0.5, 0.5], translate: [500000, 5900000, 710] },
}
const options: CitySolidOptions = {
  origin: { kind: 'grid', epsg: 3157, easting: 500000, northing: 5900000, elevation: 700, verticalDatum: 'survey' },
  name: 'Courtyard',
  lod: '2.2',
  color: ({ surface }) => hexColor(surface === 'RoofSurface' ? '#f90' : '#257'),
  attributes: () => ({ verified: false }),
}

function feature(id: string, offset = 0) {
  // A courtyard, with an extra collinear corner on one wall.
  const xy = [
    [0, 0],
    [2, 0],
    [8, 0],
    [8, 8],
    [0, 8],
    [2, 2],
    [2, 6],
    [6, 6],
    [6, 2],
  ]
  const rings = [
    [0, 1, 2, 3, 4],
    [5, 6, 7, 8],
  ]
  return extrude(id, xy, rings, offset)
}

function extrude(id: string, xy: number[][], rings: number[][], offset = 0) {
  const n = xy.length
  const floor = rings.map((r) => [...r].reverse())
  const roof = rings.map((r) => r.map((i) => i + n))
  const walls = rings.flatMap((r) =>
    r.map((a, i) => {
      const b = r[(i + 1) % r.length]
      return [[a, b, b + n, a + n]]
    }),
  )
  const geometry = {
    type: 'Solid',
    lod: '2.2',
    boundaries: [[floor, roof, ...walls]],
    semantics: {
      surfaces: [{ type: 'GroundSurface' }, { type: 'RoofSurface' }, { type: 'WallSurface' }],
      values: [[0, 1, ...walls.map(() => 2)]],
    },
  }
  return {
    type: 'CityJSONFeature',
    id,
    CityObjects: { [id + '-1']: { geometry: [geometry] } },
    vertices: [0, 6].flatMap((z) => xy.map(([x, y]) => [x + offset, y, z])),
  }
}
function lines(...features: unknown[]) {
  return [header, ...features].map((v) => JSON.stringify(v)).join('\n')
}
function read(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint32(0, true)).toBe(0x46546c67)
  expect(view.getUint32(4, true)).toBe(2)
  expect(view.getUint32(8, true)).toBe(bytes.length)
  const length = view.getUint32(12, true)
  const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)))
  const bin = 28 + length
  expect(bytes.length - bin).toBe(gltf.buffers[0].byteLength)
  return { gltf, bin }
}
describe('projected CityJSONSequence', () => {
  it('preserves hole area, outward winding, shared corners, projection and local units', () => {
    const model = cityJsonSolids(lines(feature('a')), options)
    expect(model.parts).toHaveLength(3)
    expect(modelBounds(model.parts)).toEqual([0, 0, 10, 4, 4, 13])
    expect(triangleCount(model)).toBe(36)
    for (const p of model.parts.slice(0, 2)) {
      const v = p.positions,
        t = p.indices
      let area = 0
      for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * 3,
          b = t[i + 1] * 3,
          c = t[i + 2] * 3
        area += ((v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (v[b + 1] - v[a + 1])) / 2
      }
      expect(area).toBe(p.attributes?.surface === 'RoofSurface' ? 12 : -12)
    }
    const { gltf } = read(writeGlb(model))
    expect(gltf.asset).toMatchObject({ generator: 'geo-toolkit', version: '2.0' })
    expect(gltf.extras).toMatchObject({
      origin: options.origin,
      units: 'metres',
      projectedBounds: [500000, 5900000, 710, 500004, 5900004, 713],
      featureCount: 1,
      lod: '2.2',
    })
    expect(gltf.nodes[1].extras).toMatchObject({ object: 'a-1', feature: 'a', surface: 'RoofSurface', verified: false })
    expect(gltf.accessors[0]).toMatchObject({ min: [0, 10, -4], max: [4, 10, 0] })
    expect(gltf.materials).toHaveLength(2)
  })
  it('triangulates exactly collinear grid corners before a large projected translation', () => {
    const xy = [
      [1000, -2000],
      [3000, -1000],
      [2000, 1000],
      [0, 0],
      [1, -2],
    ]
    const solid = extrude(
      'corner',
      xy.map(([x, y]) => [x + 650000, y + 680000]),
      [[0, 1, 2, 3, 4]],
    )
    const scaled = { ...header, transform: { ...header.transform, scale: [0.001, 0.001, 0.5] } }
    const sequence = [scaled, solid].map((v) => JSON.stringify(v)).join('\n')
    const model = cityJsonSolids(sequence, options)
    expect(triangleCount(model)).toBe(16)
    for (const p of model.parts.slice(0, 2)) {
      const v = Array.from(p.positions, (n) => Math.round(n * 1000))
      for (let i = 0; i < p.indices.length; i += 3) {
        const a = p.indices[i] * 3,
          b = p.indices[i + 1] * 3,
          c = p.indices[i + 2] * 3
        const area = (v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[b + 1] - v[a + 1]) * (v[c] - v[a])
        expect(Math.sign(area)).toBe(p.attributes?.surface === 'RoofSurface' ? 1 : -1)
      }
    }
  })
  it('requires a complete selection, a matching origin and a watertight solid', () => {
    const sequence = lines(feature('a'), feature('b', 80))
    expect(cityJsonSolids(sequence, { ...options, selected: new Set(['b']) }).parts[0].name).toMatch(/^b-/)
    expect(() => cityJsonSolids(sequence, { ...options, selected: new Set(['a', 'c']) })).toThrow(/Missing/)
    expect(() => cityJsonSolids(lines(feature('a'), feature('a')), options)).toThrow(/Repeated/)
    expect(() => cityJsonSolids(sequence, { ...options, lod: '1.2' })).toThrow(/LoD/)
    expect(() => cityJsonSolids(sequence, { ...options, origin: { ...options.origin, epsg: 3005 } })).toThrow(
      /coordinate/,
    )
    const open = feature('a')
    open.CityObjects['a-1'].geometry[0].boundaries[0].pop()
    expect(() => cityJsonSolids(lines(open), options)).toThrow(/Unpaired/)
    const flipped = feature('a')
    flipped.CityObjects['a-1'].geometry[0].boundaries[0][2][0].reverse()
    expect(() => cityJsonSolids(lines(flipped), options)).toThrow(/Repeated directed/)
  })
  it('refuses invalid buffers and empty models', () => {
    const model = cityJsonSolids(lines(feature('a')), options)
    expect(() => writeGlb({ ...model, parts: [] })).toThrow(/no triangles/)
    expect(() => writeGlb({ ...model, parts: [{ ...model.parts[0], indices: [1, 2, 800] }] })).toThrow(/outside/)
  })
})
describe('shared model materials and axes', () => {
  const model = cityJsonSolids(lines(feature('a')), options)
  const part = { ...model.parts[0], color: hexColor('#639') }
  it('groups by opacity as well as colour and preserves the opaque default', () => {
    const { gltf } = read(writeGlb({ ...model, parts: [part, { ...part, opacity: 0.5 }, { ...part, opacity: 1 }] }))
    expect(gltf.materials).toHaveLength(2)
    const linear = part.color.map(srgbToLinear)
    expect(gltf.materials[0].alphaMode).toBeUndefined()
    expect(gltf.materials[0].pbrMetallicRoughness.baseColorFactor).toEqual([...linear, 1])
    expect(gltf.materials[1]).toMatchObject({
      alphaMode: 'BLEND',
      pbrMetallicRoughness: { baseColorFactor: [...linear, 0.5] },
    })
    for (const opacity of [-0.01, NaN, Infinity, 1.01])
      expect(() => writeGlb({ ...model, parts: [{ ...part, opacity }] })).toThrow(/opacity/)
  })
  it('shares an image across untinted, transparent and tinted surfaces', () => {
    const texture = {
      uvs: new Float32Array((part.positions.length / 3) * 2),
      mime: 'image/png' as const,
      image: Uint8Array.from(
        atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4XmNwOPC/AQAFwwKARG++RQAAAABJRU5ErkJggg=='),
        (c) => c.charCodeAt(0),
      ),
    }
    const { gltf } = read(
      writeGlb({
        ...model,
        parts: [
          { ...part, texture },
          { ...part, texture: { ...texture, useAlpha: true } },
          { ...part, opacity: 0.25, texture: { ...texture, tint: true } },
        ],
      }),
    )
    expect(gltf.images).toHaveLength(1)
    expect(gltf.materials[0].alphaMode).toBeUndefined()
    expect(gltf.materials[0].pbrMetallicRoughness.baseColorFactor).toBeUndefined()
    expect(gltf.materials[1].alphaMode).toBe('BLEND')
    expect(gltf.materials[2]).toMatchObject({
      alphaMode: 'BLEND',
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        baseColorFactor: [...part.color.map(srgbToLinear), 0.25],
      },
    })
  })
  it('keeps Z up on request and rotates north to negative Z for Y up', () => {
    expect(orient('Z', 3, 4, 5)).toEqual([3, 4, 5])
    expect(orient('Y', 3, 4, 5)).toEqual([3, 5, -4])
  })
})
describe('3D Tiles 1.1', () => {
  const model: Model3d = cityJsonSolids(lines(feature('a'), feature('b', 180)), options)
  const tiling: ModelTilesOptions = {
    anchor: [0, 0, 0],
    objectId: (p) => String(p.attributes?.feature),
    cellMetres: 50,
    geographic: (x, y, z) => [x / 111319.49, y / 110574.27, z - 10],
    placement: 'Local ground at zero.',
  }
  it('keeps all material groups of a feature together and uses a right-handed ECEF transform', () => {
    const { tileset, files } = modelTiles(model, tiling)
    expect(tileset.asset.version).toBe('1.1')
    expect(tileset.root.children).toHaveLength(2)
    expect(tileset.root.transform.map((v) => v || 0)).toEqual([0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 6378137, 0, 0, 1])
    for (const child of tileset.root.children) {
      const encode = files.get(child.content.uri)!
      const bytes = encode()
      const { gltf, bin } = read(bytes)
      expect(gltf.meshes).toHaveLength(3)
      expect(gltf.extras.origin.kind).toBe('lonlat')
      for (const mesh of gltf.meshes) {
        const accessor = gltf.accessors[mesh.primitives[0].attributes.POSITION]
        const view = gltf.bufferViews[accessor.bufferView]
        const p = new Float32Array(bytes.buffer, bin + view.byteOffset, accessor.count * 3)
        for (let i = 0; i < p.length; i += 3) {
          const xyz = [p[i], -p[i + 2], p[i + 1]]
          for (const { box } of [child.boundingVolume, tileset.root.boundingVolume])
            for (let k = 0; k < 3; k++) expect(Math.abs(xyz[k] - box[k])).toBeLessThanOrEqual(box[3 + k * 4] + 1e-8)
        }
      }
    }
  })
  it('rejects a missing height reference and invalid anchors', () => {
    expect(() => modelTiles(model, { ...tiling, placement: '' })).toThrow(/placement/)
    expect(() => modelTiles(model, { ...tiling, anchor: [0, 91, 0] })).toThrow(/WGS84/)
  })
})
