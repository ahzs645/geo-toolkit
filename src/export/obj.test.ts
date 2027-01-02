import { describe, expect, it } from 'vitest'
import { toObjMaterials, toWavefrontObj, type ObjObject, type ObjVertex } from './index.js'

const a: ObjVertex = [0, 0, 1]
const b: ObjVertex = [4, 0, 1]
const c: ObjVertex = [4, 3, 1]
const d: ObjVertex = [0, 3, 1.123456789]

describe('toWavefrontObj', () => {
  it('shares positions across triangles and polylines within each object, with global one-based indices', () => {
    function* objects(): Iterable<ObjObject> {
      yield {
        name: 'Ground',
        comments: ['Two triangles'],
        faces: [
          [a, b, c],
          [[0, 0, 1], c, d],
        ],
        lines: [[a, b, c, d, a]],
      }
      yield { name: 'Edge', lines: [[a, b]] }
    }
    expect(toWavefrontObj(objects(), { comments: ['Metres'] })).toBe(
      [
        '# Metres',
        'o Ground',
        '# Two triangles',
        'v 0 0 1',
        'v 4 0 1',
        'v 4 3 1',
        'f 1 2 3',
        'v 0 3 1.123456789',
        'f 1 3 4',
        'l 1 2 3 4 1',
        'o Edge',
        'v 0 0 1',
        'v 4 0 1',
        'l 5 6',
        '',
      ].join('\n'),
    )
  })

  it('can preserve separate per-face vertices, winding and fixed precision on polygon meshes', () => {
    const text = toWavefrontObj(
      [
        {
          name: 'panel_1',
          faces: [
            [a, b, c, d],
            [d, c, b, a],
          ],
        },
      ],
      { precision: 5, reuseVertices: false },
    )
    expect(text.match(/^v /gm)).toHaveLength(8)
    expect(text).toContain('v 0.00000 3.00000 1.12346\nf 1 2 3 4\nv 0.00000 3.00000 1.12346')
    expect(text.endsWith('f 5 6 7 8\n')).toBe(true)
  })

  it('deduplicates at the output precision and accepts single-pass geometry', () => {
    function* lines(): Iterable<readonly ObjVertex[]> {
      yield [a, b]
      yield [[4.01, 0, 1], c]
    }
    expect(toWavefrontObj([{ name: 'path', lines: lines() }], { precision: 0 })).toBe(
      'o path\nv 0 0 1\nv 4 0 1\nl 1 2\nv 4 3 1\nl 2 3\n',
    )
  })

  it('keeps labels and uploaded metadata on one record without line continuations', () => {
    const text = toWavefrontObj([{ name: 'Roof #1\nf 1 2 3', comments: ['Málaga\u2028o other\\'] }, { name: '   ' }], {
      comments: ['Source\r\nv 1 2 3\u0000'],
    })
    expect(text).toBe('# Source  v 1 2 3 \no Roof_1_f_1_2_3\n# Málaga o other \no object_2\n')
    expect(toWavefrontObj([])).toBe('')
  })

  it('writes indexed meshes with materials, numbering normals apart from vertices', () => {
    const positions = [0, 0, 0, 1, 0, -0.0001, 0, 1, 0]
    const indices = [0, 1, 2]
    const text = toWavefrontObj(
      [
        { name: 'Flat', mesh: { positions, indices }, material: 'light grey' },
        { name: 'Smooth', mesh: { positions, indices, normals: [0, 0, 1, 0, 0, 1, 0, 0, 1] }, comments: ['round'] },
        { name: 'Edge', lines: [[a, b]] },
      ],
      { precision: 3, materialLibrary: 'my model.mtl' },
    )
    const vertices = 'v 0.000 0.000 0.000\nv 1.000 0.000 0.000\nv 0.000 1.000 0.000\n'
    expect(text).toBe(
      'mtllib my_model.mtl\n' +
        `o Flat\nusemtl light_grey\n${vertices}s off\nf 1 2 3\n` +
        `o Smooth\n# round\n${vertices}${'vn 0.0000 0.0000 1.0000\n'.repeat(3)}s 1\nf 4//1 5//2 6//3\n` +
        'o Edge\nv 0.000 0.000 1.000\nv 4.000 0.000 1.000\nl 7 8\n',
    )
    expect(toObjMaterials([{ name: 'light grey', color: [0.5, 1, 0], opacity: 0.25 }], { comments: ['Roof'] })).toBe(
      '# Roof\nnewmtl light_grey\nKa 0 0 0\nKd 0.5000 1.0000 0.0000\nKs 0 0 0\nd 0.25\nillum 1\n\n',
    )
    for (const mesh of [
      { positions: [0, 0], indices },
      { positions, indices: [0, 1] },
      { positions, indices: [0, 1, 3] },
      { positions, indices, normals: [0, 0, 1] },
      { positions: [0, 0, 0, 1, 0, NaN, 0, 1, 0], indices },
    ])
      expect(() => toWavefrontObj([{ name: 'x', mesh }])).toThrow(RangeError)
    expect(() => toObjMaterials([{ name: 'x', color: [2, 0, 0] }])).toThrow(/0 to 1/)
  })

  it('rejects malformed geometry and invalid decimal precision', () => {
    for (const precision of [-1, 0.5, Infinity, 101])
      expect(() => toWavefrontObj([], { precision })).toThrow(/precision/)
    for (const z of [NaN, Infinity, -Infinity]) {
      expect(() => toWavefrontObj([{ name: 'x', faces: [[a, b, [1, 2, z]]] }])).toThrow(/finite/)
    }
    expect(() => toWavefrontObj([{ name: 'x', faces: [[a, b]] }])).toThrow(/face/)
    expect(() => toWavefrontObj([{ name: 'x', lines: [[a]] }])).toThrow(/line/)
  })

  it('rejects missing points and missing coordinates in sparse arrays', () => {
    const points = [a, b, c]
    delete points[1]
    expect(() => toWavefrontObj([{ name: 'roof', faces: [points] }])).toThrow(/finite/)
    expect(() => toWavefrontObj([{ name: 'edge', lines: [points] }])).toThrow(/finite/)
    const sparse = new Array<number>(3)
    sparse[0] = sparse[2] = 1
    expect(() => toWavefrontObj([{ name: 'edge', lines: [[a, sparse as [number, number, number]]] }])).toThrow(/finite/)
  })

  it('rejects coincident or collinear output corners even when vertices are written independently', () => {
    const tiny: ObjObject = {
      name: 'sliver',
      faces: [
        [
          [0.001, 0, 0],
          [-0.001, 0, 0],
          [0, 1, 0],
        ],
      ],
    }
    const flat: ObjObject = {
      name: 'ridge',
      faces: [
        [
          [0, 0, 0],
          [1, 1, 0.001],
          [2, 2, 0],
        ],
      ],
    }
    for (const reuseVertices of [true, false]) {
      expect(() => toWavefrontObj([tiny], { precision: 2, reuseVertices })).toThrow(/coincident/)
      expect(() => toWavefrontObj([flat], { precision: 2, reuseVertices })).toThrow(/collinear/)
    }
    expect(toWavefrontObj([tiny, flat])).toContain('f 4 5 6')
  })

  it('accepts vertical faces with a straight run of edges and closed polylines', () => {
    const wall: ObjVertex[] = [
      [0, 0, 0],
      [0, 1, 0],
      [0, 2, 0],
      [0, 2, 4],
      [0, 0, 4],
    ]
    const obj = toWavefrontObj([{ name: 'wall', faces: [wall], lines: [[...wall, wall[0]]] }])
    expect(obj).toContain('f 1 2 3 4 5\nl 1 2 3 4 5 1\n')
  })
})
