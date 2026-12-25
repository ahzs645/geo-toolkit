import { describe, expect, it } from 'vitest'
import { coordinateSystem } from '../coordinate-systems'
import { matchTables, transferFields, validateJoin } from './attribute-join'
import { statisticOf, summaryStatistics } from './table-statistics'
import { pointsFromTable } from './xy-points'

describe('joins by a field', () => {
  const parcels = { field: 'zone', rows: [{ zone: 'A' }, { zone: 'b' }, { zone: null }, { zone: 'C' }, { zone: 'A' }] }
  const zones = {
    field: 'code',
    rows: [
      { code: 'A', name: 'first' },
      { code: 'A', name: 'second' },
      { code: 'B', name: 'other' },
      { code: null, name: 'none' },
    ],
  }
  it('takes the first match, whatever the capitals', () => {
    const { records, matched, oneToMany } = matchTables(parcels, zones)
    expect(records.map((r) => r.join)).toEqual([0, 2, null, null, 0])
    expect([matched, oneToMany]).toEqual([3, true])
  })
  it('gives a record for each match one to many, with the same capitals only', () => {
    const { records, matched } = matchTables(parcels, zones, { many: true, keepAll: false })
    expect(records).toEqual([0, 0, 4, 4].map((input, i) => ({ input, join: i % 2 })))
    expect(matched).toBe(2)
  })
  it('compares numbers by value and never with text', () => {
    const numbers = { field: 'n', rows: [{ n: 7 }, { n: '7' }] }
    expect(matchTables(numbers, { field: 'm', rows: [{ m: 7.0 }] }).records.map((r) => r.join)).toEqual([0, null])
  })
  it('transfers fields under free names', () => {
    const { names, rows, matched } = transferFields(parcels, zones, ['code', 'name'], ['zone', 'NAME'])
    expect(names).toEqual({ code: 'code', name: 'name_1' })
    expect(rows.map((r) => r.name_1)).toEqual(['first', null, null, null, 'first'])
    expect(matched).toBe(2)
  })
  it('reports what a join would do', () => {
    const { messages, matched, records } = validateJoin(
      { ...parcels, name: 'Parcels', objectIds: true },
      { ...zones, name: 'zones.csv', objectIds: false },
    )
    const text = messages.map((m) => m.text)
    expect(text).toContain('A one - to - one join has matched 3 records.')
    expect(text.at(-1)).toBe('The input table has 5 and the join table has 4 records.')
    expect([matched, records]).toEqual([3, 3])
    const many = validateJoin({ ...parcels, name: 'Parcels', objectIds: true }, { ...zones, name: 'Zones', objectIds: true }) // prettier-ignore
    expect(many.messages.map((m) => m.text)).toContain('A one - to - many join has matched 4 records.')
  })
})

describe('summary statistics', () => {
  const rows = [
    { owner: 'b', ha: 4, kind: 'x' },
    { owner: 'a', ha: 1, kind: 'y' },
    { owner: 'b', ha: null, kind: 'y' },
    { owner: 'b', ha: 6, kind: 'y' },
  ]
  it('has a row for each case value, nulls left out of the sums', () => {
    expect(summaryStatistics(rows, { cases: ['owner'], fields: [{ field: 'ha', statistic: 'MEAN' }] })).toEqual({
      names: ['owner', 'FREQUENCY', 'MEAN_ha'],
      rows: [
        { owner: 'a', FREQUENCY: 1, MEAN_ha: 1 },
        { owner: 'b', FREQUENCY: 3, MEAN_ha: 5 },
      ],
    })
  })
  it('covers the whole table without a case field', () => {
    expect(summaryStatistics(rows, { fields: [{ field: 'ha', statistic: 'SUM' }] }).rows).toEqual([{ FREQUENCY: 4, SUM_ha: 11 }]) // prettier-ignore
  })
  it('works out each statistic', () => {
    const values = [2, 4, 4, 4, 5, 5, 7, 9, null]
    const all = (['MIN', 'MAX', 'RANGE', 'COUNT', 'MEDIAN', 'MODE', 'UNIQUE', 'FIRST', 'LAST'] as const).map((s) => statisticOf(values, s)) // prettier-ignore
    expect(all).toEqual([2, 9, 7, 8, 4.5, 4, 5, 2, 9])
    expect(statisticOf(values, 'VARIANCE')).toBeCloseTo(32 / 7, 12)
    expect(statisticOf(values, 'STD')).toBeCloseTo(Math.sqrt(32 / 7), 12)
    expect(statisticOf(['b', 'a', 'b', 'a'], 'MODE')).toBe('a')
    expect(statisticOf(['b', null, 'a'], 'CONCATENATE', ', ')).toBe('b, a')
    expect(statisticOf([null], 'SUM')).toBeNull()
  })
})

describe('points from a table', () => {
  const rows = [
    { name: 'a', x: 174, y: -39, z: 800 },
    { name: 'b', x: null, y: -39, z: 1 },
    { name: 'c', x: 500, y: 0, z: 1 },
    { name: 'd', x: 0, y: 0, z: null },
  ]
  it('keeps every row but those off the globe', () => {
    const { features, empty, outside } = pointsFromTable(rows, { x: 'x', y: 'y', z: 'z', system: coordinateSystem(4326)! }) // prettier-ignore
    expect(features.map((f) => f.geometry?.coordinates ?? null)).toEqual([[174, -39, 800], null, [0, 0]])
    expect([empty, outside]).toEqual([[2], [3]])
    expect(features[0]).toMatchObject({ id: 1, properties: rows[0] })
  })
  it('turns other systems into longitude and latitude', () => {
    const { features } = pointsFromTable([{ e: 1_000_000, n: 0 }], { x: 'e', y: 'n', system: coordinateSystem(3005)! })
    expect(features[0].geometry!.coordinates.map((v) => +v.toFixed(6))).toEqual([-126, 45])
  })
})
