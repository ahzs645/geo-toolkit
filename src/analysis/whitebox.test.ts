import { describe, it, expect } from 'vitest'
import {
  drainageBasin,
  drainageNetwork,
  terrainDerivatives,
  whiteboxDirections,
  streamThresholdCounts,
  type WhiteboxCommand,
} from './whitebox.js'
import { MISSING, OUTLET } from './flow.js'

describe('Whitebox terrain and drainage', () => {
  it('runs each tool after its inputs are available and keeps the original terrain', async () => {
    const files = new Set(['dem.tif', 'pour.tif'])
    const calls: Parameters<WhiteboxCommand>[] = []
    const run: WhiteboxCommand = async (...args) => {
      const [id, inputs] = args
      for (const input of Object.values(inputs)) expect(files.has(input)).toBe(true)
      await Promise.resolve()
      files.add(id + '.tif')
      calls.push(args)
    }
    await expect(drainageNetwork(run, 0.5)).rejects.toThrow(/threshold/)
    expect(calls).toHaveLength(0)
    await terrainDerivatives(run)
    expect(calls).toHaveLength(5)
    expect(calls.every(([, input]) => input.input === 'dem.tif')).toBe(true)
    await drainageNetwork(run, 2500)
    await drainageBasin(run)
    expect(calls).toHaveLength(11)
    expect(calls[6][1]).toEqual({ raster: 'fill_depressions.tif' })
    expect(calls[8][2]).toEqual(['--threshold=2500'])
    expect(calls[10][1]).toEqual({ input: 'd8_pointer.tif', pour_pts: 'pour.tif' })
  })
  it('converts every compass point, an outlet and a gap', () => {
    expect([...whiteboxDirections([1, 2, 4, 8, 16, 32, 64, 128, 0, -9999], [0, 0, 0, 0, 0, 0, 0, 0, 0, NaN])]).toEqual([
      7,
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      OUTLET,
      MISSING,
    ])
    expect(() => whiteboxDirections([1], [])).toThrow(/length/)
    for (const code of [3, 256, NaN, -1]) expect(() => whiteboxDirections([code], [0])).toThrow(/direction/)
  })
  it('converts hectares using the source cell area and checks coverage and threshold equality', () => {
    const grid = { values: [100, 100, 100, NaN], cellM: 3 }
    const cells = [1, 1111, 1112, NaN]
    expect(streamThresholdCounts(grid, cells, [0, 0, 1, 0], 1112, [0.5, 1])).toEqual([
      { ha: 0.5, minimumCells: 556, cells: 2 },
      { ha: 1, minimumCells: 1112, cells: 1 },
    ])
    expect(() => streamThresholdCounts(grid, cells, [0, 0, 0, 0], 1112, [1])).toThrow(/disagree/)
    expect(() => streamThresholdCounts(grid, [1, 1111, 1112, 0], [0, 0, 1, 0], 1112, [1])).toThrow(/coverage/)
    expect(() => streamThresholdCounts(grid, cells, [], 1112, [1])).toThrow(/length/)
  })
})
