import { openAsBlob } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { systemFromGeoKeys } from '../coordinate-systems.js'
import {
  cloudBox, filteredPoints, pickPoints, pointColumns, pointStatistics, presetFilters, readLasHeader, readPointCloud, systemFromWkt, writeLas,
  type LazPerf, type PointCloud,
} from './index.js' // prettier-ignore

const folder = fileURLToPath(new URL('./fixtures/', import.meta.url))
const module = createRequire(import.meta.url)('laz-perf').createLazPerf() as Promise<LazPerf>
const laz = () => module
const open = async (name: string) => ({ name, data: await openAsBlob(folder + name) })
// Written by laspy, with what laspy reads back from it.
const expected: Record<string, Record<string, number[]>> = JSON.parse(await readFile(folder + 'expected.json', 'utf8'))
const real = (cloud: PointCloud, axis: 0 | 1 | 2) =>
  Array.from([cloud.x, cloud.y, cloud.z][axis], (v) => Number((v * cloud.scale[axis] + cloud.offset[axis]).toFixed(2)))

describe('LAS and LAZ files', () => {
  it('reads each point format as laspy does', async () => {
    const names = (await readdir(folder)).filter((name) => /\.la[sz]$/.test(name))
    expect(names).toHaveLength(10)
    for (const name of names) {
      const cloud = await readPointCloud([await open(name)], { laz })
      const { x, y, z, rgb, ...rest } = expected[name]
      expect([real(cloud, 0), real(cloud, 1), real(cloud, 2)], name).toEqual([x, y, z])
      for (const [column, values] of Object.entries(rest))
        expect(Array.from(cloud[column as 'classes']), name + ' ' + column).toEqual(values)
      expect(cloud.rgb && Array.from(cloud.rgb), name).toEqual(rgb)
      expect(cloudBox(cloud).min[2]).toBeCloseTo(Math.min(...z), 2)
    }
  })
  it('puts files with another scale and offset on the first one’s', async () => {
    const one = await open('format6.laz')
    const cloud = await readPointCloud([one], { laz })
    const moved = { ...cloud, offset: [1200100, 500050, 10] as [number, number, number], scale: [0.001, 0.01, 0.01] as [number, number, number], x: cloud.x.map((v) => v * 10 - 100000), y: cloud.y.map((v) => v - 5000), z: cloud.z.map((v) => v - 1000) } // prettier-ignore
    const both = await readPointCloud([one, { name: 'moved.las', data: writeLas(moved) }], { laz })
    expect(both.count).toBe(24)
    for (const axis of [0, 1, 2] as const) expect(real(both, axis).slice(12)).toEqual(real(both, axis).slice(0, 12))
    expect(both.files.map((f) => f.count)).toEqual([12, 12])
  })
  it('does not take files of two coordinate systems as one', async () => {
    const one = await open('format6.laz')
    const cloud = await readPointCloud([one], { laz })
    const other = { name: 'other.las', data: writeLas({ ...cloud, system: { epsg: 26910 } }) }
    await expect(readPointCloud([one, other], { laz })).rejects.toThrow(
      'other.las is in another coordinate system or unit than format6.laz',
    )
  })
  it('writes what it reads', async () => {
    for (const name of ['format6.laz', 'format7.laz']) {
      const cloud = await readPointCloud([await open(name)], { laz })
      const again = await readPointCloud([{ name, data: writeLas(cloud, { software: 'Test' }) }])
      for (const column of ['x', 'y', 'z', 'classes', 'returns', 'flags', 'intensity', 'rgb'] as const) expect(again[column]).toEqual(cloud[column]) // prettier-ignore
      expect(again.system).toMatchObject({ epsg: 3005 })
      expect(again.files[0]).toMatchObject({ version: '1.4', software: 'Test' })
      expect(again.files[0].max[0]).toBeCloseTo(cloud.files[0].max[0], 6)
    }
  })
  it('says where a file is', async () => {
    const text = await readLasHeader((await open('format6.laz')).data, 'a')
    expect(text.system).toMatchObject({ epsg: 3005, vertical: 'CGVD28 height', zMetres: 0.3048 })
    expect(text.system.wkt).toMatch(/^PROJCS\["NAD83 \/ BC Albers".*"3005"\]\]$/)
    const keys = await readLasHeader((await open('format3.las')).data, 'b')
    expect(keys.system).toMatchObject({ epsg: 26910, zMetres: 0.3048 })
    expect(systemFromGeoKeys(keys.system.keys!)).toBeNull()
    // The number of a datum or unit is not the system's.
    expect(systemFromWkt('PROJCS["Own",GEOGCS["NAD83",AUTHORITY["EPSG","4269"]],UNIT["metre",1,AUTHORITY["EPSG","9001"]]]').epsg).toBeUndefined() // prettier-ignore
    expect(systemFromWkt('COMPOUNDCRS["a",PROJCRS["b [x",BASEGEOGCRS["c"],ID["EPSG",26910]],VERTCRS["NAVD88",LENGTHUNIT["US survey foot",0.304800609601219]]]')).toMatchObject({ epsg: 26910, zMetres: 0.304800609601219 }) // prettier-ignore
  })
  it('says why a file cannot be read', async () => {
    const { data } = await open('format6.laz')
    const read = (blob: Blob, options = {}) => readPointCloud([{ name: 'a.laz', data: blob }], { laz, ...options })
    await expect(read(new Blob(['hello']))).rejects.toThrow('a.laz is not a LAS or LAZ file.')
    await expect(read(data, { limit: 5 })).rejects.toThrow('a.laz has 12 points. At most 5')
    await expect(read(data.slice(0, 1300))).rejects.toThrow('a.laz cannot be unpacked')
    await expect(read((await open('format3.las')).data.slice(0, 500))).rejects.toThrow('a.laz is cut short')
  })
})

/** Points by class, return, returns of the pulse, height and flags. */
const made = (points: [code: number, nth: number, of: number, z: number, flags?: number][]): PointCloud => {
  const cloud = { ...pointColumns(points.length, false), count: points.length, scale: [1, 1, 0.5], offset: [0, 0, 100], system: {}, files: [{ name: 'a', version: '1.4', format: 6, count: points.length, min: [0, 0, 0], max: [4, 5, 0] }] } as PointCloud // prettier-ignore
  points.forEach(([code, nth, of, z, flags = 0], i) => {
    cloud.x[i] = i
    cloud.z[i] = z
    cloud.classes[i] = code
    cloud.returns[i] = nth | (of << 4)
    cloud.flags[i] = flags
    cloud.intensity[i] = i * 10
  })
  return cloud
}
describe('filters and statistics', () => {
  const cloud = made([[2, 1, 1, 0], [5, 1, 3, 40], [5, 2, 3, 20], [2, 3, 3, 2], [7, 1, 2, 900, 4], [1, 2, 2, 8, 9]]) // prettier-ignore
  const places = (filter: Parameters<typeof filteredPoints>[1]) => Array.from(filteredPoints(cloud, filter) ?? ['all'])
  it('lets points through by class, return and flag', () => {
    expect(places(undefined)).toEqual(['all'])
    expect(places(presetFilters.ground)).toEqual([0, 3])
    expect(places(presetFilters.nonground)).toEqual([1, 2, 4, 5])
    expect(places(presetFilters.first)).toEqual([0, 1, 4])
    expect(places({ returns: ['last'] })).toEqual([0, 3, 5])
    expect(places({ returns: ['single'] })).toEqual([0])
    expect(places({ returns: ['first-of-many', 'last-of-many'] })).toEqual([1, 3, 4, 5])
    expect(places({ without: ['withheld', 'overlap'] })).toEqual([0, 1, 2, 3])
    expect(places({ classes: [5], returns: [1], without: [] })).toEqual([1])
    expect(places({ classes: [] })).toEqual([])
  })
  it('keeps count of the files when points are picked', () => {
    const two = {
      ...cloud,
      files: [
        { ...cloud.files[0], count: 2 },
        { ...cloud.files[0], name: 'b', count: 4 },
      ],
    }
    const picked = pickPoints(two, Uint32Array.of(1, 2, 5))
    expect(Array.from(picked.x)).toEqual([1, 2, 5])
    expect(picked.files.map((f) => [f.name, f.count, f.min[0], f.max[0], f.max[2]])).toEqual([['a', 1, 1, 1, 120], ['b', 2, 2, 5, 110]]) // prettier-ignore
  })
  it('counts by class, return and flag', () => {
    const told = pointStatistics(cloud)
    expect(told.classes.map((c) => [c.code, c.points, c.zMin, c.zMax, c.withheld])).toEqual([[1, 1, 104, 104, 0], [2, 2, 100, 101, 0], [5, 2, 110, 120, 0], [7, 1, 550, 550, 1]]) // prettier-ignore
    expect(told.returns.map((r) => [r.name, r.points])).toEqual([['First', 3], ['Second', 2], ['Third', 1], ['Last', 3], ['Single', 1], ['First of Many', 2], ['Last of Many', 2]]) // prettier-ignore
    expect(told.flags).toEqual({ synthetic: 1, key: 0, withheld: 1, overlap: 1 })
    const heights = [100, 120, 110, 101, 550, 104]
    const mean = heights.reduce((a, b) => a + b) / 6
    expect(told.mean).toBeCloseTo(mean, 9)
    expect(told.deviation).toBeCloseTo(Math.sqrt(heights.reduce((so, h) => so + (h - mean) ** 2, 0) / 6), 9)
    expect(told.intensity).toEqual({ min: 0, max: 50 })
    expect(told.spacing).toBeCloseTo(Math.sqrt(20 / 6), 9)
  })
})
