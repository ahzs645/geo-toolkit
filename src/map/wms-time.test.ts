import { describe, expect, it } from 'vitest'
import { durationMs, expandTimeDimension, MAX_TIMES, parseTimeDimension, timeAtOrBefore } from './wms-time.js'

// Trimmed from MSC GeoMet's answer of 14 December 2026.
const CAPABILITIES = `<Layer queryable="1"><Name>RADAR_1KM_RRAI</Name><Title>Radar precipitation rate for rain [mm/h]</Title>
<Dimension name="time" units="ISO8601" default="2026-12-14T18:00:00Z" nearestValue="0">2026-12-14T17:30:00Z/2026-12-14T18:00:00Z/PT6M</Dimension>
<Style><Name>Radar-Rain_14colors</Name></Style></Layer>
<Layer><Name>NO_TIME</Name></Layer>`

describe('time dimensions', () => {
  it('reads durations of days, hours, minutes and seconds', () => {
    expect(durationMs('PT6M')).toBe(360_000)
    expect(durationMs('P1DT1H')).toBe(90_000_000)
    expect(durationMs('PT')).toBeNull()
    expect(durationMs('P1Y')).toBeNull()
  })

  it('expands ranges and lists, sorted and without repeats', () => {
    expect(expandTimeDimension('2026-12-14T17:48:00Z/2026-12-14T18:00:00Z/PT6M,2026-12-14T17:00:00Z')).toEqual([
      '2026-12-14T17:00:00Z',
      '2026-12-14T17:48:00Z',
      '2026-12-14T17:54:00Z',
      '2026-12-14T18:00:00Z',
    ])
  })

  it('cuts a long range to its latest times, on the step', () => {
    const times = expandTimeDimension('2026-12-01T00:00:00Z/2026-12-14T17:40:00Z/PT10M')
    expect(times).toHaveLength(MAX_TIMES)
    expect(times.at(-1)).toBe('2026-12-14T17:40:00Z')
    expect(times.every((time) => time.endsWith('0:00Z'))).toBe(true)
  })

  it('reads one layer’s dimension and default from a capabilities document', () => {
    const dimension = parseTimeDimension(CAPABILITIES, 'RADAR_1KM_RRAI')
    expect(dimension?.times).toHaveLength(6)
    expect(dimension?.latest).toBe('2026-12-14T18:00:00Z')
    expect(parseTimeDimension(CAPABILITIES, 'NO_TIME')).toBeNull()
    expect(parseTimeDimension(CAPABILITIES, 'MISSING')).toBeNull()
  })

  it('keeps seconds where a server lists them (NOAA’s per-site radars)', () => {
    expect(expandTimeDimension('2026-12-14T16:46:43.000Z,2026-12-14T16:50:39.000Z')).toEqual([
      '2026-12-14T16:46:43Z',
      '2026-12-14T16:50:39Z',
    ])
  })

  it('asks a slower layer for its own latest time at or before the shown one', () => {
    const lightning = ['2026-12-14T17:30:00Z', '2026-12-14T17:40:00Z', '2026-12-14T17:50:00Z']
    expect(timeAtOrBefore(lightning, '2026-12-14T17:48:00Z')).toBe('2026-12-14T17:40:00Z')
    expect(timeAtOrBefore(lightning, '2026-12-14T17:00:00Z')).toBe('2026-12-14T17:30:00Z')
    expect(timeAtOrBefore([], '2026-12-14T17:00:00Z')).toBeNull()
  })
})
