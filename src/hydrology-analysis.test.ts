import { describe, expect, it } from 'vitest'
import {
  annualPeakFrequency,
  extractDrainage,
  drainageLines,
  delineateWatershed,
  steadyInundation,
  screenInfrastructure,
  type HydroGrid,
} from './hydrology-analysis.js'

function surface(fn: (x: number, y: number) => number, width = 9, height = 10, cellM = 1): HydroGrid {
  return {
    width,
    height,
    cellM,
    elevationM: Array.from({ length: width * height }, (_, i) => fn(i % width, Math.floor(i / width))),
  }
}
const valley = surface((x, y) => Math.abs(x - 4) + (9 - y) * 0.001)
const reach = {
  grid: valley,
  channel: 4,
  roughness: 0.04,
  tailwaterM: 2,
  dischargeM3s: (4 * (4 / (4 * Math.SQRT2)) ** (2 / 3) * Math.sqrt(0.001)) / 0.04,
}

describe('Priority-Flood and D8', () => {
  it('fills pits to spill level, routes a flat without mutating the original and conserves area', () => {
    const grid = surface((x, y) => (x === 2 && y === 2 ? 0 : 5), 5, 5, 2)
    const f = extractDrainage(grid, 4)
    expect(f.filledM[12]).toBe(5)
    expect(grid.elevationM[12]).toBe(0)
    expect(f.maxFillM).toBe(5)
    expect(f.fillVolumeM3).toBe(20)
    expect(f.sequence).toHaveLength(25)
    expect(f.next[12]).toBeGreaterThanOrEqual(0)
    expect(f.areaM2.reduce((a, v, i) => a + (f.next[i] === -1 ? v : 0), 0)).toBe(100)
  })
  it('uses distance on diagonal drops and includes the outlet', () => {
    const f = extractDrainage(
      surface((x, y) => (x === 2 && y === 1 ? 1 : x === 2 && y === 2 ? 0 : 4), 3, 3, 5),
      25,
    )
    expect(f.next[4]).toBe(5)
    const basin = delineateWatershed(f, 8)
    expect(basin.areaM2).toBe(basin.mask.reduce((a, b) => a + b, 0) * 25)
    expect(basin.mask[8]).toBe(1)
    expect(basin.edgeAffected).toBe(true)
  })
  it('splits reaches at the join of two equal orders and honors the threshold', () => {
    const grid = surface((x, y) => (y === 0 ? (x % 2 ? 4 : 9) : y === 1 ? (x === 2 ? 3 : 9) : x === 2 ? 2 : 9), 5, 3)
    const f = extractDrainage(grid, 2)
    expect(f.order[7]).toBe(2)
    expect(drainageLines(f).map((l) => l.cells)).toContainEqual([7, 12])
    expect(drainageLines(extractDrainage(grid, 100))).toEqual([])
  })
  it('does not route across missing cells or wrap at row ends', () => {
    const f = extractDrainage(
      surface((x, y) => (x === 2 ? NaN : 4 - y), 5, 5),
      1,
    )
    expect(f.sequence).toHaveLength(20)
    expect(f.next[2]).toBe(-2)
    expect(f.next[4]).toBe(9)
    expect(() => delineateWatershed(f, 2)).toThrow()
    expect(() => extractDrainage(valley, 0)).toThrow()
  })
})

describe('annual instantaneous maxima', () => {
  const series = Array.from({ length: 10 }, (_, i) => ({ year: 1990 + i, dischargeM3s: i + 1 }))
  it('uses sample standard deviation, Weibull positions, explicit gaps and reproducible intervals', () => {
    const peaks = series.map((p, i) => (i === 9 ? { ...p, year: 2000 } : p))
    const f = annualPeakFrequency(peaks, [2, 100])
    expect(f.fit.scale).toBeCloseTo(Math.sqrt(55) / Math.PI, 10)
    expect(f.estimates[0].dischargeM3s).toBeCloseTo(
      5.5 - ((0.577215665 + Math.log(Math.log(2))) * Math.sqrt(55)) / Math.PI,
      8,
    )
    expect(f.estimates[1]).toMatchObject({ extrapolated: true, aep: 0.01 })
    expect(f.empirical[0].years).toBe(11)
    expect(f.missingYears).toEqual([1999])
    expect(f.shortRecord).toBe(true)
    expect(annualPeakFrequency(peaks.reverse(), [2, 100])).toEqual(f)
  })
  it('rejects short, duplicated, constant and invalid series', () => {
    expect(() => annualPeakFrequency(series.slice(1))).toThrow()
    expect(() => annualPeakFrequency([...series, series[0]])).toThrow()
    expect(() => annualPeakFrequency(series.map((p) => ({ ...p, dischargeM3s: 1 })))).toThrow()
    expect(() => annualPeakFrequency([...series, { year: 2003, dischargeM3s: -1 }])).toThrow()
    expect(() => annualPeakFrequency(series, [1])).toThrow()
  })
})

describe('steady hydraulics and infrastructure', () => {
  it('recovers the analytical uniform-flow triangular channel at every section', () => {
    const { profile, depthM, maxResidualM, wetAreaM2 } = steadyInundation(reach)
    expect(maxResidualM).toBeLessThan(1e-8)
    for (const [i, s] of profile.entries()) {
      expect(s.stageM).toBeCloseTo(2 + (9 - i) * 0.001, 8)
      expect(s.topWidthM).toBeCloseTo(4, 8)
      expect(s.areaM2).toBeCloseTo(4, 8)
      expect(s.froude).toBeLessThan(1)
      expect(depthM[i * 9 + 4]).toBeCloseTo(2, 8)
    }
    expect(wetAreaM2).toBe(30)
  })
  it('responds to tailwater and excludes isolated hollows', () => {
    const grid = surface((x, y) => (x === 0 ? 0 : Math.abs(x - 4) + (9 - y) * 0.001))
    const flood = steadyInundation({ ...reach, grid, tailwaterM: 2.3 })
    expect(flood.depthM[0]).toBe(0)
    expect(flood.depthM[4]).toBeGreaterThan(2)
  })
  it('refuses overtopped transects, gaps, supercritical flow and a misplaced channel', () => {
    for (const input of [
      { tailwaterM: 9 },
      { tailwaterM: 0.05 },
      { channel: 2 },
      { grid: surface((x) => (x ? x : NaN)) },
      { roughness: 0 },
      { dischargeM3s: NaN },
    ]) {
      expect(() => steadyInundation({ ...reach, ...input })).toThrow()
    }
  })
  it('deduplicates a crossing at a shared vertex, clips lengths and distinguishes unassessed from dry', () => {
    const f = extractDrainage(valley, 12)
    const [road, point, outside] = screenInfrastructure(
      f,
      [
        {
          id: 'road',
          path: [
            [-2, 6.5],
            [4.5, 6.5],
            [9, 6.5],
          ],
        },
        { id: 'point', path: [[0, 1]] },
        { id: 'outside', path: [[-3, 1]] },
      ],
      steadyInundation(reach).depthM,
    )
    expect(road.crossings).toEqual([[4.5, 6.5]])
    expect(road.wetLengthM).toBeCloseTo(3)
    expect(road.assessedM).toBeCloseTo(9)
    expect(road.coverage).toBe('partial')
    expect(point.maxDepthM).toBe(0)
    expect(outside.maxDepthM).toBeNull()
    const [line] = screenInfrastructure(f, [
      {
        id: 'along',
        path: [
          [4.5, 5],
          [4.5, 7],
        ],
      },
    ])
    expect(line.followsStream).toBe(true)
    expect(line.maxDepthM).toBeNull()
  })
})
