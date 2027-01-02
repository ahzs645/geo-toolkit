import { describe, expect, it } from 'vitest'
import { toDxf, type DxfEntity, type DxfPoint } from './index.js'

const a: DxfPoint = [0, 0]
const b: DxfPoint = [2, 0]
const c: DxfPoint = [2, 3]
const line = { layer: 'path', points: [a, b] }

describe('toDxf', () => {
  it('uses metre units, circle bounds and unique handles linked to real owner records', () => {
    function* entities(): Iterable<DxfEntity> {
      yield line
      yield { layer: 'pipe', center: [4.25, -1.5], radius: 0.25 }
    }
    const text = toDxf(entities())
    expect(text.endsWith('0\r\nEOF\r\n')).toBe(true)
    const lines = text.trimEnd().split('\r\n')
    expect(lines.length % 2).toBe(0)
    const codes = new Map<number, string[]>()
    for (let i = 0; i < lines.length; i += 2) {
      const code = Number(lines[i])
      expect(Number.isInteger(code)).toBe(true)
      codes.set(code, [...(codes.get(code) ?? []), lines[i + 1]])
    }
    const [seed, ...handles] = codes.get(5)!
    expect(new Set(handles).size).toBe(handles.length)
    expect(parseInt(seed, 16)).toBeGreaterThan(Math.max(...handles.map((h) => parseInt(h, 16))))
    for (const owner of codes.get(330)!) expect(owner === '0' || handles.includes(owner)).toBe(true)
    expect(text).toContain('$INSUNITS\r\n70\r\n6\r\n')
    expect(text).toContain('$EXTMIN\r\n10\r\n0\r\n20\r\n-1.75\r\n')
    expect(text).toContain('$EXTMAX\r\n10\r\n4.5\r\n20\r\n0\r\n')
    expect(text).toContain('AcDbCircle\r\n10\r\n4.25\r\n20\r\n-1.5\r\n30\r\n0\r\n40\r\n0.25\r\n')
  })

  it('draws lines in space as 3D polylines that own their vertices, with heights in the extents', () => {
    const text = toDxf([
      {
        layer: 'Sun',
        path: [
          [0, 0, 5],
          [0, 0, 5],
          [0, 0, 9],
          [3, 4, -2],
        ],
      },
      {
        layer: 'Roof',
        path: [
          [0, 0, 6],
          [2, 0, 6],
          [2, 3, 7],
          [0, 0, 6],
        ],
        closed: true,
      },
    ])
    const open =
      /POLYLINE\r\n5\r\n(\w+)\r\n330\r\n\w+\r\n100\r\nAcDbEntity\r\n8\r\nSUN\r\n100\r\nAcDb3dPolyline\r\n.*?70\r\n8\r\n/s.exec(
        text,
      )!
    const owned = `330\r\n${open[1]}\r\n100\r\nAcDbEntity\r\n8\r\nSUN\r\n`
    expect(text.split('VERTEX\r\n').filter((part) => part.includes(owned + '100\r\nAcDbVertex'))).toHaveLength(3)
    expect(text.match(/SEQEND/g)).toHaveLength(2)
    expect(text).toContain('10\r\n3\r\n20\r\n4\r\n30\r\n-2\r\n70\r\n32\r\n')
    expect(text).toContain('30\r\n0\r\n70\r\n9\r\n')
    expect(text.match(/AcDb3dPolylineVertex/g)).toHaveLength(6)
    expect(text).toContain('$EXTMIN\r\n10\r\n0\r\n20\r\n0\r\n30\r\n-2\r\n')
    expect(text).toContain('$EXTMAX\r\n10\r\n3\r\n20\r\n4\r\n30\r\n9\r\n')
    for (const path of [
      [[0, 0, 1]],
      [
        [0, 0, 1],
        [0, 0, NaN],
      ],
      [
        [0, 0],
        [1, 1],
      ],
    ])
      expect(() => toDxf([{ layer: 'x', path: path as never }])).toThrow(RangeError)
  })

  it('deduplicates repeated vertices and layer definitions while retaining open and closed geometry', () => {
    const points = [a, a, b, c, a]
    const text = toDxf([line, { layer: 'PATH', points, closed: true }])
    expect(text.match(/AcDbLayerTableRecord/g)).toHaveLength(2) // Default layer 0 and PATH
    expect(text.match(/\r\n8\r\nPATH\r\n/g)).toHaveLength(2)
    expect(text).toContain('AcDbPolyline\r\n90\r\n2\r\n70\r\n0\r\n')
    expect(text).toContain(
      'AcDbPolyline\r\n90\r\n3\r\n70\r\n1\r\n10\r\n0\r\n20\r\n0\r\n10\r\n2\r\n20\r\n0\r\n10\r\n2\r\n20\r\n3\r\n0\r\nENDSEC',
    )
    expect(points).toEqual([a, a, b, c, a])
  })

  it('keeps comments on one printable ASCII line and rejects unsafe layer names', () => {
    const text = toDxf([line], { comments: ['m²\r\n0\nEOF', 'x'.repeat(500)] })
    expect(text).toContain('999\r\nm   0 EOF\r\n999\r\n' + 'x'.repeat(255) + '\r\n')
    for (const layer of ['', 'x\n0\nEOF', 'a/b', 'x'.repeat(256)]) {
      expect(() => toDxf([{ ...line, layer }])).toThrow(/layer/)
    }
  })

  it('rejects empty or degenerate geometry and non-finite values', () => {
    expect(() => toDxf([])).toThrow(RangeError)
    const invalid: DxfEntity[] = [
      { ...line, points: [a, a] },
      { ...line, points: [a, [NaN, 0]] },
      { ...line, points: [a, b, a], closed: true },
      { ...line, points: [a, b, [3, 0]], closed: true },
      { layer: 'pipe', center: [Infinity, 0], radius: 1 },
      { layer: 'pipe', center: a, radius: 0 },
      { layer: 'pipe', center: a, radius: -1 },
      { layer: 'pipe', center: a, radius: NaN },
      { layer: 'pipe', center: [Number.MAX_VALUE, 0], radius: Number.MAX_VALUE },
    ]
    for (const item of invalid) expect(() => toDxf([item])).toThrow(RangeError)
  })
})
