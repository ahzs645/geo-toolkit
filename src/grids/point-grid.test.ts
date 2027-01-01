import { describe, expect, it } from 'vitest'
import { aggregatePointGrid } from './point-grid.js'

const options = { origin: [10, 20, 5], size: 2, dimensions: 3 } as const
const xyz = (...vertices: [number, number, number][]) => new Float32Array(vertices.flat())

describe('aggregatePointGrid', () => {
  it('retains below-origin heights in 2D and uses the original Z values for cell statistics', () => {
    const positions = xyz([8, 20, 3], [10, 20, 6], [9.5, 21.75, 7], [12, 20, 4], [10, 22, 6], [12, 20, 5])
    const grid = aggregatePointGrid(positions, { ...options, dimensions: 2 })
    expect([...grid.centers]).toEqual([9, 21, 5, 11, 21, 5, 13, 21, 5, 11, 23, 5])
    expect([...grid.counts]).toEqual([2, 1, 2, 1])
    expect([...grid.minZ]).toEqual([3, 6, 4, 6])
    expect([...grid.maxZ]).toEqual([7, 6, 5, 6])
    expect([...grid.meanZ]).toEqual([5, 6, 4.5, 6])
    expect([...grid.firstIndices]).toEqual([0, 1, 3, 4])
    expect([...grid.assignments]).toEqual([0, 1, 0, 2, 3, 2])
    expect(grid.negative).toBe(2)
    expect(grid.excluded).toBe(0)
  })

  it('uses half-open voxels on all axes, including negative horizontal coordinates', () => {
    const positions = xyz(
      [10, 20, 4.75],
      [10, 20, 5],
      [11.75, 21.75, 6.75],
      [10, 20, 7],
      [9.75, 19.75, 7],
      [-2, -4, 7],
      [-2.25, -4, 7],
      [10, 20, 7.25],
    )
    const grid = aggregatePointGrid(positions, options)
    expect([...grid.centers]).toEqual([11, 21, 6, 11, 21, 8, 9, 19, 8, -1, -3, 8, -3, -3, 8])
    expect([...grid.counts]).toEqual([2, 2, 1, 1, 1])
    expect([...grid.minZ]).toEqual([5, 7, 7, 7, 7])
    expect([...grid.maxZ]).toEqual([6.75, 7.25, 7, 7, 7])
    expect([...grid.meanZ]).toEqual([5.875, 7.125, 7, 7, 7])
    expect([...grid.firstIndices]).toEqual([1, 3, 4, 5, 6])
    expect([...grid.assignments]).toEqual([-1, 0, 0, 1, 2, 3, 4, 1])
    expect(grid.negative).toBe(1)
    expect(grid.excluded).toBe(1)
  })

  it.each([2, 3] as const)('accounts for missing vertices exactly once in %iD', (dimensions) => {
    const positions = xyz([NaN, 0, -1], [0, Infinity, 5], [0, 0, -Infinity], [0, 0, 5], [0, 0, NaN])
    const grid = aggregatePointGrid(positions, { ...options, dimensions })
    expect([...grid.assignments]).toEqual([-1, -1, -1, 0, -1])
    expect([...grid.firstIndices]).toEqual([3])
    expect([...grid.counts]).toEqual([1])
    expect(grid.excluded).toBe(4)
    expect(grid.negative).toBe(0)
  })

  it('returns no invented cells for empty and entirely excluded inputs', () => {
    for (const positions of [new Float32Array(), new Float32Array([0, 0, -1])]) {
      const grid = aggregatePointGrid(positions, options)
      expect(grid.assignments.length).toBe(positions.length / 3)
      expect(grid.excluded).toBe(grid.assignments.length)
      expect(grid.centers).toHaveLength(0)
      expect(grid.counts).toHaveLength(0)
      expect(grid.meanZ).toHaveLength(0)
    }
  })

  it('resolves collisions between sparse, distant cells by full grid coordinates', () => {
    // Negating both odd horizontal indices produces the same XOR hash.
    const far = 2 ** 32
    const positions = xyz(
      [1, 1, 1],
      [-1, -1, 1],
      [far, 1, 1],
      [1, far, 1],
      [1, 1, far],
      [far, far, far],
      [far, 1, 1],
      [1, 1, 1],
      [-1, -1, 1],
      [-far, -far, 0],
    )
    const grid = aggregatePointGrid(positions, { origin: [0, 0, 0], size: 1, dimensions: 3 })
    expect([...grid.assignments]).toEqual([0, 1, 2, 3, 4, 5, 2, 0, 1, 6])
    expect([...grid.counts]).toEqual([2, 2, 2, 1, 1, 1, 1])
    expect(grid.centers).toHaveLength(21)
  })

  it('preserves every cell when 300,000 vertices occupy distinct half-metre voxels', () => {
    const count = 300_000
    const positions = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      positions[3 * i] = (i % 200) * 0.5
      positions[3 * i + 1] = (Math.floor(i / 200) % 100) * 0.5
      positions[3 * i + 2] = Math.floor(i / 20_000) * 0.5
    }
    const grid = aggregatePointGrid(positions, { origin: [0, 0, 0], size: 0.5, dimensions: 3 })
    expect(grid.counts).toHaveLength(count)
    expect(grid.counts.every((n) => n === 1)).toBe(true)
    expect(grid.assignments.every((cell, i) => cell === i)).toBe(true)
    expect(grid.excluded).toBe(0)
  })

  it('preserves input order and precision across repeated calls and nonzero array offsets', () => {
    const positions = new Float32Array([7, 0, 0, 2 ** 25, 0, 0, 1, 0, 0, -(2 ** 25), 8]).subarray(1, 10)
    const original = positions.slice()
    const config = { origin: [0, 0, 0], size: 0.5, dimensions: 2 } as const
    const grid = aggregatePointGrid(positions, config)
    expect(grid.meanZ[0]).toBe(Math.fround(1 / 3))
    expect([...grid.centers]).toEqual([0.25, 0.25, 0])
    expect(aggregatePointGrid(positions, config)).toEqual(grid)
    expect(positions).toEqual(original)
  })

  it('rejects incomplete triples, malformed options and unrepresentable grids', () => {
    const positions = new Float32Array([10, 20, 5])
    expect(() => aggregatePointGrid(positions.slice(1), options)).toThrow(/XYZ triples/)
    for (const size of [0, -1, NaN, Infinity]) {
      expect(() => aggregatePointGrid(positions, { ...options, size })).toThrow(/cell size/)
    }
    expect(() => aggregatePointGrid(positions, { ...options, dimensions: 1 as 3 })).toThrow(/dimensions/)
    expect(() => aggregatePointGrid(positions, { ...options, origin: [0, 0, Infinity] })).toThrow(/origin/)
    expect(() => aggregatePointGrid(positions, { ...options, origin: [0, 0, 0], size: 1e-26 })).toThrow(/precision/)
    expect(() => aggregatePointGrid(positions, { ...options, size: 1e70 })).toThrow(/Float32/)
  })
})
