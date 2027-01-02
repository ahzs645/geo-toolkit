import { describe, expect, it } from 'vitest'
import { classifyTerrainPosition, depressionStorage, terrainPositionIndex, type DrainageSurface } from './index.js'

function surface(dx = 1, dy = dx): DrainageSurface {
  return {
    width: 9,
    height: 9,
    origin: [17, 45],
    cellM: dx,
    cellHeightM: dy,
    values: Float64Array.from({ length: 81 }, (_, i) => 750 + (i % 9) * dx - Math.floor(i / 9) * dy),
  }
}

describe('Topographic position', () => {
  it('does not turn a sloping plane, its edges or partial neighbourhoods into ridges', () => {
    const grid = surface()
    const plane = terrainPositionIndex(grid, 2)
    expect(plane.filter(Number.isFinite)).toHaveLength(25)
    expect(plane.filter(Number.isFinite).every((x) => x === 0)).toBe(true)
    grid.values[40] = NaN
    const masked = terrainPositionIndex(grid, 2)
    expect(masked[40]).toBeNaN()
    expect(masked[42]).toBeNaN()
    expect(masked[60]).toBe(0) // Outside the disc, but inside its bounding box.
    expect(masked.filter(Number.isFinite)).toHaveLength(12)
  })

  it.each([
    [1, 2],
    [2, 1],
  ])('respects %d × %d m cells and excludes the centre from its mean', (dx, dy) => {
    const grid = surface(dx, dy)
    grid.values[40] += 6
    const index = terrainPositionIndex(grid, 2)
    expect(index[40]).toBe(6)
    expect(index[41]).toBe(-1)
    expect(index[49]).toBe(-1)
    expect(index[50]).toBe(0)
    expect(index[42]).toBe(dx === 1 ? -1 : 0)
    expect(index[58]).toBe(dy === 1 ? -1 : 0)
    expect(grid.values[40]).toBe(750 + 4 * dx - 4 * dy + 6)
  })

  it('includes the physical radius and rejects insufficient support or invalid requests', () => {
    const grid = surface(0.1)
    expect(terrainPositionIndex(grid, 0.3).filter(Number.isFinite)).toHaveLength(9)
    for (const radius of [0.05, 0.5, 1e20]) expect(terrainPositionIndex(grid, radius).every(Number.isNaN)).toBe(true)
    expect(terrainPositionIndex(surface(1, 2), 1).every(Number.isNaN)).toBe(true)
    expect(() => terrainPositionIndex({ ...grid, width: 10 }, 0.2)).toThrow(/grid/)
    for (const invalid of [NaN, 0, -1, Infinity]) {
      expect(() => terrainPositionIndex(grid, invalid)).toThrow(/radius/)
      expect(() => classifyTerrainPosition(2, invalid)).toThrow(/threshold/)
    }
  })

  it('bridges small enclosed gaps for the means without giving the gap a result or tilting a slope', () => {
    const grid = surface(2, 3)
    const whole = terrainPositionIndex(grid, 6)
    grid.values[40] = NaN
    grid.values[41] = NaN
    grid.values[50] = NaN
    const before = Float64Array.from(grid.values)
    // Three cells are 18 m² of a 113 m² circle.
    const bridged = terrainPositionIndex(grid, 6, { maxGapShare: 0.17 })
    expect(grid.values).toEqual(before)
    for (const [i, value] of bridged.entries()) {
      if ([40, 41, 50].includes(i) || Number.isNaN(whole[i])) expect(value).toBeNaN()
      else expect(value).toBeCloseTo(0, 5)
    }
    const strict = terrainPositionIndex(grid, 6)
    expect(terrainPositionIndex(grid, 6, { maxGapShare: 0.1 })).toEqual(strict)
    expect(strict.filter(Number.isFinite).length).toBeLessThan(bridged.filter(Number.isFinite).length)
  })

  it('never fills a gap at the edge, which has ground on one side only', () => {
    const grid = surface()
    grid.values[4] = NaN
    expect(terrainPositionIndex(grid, 2, { maxGapShare: 0.5 })).toEqual(terrainPositionIndex(grid, 2))
    for (const share of [-0.1, 1, NaN])
      expect(() => terrainPositionIndex(grid, 2, { maxGapShare: share })).toThrow(/gap share/)
  })

  it('applies a separate, inclusive relief threshold and retains missing cells', () => {
    expect([-0.6, -0.5, -0.4, 0, 0.4, 0.5, 0.6, NaN, Infinity].map((v) => classifyTerrainPosition(v, 0.5))).toEqual([
      'hollow',
      'hollow',
      'neutral',
      'neutral',
      'neutral',
      'ridge',
      'ridge',
      'no-data',
      'no-data',
    ])
  })
})

describe('Depression storage', () => {
  it('keeps interpolation roundoff on flat ground out of the footprint while retaining shallow depressions', () => {
    const grid = surface()
    grid.values.fill(200)
    grid.values[40] = 199.99999999999997
    grid.values[42] -= 1e-7
    const result = depressionStorage(grid)
    expect(result.areaM2).toBe(1)
    expect(result.depthM[40]).toBe(0)
    expect(result.depthM[42]).toBeCloseTo(1e-7, 12)
    expect(result.volumeM3).toBe(result.depthM[42])
  })

  it('uses the lowest spill and cell footprint without counting any routing gradient', () => {
    const grid = surface(2, 3)
    grid.values.fill(10)
    grid.values[40] = 7
    grid.values[41] = 5
    grid.values[42] = 9
    grid.values[43] = 8
    grid.values[44] = 8
    const result = depressionStorage(grid)
    expect(result).toMatchObject({ volumeM3: 36, areaM2: 12, maxDepthM: 4, coveredCells: 81 })
    expect(result.depthM[40]).toBe(2)
    expect(result.depthM[41]).toBe(4)
    expect(result.depthM[42]).toBe(0)
    expect(grid.values[40]).toBe(7)
  })

  it('treats edges and diagonal gaps as open and distinguishes missing storage from a true zero', () => {
    const grid = surface()
    grid.values.fill(10)
    expect(depressionStorage(grid).volumeM3).toBe(0)
    grid.values[0] = 5
    grid.values[40] = 5
    grid.values[50] = NaN
    const result = depressionStorage(grid)
    expect(result).toMatchObject({ volumeM3: 0, areaM2: 0, maxDepthM: 0, coveredCells: 80 })
    expect(result.depthM[50]).toBeNaN()
    grid.values.fill(NaN)
    expect(depressionStorage(grid)).toMatchObject({ volumeM3: NaN, areaM2: NaN, maxDepthM: NaN, coveredCells: 0 })
  })
})
