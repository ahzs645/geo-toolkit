import { describe, expect, it } from 'vitest'
import {
  displayScale,
  droneSolid,
  excavatorSolid,
  metresPerPixel,
  pickupSolid,
  solidModel,
  stackSolid,
  towerSolid,
  tubePieces,
  tubeSolid,
  type SolidMesh,
} from './solid-models.js'

/** Volume by the divergence theorem: positive only when every face looks outwards. */
function volume({ attributes: { positions } }: SolidMesh) {
  const p = positions.value
  let sum = 0
  for (let i = 0; i < p.length; i += 9)
    sum +=
      p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) -
      p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) +
      p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6])
  return sum / 6
}
function extent({ attributes: { positions } }: SolidMesh, axis: number) {
  const values = positions.value.filter((_, i) => i % 3 === axis)
  return [Math.min(...values), Math.max(...values)]
}
const support = {
  design: 'delta' as const,
  height: 40,
  attachments: [
    [-12, 34],
    [0, 34],
    [12, 34],
  ] as [number, number][],
}

describe('solid models', () => {
  it('closes boxes and tubes with their faces outwards', () => {
    const box = solidModel()
    box.box([3, 4, 5], [2, 3, 4], [1, 1, 1], 0)
    expect(volume(box.mesh())).toBeCloseTo(24, 4)
    for (const [a, b] of [
      [
        [0, 0, 0],
        [0, 0, 6],
      ],
      [
        [1, 2, 3],
        [5, -1, 4],
      ],
    ] as [[number, number, number], [number, number, number]][]) {
      const tube = solidModel()
      tube.tube(a, b, 1, 1, [1, 1, 1], 48)
      expect(volume(tube.mesh())).toBeCloseTo(Math.PI * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), 0)
    }
    const cone = solidModel()
    cone.tube([0, 0, 0], [0, 0, 3], 1, 0, [1, 1, 1], 48)
    expect(volume(cone.mesh())).toBeCloseTo(Math.PI, 1)
  })

  it('gives every vertex a unit normal and a colour', () => {
    for (const mesh of [
      towerSolid(support),
      tubeSolid(),
      stackSolid(),
      droneSolid(),
      pickupSolid(),
      excavatorSolid(),
    ]) {
      const { positions, normals, colors } = mesh.attributes
      expect(normals.value.length).toBe(positions.value.length)
      expect(colors.value.length).toBe(positions.value.length)
      expect(positions.value.every(Number.isFinite)).toBe(true)
      for (let i = 0; i < normals.value.length; i += 3)
        expect(Math.hypot(...normals.value.slice(i, i + 3))).toBeCloseTo(1, 4)
      expect(volume(mesh)).toBeGreaterThan(0)
    }
  })

  it('stands a tower on the ground with its arms along x', () => {
    const mesh = towerSolid(support, { thickness: 0.3 })
    expect(extent(mesh, 2)[0]).toBeCloseTo(0, 0)
    expect(extent(mesh, 2)[1]).toBeCloseTo(40, 0)
    expect(extent(mesh, 0)[1]).toBeCloseTo(12, 0)
    expect(extent(mesh, 1)[1]).toBeLessThan(3)
    const plain = towerSolid(support, { detailed: false, thickness: 1.5 })
    expect(plain.attributes.positions.value.length).toBeLessThan(mesh.attributes.positions.value.length / 4)
  })

  it('draws small things larger from far away and never smaller than life', () => {
    expect(metresPerPixel(0, 0)).toBeCloseTo(78271.5, 0)
    expect(displayScale(40, 30, 50, 12)).toBeCloseTo((30 * metresPerPixel(50, 12)) / 40)
    expect(displayScale(40, 30, 50, 18)).toBe(1)
    expect(displayScale(40, 30, 50, 8, 9)).toBe(9)
  })

  it('lays a tube over the ground and leaves gaps where the ground is not known', () => {
    const line: [number, number][] = [
      [-120, 50],
      [-120, 50.01],
    ]
    const flat = tubePieces(line, () => 700, { step: 200, lift: 4 })
    expect(flat.reduce((sum, piece) => sum + piece.length, 0)).toBeCloseTo(1112, 0)
    expect(flat[0].position[2]).toBe(704)
    expect(flat[0].orientation[1]).toBeCloseTo(90)
    expect(flat[0].orientation[0]).toBeCloseTo(0)
    // Uphill going north, the far end is higher: a negative pitch in deck.gl.
    const uphill = tubePieces(line, ([, lat]) => (lat - 50) * 111_195, { step: 200 })
    expect(uphill[2].orientation[0]).toBeCloseTo(-45, 1)
    expect(uphill[2].along).toBeCloseTo(463, 0)
    expect(tubePieces(line, ([, lat]) => (lat < 50.004 ? null : 0), { step: 200 }).length).toBeLessThan(flat.length)
    expect(() => tubePieces(line, () => 0, { step: 0 })).toThrow(RangeError)
  })
})
