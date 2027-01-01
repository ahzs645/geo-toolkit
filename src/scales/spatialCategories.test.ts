import { describe, expect, it } from 'vitest'
import { spatialCategorySlots } from './spatialCategories.js'

describe('spatialCategorySlots', () => {
  it('separates neighbouring means even when numeric labels alias, keeping zero and ignoring missing groups', () => {
    const xyz = new Float32Array([0, -1, 20, 3, 0, 5, 0, 1, 1, 1, 2, 5, NaN, 2, 8, 0, 4, 4, 0, 5, 5])
    const before = xyz.slice()
    const ids = new Int32Array([0, 20, 0, 40, 60, -1, -1])
    const assigned = spatialCategorySlots(xyz, ids, 3)
    expect([...assigned.keys()].sort((a, b) => a - b)).toEqual([0, 20, 40])
    expect([...assigned.values()].sort()).toEqual([0, 1, 2])
    expect(xyz).toEqual(before)
    expect(ids[0]).toBe(0)
  })
  it('covers an empty sample, a single group, coincident centroids and a one-colour display', () => {
    expect(spatialCategorySlots([], [], 2).size).toBe(0)
    expect(spatialCategorySlots([0, 0], [5], 3, 2).get(5)).toBe(0)
    const xy = [3, 2, 3, 2, 3, 2, 3, 2, 3, 2]
    const slots = spatialCategorySlots(xy, [9, 2, 8, 3, 4], 4, 2)
    expect(slots.size).toBe(5)
    expect(new Set(slots.values()).size).toBe(4)
    expect([...spatialCategorySlots(xy, [9, 2, 8, 3, 4], 1, 2).values()]).toEqual([0, 0, 0, 0, 0])
    expect(slots).toEqual(spatialCategorySlots(xy, [4, 2, 8, 9, 3], 4, 2))
  })
  it('handles sparse collinear labels and multiple groups at one site', () => {
    const ids = [500000, 0, 2300000, 98, 7, 8]
    const xy = [0, 0, 1, 1, 2, 2, 3, 3, 3, 3, 4, 4]
    const map = spatialCategorySlots(xy, ids, 4, 2)
    for (let i = 1; i < ids.length; i++) expect(map.get(ids[i])).not.toBe(map.get(ids[i - 1]))
    expect(map.get(7)).not.toBe(map.get(2300000))
    expect(map.get(98)).not.toBe(map.get(8))
  })
  it('validates layouts and avoids arbitrary allocation by IDs or palette length', () => {
    expect(() => spatialCategorySlots([2], [1], 2)).toThrow()
    expect(() => spatialCategorySlots([], [], 0)).toThrow()
    expect(() => spatialCategorySlots([], [], 257)).toThrow()
    expect(() => spatialCategorySlots([], [], 1.5)).toThrow()
    expect(spatialCategorySlots([0, 0, 1, 1, 2, 2], [NaN, 1.5, Number.MAX_SAFE_INTEGER], 2, 2).size).toBe(1)
  })
})
