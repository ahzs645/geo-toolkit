import { describe, expect, it } from 'vitest'
import { solarDay, solarPosition } from './index.js'

const observer = { lat: 53.9, lng: -122.8 }

describe('civil day sun path', () => {
  it('tracks a local day and preserves the split between day and night across UTC midnight', () => {
    const local = solarDay('2026-06-21', 'America/Vancouver', observer)!
    expect(local.samples).toHaveLength(288)
    expect(local.daylightMinutes).toBeGreaterThan(980)
    expect(local.daylightMinutes).toBeLessThan(1040)
    expect(local.peak.altitude).toBeCloseTo(59.54, 1)
    expect(local.rise!.utcMs).toBeLessThan(local.peak.utcMs)
    expect(local.set!.utcMs).toBeGreaterThan(local.peak.utcMs)
    expect(local.set!.wallMinutes - local.rise!.wallMinutes).toEqual(local.daylightMinutes)
    expect(local.peak).toMatchObject(solarPosition(new Date(local.peak.utcMs), observer))
    const utc = solarDay('2026-06-21', 'UTC', observer)!
    expect(utc.set!.utcMs).toBeLessThan(utc.rise!.utcMs)
    expect(Math.abs(utc.daylightMinutes - local.daylightMinutes)).toBeLessThan(2)
  })

  it('accounts for missing or repeated hours and skipped dates', () => {
    const spring = solarDay('2025-03-09', 'America/New_York', observer)!
    expect(spring.samples).toHaveLength(23 * 12)
    expect(spring.samples.some((p) => p.wallMinutes === 120)).toBe(false)
    const autumn = solarDay('2025-11-02', 'America/New_York', observer)!
    expect(autumn.samples).toHaveLength(25 * 12)
    const repeated = autumn.samples.filter((p) => p.wallMinutes === 90)
    expect(repeated[1].utcMs - repeated[0].utcMs).toBe(3600000)
    expect(solarDay('2011-12-30', 'Pacific/Apia', observer)).toBeNull()
  })

  it('reports midnight sun, polar night and rejects invalid inputs', () => {
    const arctic = { lat: 80, lng: 5 }
    expect(solarDay('2026-06-21', 'UTC', arctic)).toMatchObject({ daylightMinutes: 1440, rise: null, set: null })
    expect(solarDay('2026-12-21', 'UTC', arctic)).toMatchObject({ daylightMinutes: 0, rise: null, set: null })
    expect(solarDay('2026-02-29', 'UTC', observer)).toBeNull()
    expect(solarDay('2026-01-01', 'Unknown/Zone', observer)).toBeNull()
    expect(solarDay('2026-01-01', 'UTC', { lat: NaN, lng: 0 })).toBeNull()
  })
})
