import { describe, expect, it } from 'vitest'
import { groundCoverage, groundCoverageFromGrids, surveyClasses, surveyPlan } from './survey.js'
import { checkCopcBlock, matchCopcFiles, parseCopcIndex, copcBlockPath } from './copc-index.js'

describe('ground coverage', () => {
  it('separates direct evidence, interpolation and missing terrain inside one footprint', () => {
    expect(groundCoverageFromGrids([0, 3, 40, 0, NaN, -1], [0, 8, NaN, -9, 1, 2])).toEqual({
      footprint: 4,
      measured: { cells: 2, percent: 50 },
      interpolated: { cells: 1, percent: 25 },
      missing: { cells: 1, percent: 25 },
    })
    expect(groundCoverageFromGrids([0, NaN], [NaN, 19])?.missing).toEqual({ cells: 1, percent: 100 })
    expect(groundCoverageFromGrids([NaN], [1])).toBeNull()
    expect(() => groundCoverageFromGrids([], [4])).toThrow(/sizes/)
  })
  it('does not infer counts from a rounded percentage', () => {
    const c = groundCoverage({ measured: 1446262, interpolated: 833618, supportedPercent: 99.757 })!
    expect(c.missing.cells).toBeNull()
    expect(c.measured.percent).toBeCloseTo(63.28)
    expect(c.interpolated.percent).toBeCloseTo(36.48)
    expect(c.missing.percent).toBeCloseTo(0.243)
    expect(groundCoverage({ measured: 2, interpolated: 2, footprint: 3 })).toBeNull()
    expect(groundCoverage({ measured: -1, interpolated: 2, footprint: 3 })).toBeNull()
    expect(groundCoverage({ measured: 0, interpolated: 0, supportedPercent: 50 })).toBeNull()
  })
})
describe('survey guidance', () => {
  it('distinguishes incomplete class evidence from no class 2, 6 or vegetation returns', () => {
    for (const bad of [{ 1: 1.2 }, { 0: -1 }, { 256: 2 }, { 2: NaN }, { 1: 1 }, { '06': 2 }, {}])
      expect(surveyClasses(bad, 2)).toBeUndefined()
    const raw = { format: 'las' as const, points: 2 }
    const header = surveyPlan({ ...raw, classes: { 2: 1 } }, 'buildings')
    expect(header.checks.join(' ')).toMatch(/histogram/)
    expect(header.checks.join(' ')).not.toMatch(/No building|No class 2/)
    const withClasses = { ...raw, classes: { 1: 2 } }
    expect(surveyPlan(withClasses, 'buildings').checks.join(' ')).toMatch(/No class 2.*No building/)
    expect(surveyPlan(withClasses, 'canopy').checks.join(' ')).toMatch(/No vegetation/)
    expect(surveyPlan({ ...raw, classes: { 2: 1, 6: 1 } }, 'buildings').checks.join(' ')).not.toMatch(
      /No building|No class 2/,
    )
  })
  it('gives distinct checks for a surface, a point file and an existing hierarchy', () => {
    const coverage = groundCoverage({ measured: 1, interpolated: 1, footprint: 3 })!
    expect(surveyPlan({ format: 'laz', coverage }, 'terrain').checks.join(' ')).toMatch(/Mask cells.*interpolated/)
    expect(surveyPlan({ format: 'laz' }, 'streaming').steps.join(' ')).toMatch(/original row/)
    expect(surveyPlan({ format: 'copc-index' }, 'streaming').steps.join(' ')).toMatch(/COPC block/)
    expect(surveyPlan({ format: 'ept' }, 'streaming').steps.join(' ')).toMatch(/EPT hierarchy/)
  })
})

const first = {
  schema_version: 1,
  source_sha256: 'a'.repeat(64),
  source_points: 5,
  points: 2,
  sha256: 'c'.repeat(64),
  file: 'west.copc.laz',
  bytes: 1000,
  identity: ['source_sha256', 'original_row'],
  row_base: 0,
  crs: 'projected',
  selection_xy: [0, 0, 500, 500],
  minimum: [0, 1, -1],
  maximum: [499.999, 10, 15],
}
const second = {
  ...first,
  points: 3,
  file: 'east.copc.laz',
  selection_xy: [500, 0, 1000, 500],
  minimum: [500, 5, 0],
  maximum: [990, 20, 110],
  writer: 'rust',
  classification_counts: { 1: 1, 2: 2 },
  horizontal_epsg: 3157,
  vertical_epsg: 6647,
}
const sheet = {
  schema_version: 1,
  source_sha256: first.source_sha256,
  points: 5,
  block_size: 500,
  files: [first, second],
}
describe('COPC block manifests', () => {
  it('accepts original PDAL records as well as labelled records, keeping a missing subset explicit', () => {
    const index = parseCopcIndex(sheet)
    expect(index).toMatchObject({ points: 5, sources: 1, blockSize: 500, bytes: 2000 })
    expect(index.files[0].classes).toBeUndefined()
    expect(index.files[1]).toMatchObject({ writer: 'rust', classes: { 1: 1, 2: 2 } })
    const subset = new Map([[first.file, { size: 1000 }]])
    expect(matchCopcFiles(index, subset)).toEqual(subset)
    expect(() => matchCopcFiles(index, new Map())).toThrow(/matching/)
    expect(() => matchCopcFiles(index, new Map([[first.file, { size: 1 }]]))).toThrow(/Size/)
  })
  it('keeps a regional directory structure and distinct sources on the same cell', () => {
    const files = ['a', 'b'].flatMap((path) =>
      sheet.files.map((f) => ({ ...f, file: path + '/' + f.file, source_sha256: path.repeat(64) })),
    )
    expect(parseCopcIndex({ schema_version: 1, block_size: 500, files })).toMatchObject({ sources: 2, points: 10 })
  })
  it('rejects path escapes and inconsistent provenance before a file can be opened', () => {
    for (const file of [
      '../x.copc.laz',
      './x.copc.laz',
      '/x.copc.laz',
      'a//x.copc.laz',
      'a\\x.copc.laz',
      'http://test/x.copc.laz',
      '%2e%2E/x.copc.laz',
      'a?x.copc.laz',
      'a#x.copc.laz',
      'x.laz',
      'a/../x.copc.laz',
      '\nx.copc.laz',
    ])
      expect(copcBlockPath(file), file).toBe(false)
    for (const wrong of [
      { sha256: 'a' },
      { row_base: 1 },
      { source_points: 4 },
      { minimum: [-1, 1, 2] },
      { maximum: [500, 2, 3] },
      { selection_xy: [1, 0, 501, 500] },
      { file: second.file },
      { identity: ['source_sha256', 'order'] },
      { classification_counts: { 1: 3 } },
      { crs: 'other' },
      { points: 3 },
      { bytes: 0 },
    ])
      expect(() => parseCopcIndex({ ...sheet, files: [{ ...first, ...wrong }, second] })).toThrow()
    expect(() => parseCopcIndex({ ...sheet, files: [first] })).toThrow()
    expect(() => parseCopcIndex({ ...sheet, files: [first, { ...first, file: 'other.copc.laz' }] })).toThrow(/Repeated/)
  })
  it('checks only the evidence the header can provide', () => {
    const block = parseCopcIndex(sheet).files[1]
    const header = {
      copc: true,
      points: 3,
      bytes: 1000,
      epsg: 3157,
      verticalEpsg: 6647,
      min: second.minimum,
      max: second.maximum,
    }
    expect(() => checkCopcBlock(block, header)).not.toThrow()
    for (const change of [
      { copc: false },
      { points: 5 },
      { bytes: 999 },
      { epsg: 4326 },
      { verticalEpsg: null },
      { min: [500, 5, 2] },
      { max: [NaN, 2, 3] },
    ])
      expect(() => checkCopcBlock(block, { ...header, ...change })).toThrow(/header/)
  })
})
