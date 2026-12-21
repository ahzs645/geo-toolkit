import { describe, expect, it } from 'vitest'
import { canopySamples, coniferMesh } from './canopy'

describe('canopy samples', () => {
  it('requires supported foliage and ignores unsupported cells, missing ground and high outliers', () => {
    const p = { x: 1, y: -1, z: 112, ground: 100, vegetation: true }
    const points = [
      p,
      { ...p, z: 118 },
      { ...p, z: 192 },
      { ...p, vegetation: false },
      { ...p, ground: NaN },
      { ...p, y: 1 },
      { ...p, z: 101 },
    ]
    const options = { cell: 5, minHeight: 3, minReturns: 3 }
    expect(canopySamples(points, options)).toEqual([{ x: 1, y: -1, height: 18, count: 3 }])
    expect(canopySamples(points.reverse(), options)).toEqual([{ x: 1, y: -1, height: 18, count: 3 }])
    expect(() => canopySamples([], { ...options, cell: 0 })).toThrow()
  })
  it('creates finite unit height triangles with normalized normals for instancing', () => {
    for (const mesh of [coniferMesh(), coniferMesh(5, 1), coniferMesh(7, 16)]) {
      const { positions, normals, colors } = mesh.attributes
      expect(positions.value.length % 9).toBe(0)
      expect(colors.value.length).toBe(positions.value.length)
      const z = positions.value.filter((_, i) => i % 3 === 2)
      expect(Math.max(...z)).toBe(1)
      expect(Math.min(...z)).toBe(0)
      for (let i = 0; i < normals.value.length; i += 3)
        expect(Math.hypot(...normals.value.slice(i, i + 3))).toBeCloseTo(1)
    }
    expect(() => coniferMesh(1)).toThrow()
  })
})
