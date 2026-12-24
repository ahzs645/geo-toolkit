import { describe, expect, it } from 'vitest'
import GeoJSONReader from 'jsts/org/locationtech/jts/io/GeoJSONReader.js'
import IsValidOp from 'jsts/org/locationtech/jts/operation/valid/IsValidOp.js'
import { contourLines, contourPolygons, gridContours, MAX_SHEET_CONTOUR_SEGMENTS } from './contours.js'

const ramp = (width: number, height: number, step: number) => ({
  width,
  height,
  values: Float64Array.from({ length: width * height }, (_, i) => (i % width) * step),
})

describe('fixed-interval contours', () => {
  it('draws every level at the interval and flags every second one as index', () => {
    const result = gridContours(ramp(10, 5, 5), 10)
    expect(result.interval).toBe(10)
    expect(result.levels.map((level) => level.level)).toEqual([10, 20, 30, 40])
    expect(result.levels.map((level) => level.index)).toEqual([false, true, false, true])
    // One joined line per level, top to bottom.
    for (const level of result.levels) {
      expect(level.lines).toHaveLength(1)
      expect(level.lines[0]).toHaveLength(5)
    }
  })

  it('draws nothing across missing cells', () => {
    const grid = ramp(11, 5, 5)
    for (let row = 0; row < 5; row++) grid.values[row * 11 + 4] = Number.NaN
    const level20 = gridContours(grid, 10).levels.find((level) => level.level === 20)
    expect(level20).toBeUndefined()
  })

  it('widens the interval and says so when the lines exceed the budget', () => {
    const size = 600
    const result = gridContours(ramp(size, size, 10), 1)
    expect(result.widened).toBe(true)
    expect(result.interval).toBeGreaterThan(1)
    const segments = result.levels.reduce(
      (sum, level) => sum + level.lines.reduce((n, line) => n + line.length - 1, 0),
      0,
    )
    expect(segments).toBeLessThanOrEqual(MAX_SHEET_CONTOUR_SEGMENTS)
  })
})

describe('contour lines as features', () => {
  const grid = (rows: number[][]) => ({
    width: rows[0].length,
    height: rows.length,
    values: Float64Array.from(rows.flat()),
  })
  const length = (line: [number, number][]) =>
    line.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - line[i][0], y - line[i][1]), 0)
  const cone = (size: number, top: number) => ({
    width: size,
    height: size,
    values: Float64Array.from(
      { length: size * size },
      (_, i) => top - Math.hypot((i % size) - (size - 1) / 2, Math.floor(i / size) - (size - 1) / 2),
    ),
  })

  it('draws one closed circle a level on a cone, as long as geometry says', () => {
    const lines = contourLines(cone(101, 50.5), { interval: 10 })
    expect(lines.map((l) => l.level)).toEqual(expect.arrayContaining([10, 20, 30, 40, 50]))
    for (const { level, line } of lines.filter((l) => l.level >= 10 && l.level < 50)) {
      expect(line[0]).toEqual(line[line.length - 1])
      expect(length(line) / (2 * Math.PI * (50.5 - level))).toBeCloseTo(1, 2)
    }
  })
  it('counts from the base contour, applies the z factor first and never widens the interval', () => {
    const levels = (options: Parameters<typeof contourLines>[1]) =>
      contourLines(ramp(10, 5, 5), options).map((l) => l.level)
    expect(levels({ interval: 10 })).toEqual([10, 20, 30, 40])
    expect(levels({ interval: 10, base: 3 })).toEqual([3, 13, 23, 33, 43])
    expect(levels({ interval: 10, zFactor: 0.5 })).toEqual([10, 20])
    expect(levels({ interval: 0.5 })).toHaveLength(90)
  })
  it('puts a middle value in every four samples, so saddles join one way only', () => {
    const lines = contourLines(grid([[10, 0], [0, 10]]), { interval: 5 }) // prettier-ignore
    expect(lines).toHaveLength(2)
    expect(lines.every(({ line }) => line.length === 3)).toBe(true)
    // The mean, 5, counts as above the level: the high corners are joined, and each line rounds a low one.
    const corner = ({ line }: { line: [number, number][] }) =>
      line.every(([x, y]) => x >= y) ? 'top right' : 'bottom left'
    expect(lines.map(corner).sort()).toEqual(['bottom left', 'top right'])
  })
  it('makes no lines of no length where a level equals a sample', () => {
    expect(contourLines(grid([[0, 0, 0], [0, 10, 0], [0, 0, 0]]), { interval: 10 }).filter((l) => l.level === 10)).toEqual([]) // prettier-ignore
    const block = contourLines(grid([[9, 9, 9, 9], [9, 10, 10, 9], [9, 10, 10, 9], [9, 9, 9, 9]]), { interval: 10 }) // prettier-ignore
    expect(block).toHaveLength(1)
    expect(length(block[0].line)).toBeCloseTo(4)
  })
  it('keeps higher ground on the right and stops at missing values and edges', () => {
    const [open] = contourLines(ramp(4, 6, 1), { interval: 1.5 })
    expect(open.line[0][1]).toBe(5)
    expect(open.line[open.line.length - 1][1]).toBe(0)
    const holed = ramp(4, 6, 1)
    holed.values[2 * 4 + 1] = NaN
    expect(contourLines(holed, { interval: 1.5 }).filter((l) => l.level === 1.5)).toHaveLength(2)
  })
  it('splits long lines and refuses settings it cannot use', () => {
    const whole = contourLines(cone(41, 20.5), { interval: 10 })
    const parts = contourLines(cone(41, 20.5), { interval: 10, maxVertices: 12 })
    expect(parts.every((l) => l.line.length <= 12)).toBe(true)
    const total = (lines: typeof whole) => lines.reduce((sum, l) => sum + length(l.line), 0)
    expect(total(parts)).toBeCloseTo(total(whole), 8)
    expect(() => contourLines(ramp(3, 3, 1), { interval: 0 })).toThrow('positive')
    expect(() => contourLines(ramp(3, 3, 1), { interval: 1, zFactor: 0 })).toThrow('z factor')
  })
})

describe('areas between contours', () => {
  type Rings = [number, number][][][]
  const signed = (ring: [number, number][]) =>
    ring.slice(1).reduce((sum, [x, y], i) => sum + (ring[i]![1] * x - ring[i]![0] * y) / 2, 0)
  // Outlines count, holes come off: their rings run the other way.
  const areaOf = (polygons: Rings) => polygons.flat().reduce((sum, ring) => sum + signed(ring), 0)
  const ramp = (width: number, height: number, step: number) => ({
    width,
    height,
    values: Float64Array.from({ length: width * height }, (_, i) => (i % width) * step),
  })
  const bounds = (areas: { min: number; max: number }[]) => areas.map((a) => [a.min, a.max])
  const isValid = (polygons: Rings) =>
    IsValidOp.isValid(new GeoJSONReader().read({ type: 'MultiPolygon', coordinates: polygons }))

  it('bounds each type as in the example Esri gives: values from 0 to 575 at 250', () => {
    const surface = ramp(24, 5, 25)
    const bands = contourPolygons(surface, { interval: 250 })
    expect(bounds(bands)).toEqual([[0, 250], [250, 500], [500, 575]]) // prettier-ignore
    expect(bounds(contourPolygons(surface, { interval: 250, type: 'shell' }))).toEqual([[0, 250], [0, 500], [0, 575]]) // prettier-ignore
    expect(bounds(contourPolygons(surface, { interval: 250, type: 'shell-up' }))).toEqual([[0, 575], [250, 575], [500, 575]]) // prettier-ignore
    // To the grid's edge, half a sample past the outermost ones.
    expect(bands.map((b) => areaOf(b.polygons))).toEqual([10.5 * 5, 10 * 5, 3.5 * 5].map((n) => expect.closeTo(n, 9)))
    expect(bounds(contourPolygons(surface, { interval: 250, base: 100 }))).toEqual([[0, 100], [100, 350], [350, 575]]) // prettier-ignore
  })
  it('closes the area below a highest value that is itself a contour', () => {
    expect(bounds(contourPolygons(ramp(21, 3, 25), { interval: 250 }))).toEqual([[0, 250], [250, 500]]) // prettier-ignore
    expect(bounds(contourPolygons(ramp(4, 4, 0), { interval: 10 }))).toEqual([[0, 0]])
  })
  it('puts a hole in the ground round a hill', () => {
    const values = Float64Array.from(
      { length: 21 * 21 },
      (_, i) => 9.7 - Math.hypot((i % 21) - 10, Math.floor(i / 21) - 10),
    )
    const areas = contourPolygons({ width: 21, height: 21, values }, { interval: 5 })
    const [, below, top] = areas
    expect([top!.min, top!.polygons.length, top!.polygons[0]!.length]).toEqual([5, 1, 1])
    expect(below!.polygons[0]).toHaveLength(2)
    expect(areaOf(top!.polygons)).toBeGreaterThan(Math.PI * 4.7 ** 2 * 0.97)
    expect(areaOf(top!.polygons)).toBeLessThan(Math.PI * 4.7 ** 2)
  })
  it('covers everything once, with valid polygons, on rough ground with flats and missing values', () => {
    let seed = 7
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    for (let round = 0; round < 60; round++) {
      const width = 2 + Math.floor(random() * 9),
        height = 2 + Math.floor(random() * 9)
      // Whole numbers, so that many samples are exactly at a contour.
      const values = Float64Array.from({ length: width * height }, () =>
        round % 2 && random() < 0.15 ? NaN : Math.floor(random() * 7),
      )
      const surface = { width, height, values }
      const at = (x: number, y: number) => values[Math.min(Math.max(y, 0), height - 1) * width + Math.min(Math.max(x, 0), width - 1)]! // prettier-ignore
      let covered = 0
      for (let y = -1; y < height; y++)
        for (let x = -1; x < width; x++)
          if ([at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)].every(Number.isFinite))
            covered += (x < 0 || x === width - 1 ? 0.5 : 1) * (y < 0 || y === height - 1 ? 0.5 : 1)
      const make = (type: 'band' | 'shell' | 'shell-up') => contourPolygons(surface, { interval: 2, base: 1, type })
      const bands = make('band'),
        shells = make('shell'),
        up = make('shell-up')
      const sum = (areas: typeof bands) => areas.reduce((total, a) => total + areaOf(a.polygons), 0)
      expect(sum(bands), `round ${round}`).toBeCloseTo(covered, 8)
      for (const each of [...bands, ...shells, ...up])
        expect(isValid(each.polygons), `round ${round}: ${each.min}-${each.max}`).toBe(true)
      for (const shell of shells)
        expect(areaOf(shell.polygons)).toBeCloseTo(sum(bands.filter((b) => b.max <= shell.max)), 8)
      for (const shell of up)
        expect(areaOf(shell.polygons)).toBeCloseTo(sum(bands.filter((b) => b.min >= shell.min)), 8)
    }
  })
})
