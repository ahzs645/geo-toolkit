import { describe, expect, it } from 'vitest'
import type { Position } from 'geojson'
import { FACE_STRIDE, metresPerUnit, pickSolid, PIECE_STRIDE, SolidsMesh, type MapSolid } from './solids-mesh.js'

const square = (west: number, south: number, side: number): Position[] => [
  [west, south],
  [west + side, south],
  [west + side, south + side],
  [west, south + side],
  [west, south],
]
const house: MapSolid = {
  id: 'house',
  geometry: { type: 'Polygon', coordinates: [square(-123, 49, 0.0001)] },
  extrude: 10,
  fill: '#ff0000',
  outline: '#000000',
}
const tops = (mesh: SolidsMesh) => [...mesh.heights].filter((_, i) => i % 2)
const feet = (mesh: SolidsMesh) => [...mesh.heights].filter((_, i) => !(i % 2))
/** What the roofs cover, in square metres. */
const roofArea = (mesh: SolidsMesh) => {
  const view = new DataView(mesh.faces)
  const unit = metresPerUnit(49)
  let area = 0
  for (let f = 0; f < mesh.faceCount; f += 3) {
    if (view.getInt8(f * FACE_STRIDE + 15)) continue
    const [a, b, c] = [0, 1, 2].map((i) => [0, 4].map((at) => view.getFloat32((f + i) * FACE_STRIDE + at, true) * unit))
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2
  }
  return area
}

describe('SolidsMesh', () => {
  it('puts tops where each type of extrusion has them on sloping ground', () => {
    // 100 m at the west side, 4 m more at the east side.
    const ground = (lng: number) => 100 + (lng + 123) * 40_000
    const raised = (extrusion: 'base' | 'min' | 'max' | 'absolute') => {
      const mesh = new SolidsMesh([house], { base: 'ground', extrusion }, 1000)
      expect(mesh.setGround(0, ground)).toBe(true)
      expect(mesh.setGround(0, ground)).toBe(false)
      return mesh
    }
    expect(feet(raised('base')).map(Math.round)).toEqual([100, 104, 104, 100, 100])
    expect(tops(raised('base')).map(Math.round)).toEqual([110, 114, 114, 110, 110])
    expect(tops(raised('min')).map(Math.round)).toEqual([110, 110, 110, 110, 110])
    expect(tops(raised('max')).map(Math.round)).toEqual([114, 114, 114, 114, 114])
    expect(tops(raised('absolute')).map(Math.round)).toEqual([10, 10, 10, 10, 10])
  })

  it('makes four walls, a roof without its hole and the edges', () => {
    const plain = new SolidsMesh([house], { base: 'sea', extrusion: 'base' })
    // Eight triangles of walls, two of the roof and two of the floor.
    expect(plain.faceCount).toBe(36)
    expect(plain.pieceCount).toBe(12)
    const court = [square(-123, 49, 0.0003), square(-122.9999, 49.0001, 0.0001).reverse()]
    const holed = { ...house, geometry: { type: 'Polygon' as const, coordinates: court } }
    const mesh = new SolidsMesh([holed], { base: 'ground', extrusion: 'base' }, 1000)
    const side = 0.0001 * (Math.PI / 180) * 6371008.8
    expect(roofArea(mesh) / (8 * side * side * Math.cos((49 * Math.PI) / 180))).toBeCloseTo(1, 2)
  })

  it('takes a height for each corner, and more corners where a line follows the ground', () => {
    const line = (coordinates: Position[], lift: number[]) => ({
      id: 'l',
      geometry: { type: 'LineString' as const, coordinates },
      lift,
      outline: '#0000ff',
      width: 3,
    })
    const path = [
      [-123, 49],
      [-123, 49.01],
    ]
    expect([...new SolidsMesh([line(path, [5, 25])], { base: 'sea' }).heights]).toEqual([5, 0, 25, 0])
    const long = new SolidsMesh([line(path, [5, 25])], { base: 'ground' }, 100)
    // 1112 m in pieces of at most 100 m.
    expect(long.pieceCount).toBe(12)
    long.setGround(0, () => 50)
    expect(feet(long)[6]).toBeCloseTo(65, 5)
    // Ground that is not there yet leaves what was.
    expect(long.setGround(0, () => null)).toBe(false)
  })

  it('draws an extruded point as an upright line', () => {
    const mesh = new SolidsMesh(
      [{ id: 'p', geometry: { type: 'Point', coordinates: [10, 50] }, extrude: 30, fill: '#00ff00', size: 8 }],
      { base: 'sea', extrusion: 'base' },
    )
    expect([mesh.faceCount, mesh.pieceCount, mesh.dotCount]).toEqual([0, 1, 0])
    const view = new DataView(mesh.pieces)
    expect([8, 20, PIECE_STRIDE - 4].map((at) => view.getFloat32(at, true))).toEqual([0, 30, 4])
  })

  it('finds the nearest feature at a place, and none beside them', () => {
    const far = {
      ...house,
      id: 'far',
      geometry: { type: 'Polygon' as const, coordinates: [square(-123, 49, 0.0001)] },
      extrude: 50,
    }
    const mesh = new SolidsMesh([house, far], { base: 'sea', extrusion: 'base' })
    // Seen from straight above, 1000 m up: the taller one is nearer.
    const unit = metresPerUnit(49)
    const above = (x: number, y: number, z: number, out: Float64Array) => {
      const w = 1000 - z
      out.set([x * unit, -y * unit, w - 1, w])
    }
    const place = (metres: number) => metres / 1000
    expect(pickSolid(mesh, above, place(3), place(5), [0.001, 0.001])).toBe(1)
    expect(pickSolid(mesh, above, place(60), place(5), [0.001, 0.001])).toBe(-1)
    expect(mesh.owner('face', 35)).toBe(0)
    expect(mesh.owner('face', 36)).toBe(1)
  })
})
