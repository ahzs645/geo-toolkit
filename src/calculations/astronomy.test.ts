import { describe, expect, it } from 'vitest'
import {
  moonPhase,
  moonPosition,
  moonTimes,
  skyLightAt,
  solarEvents,
  sunPosition,
  timeZoneOffsetMs,
  zonedClock,
  zonedTime,
} from './astronomy.js'

const minutes = (a: Date | null, b: string) => Math.abs((a?.getTime() ?? NaN) - Date.parse(b)) / 60_000

describe('sun', () => {
  it('finds London midsummer sunrise, sunset and noon within a few minutes', () => {
    const events = solarEvents(new Date('2026-06-21T12:00:00Z'), 51.5074, -0.1278)
    expect(minutes(events.sunrise, '2026-06-21T03:43:00Z')).toBeLessThan(3)
    expect(minutes(events.sunset, '2026-06-21T20:21:00Z')).toBeLessThan(3)
    expect(minutes(events.solarNoon, '2026-06-21T12:02:00Z')).toBeLessThan(3)
    expect(events.daylightMs / 3_600_000).toBeCloseTo(16.6, 0)
    expect(events.polar).toBeNull()
    // Golden hour sits inside daylight, blue hour inside civil twilight.
    expect(events.goldenHourEveningStart!.getTime()).toBeLessThan(events.sunset!.getTime())
    expect(events.blueHourEveningStart!.getTime()).toBeGreaterThan(events.sunset!.getTime())
    expect(events.blueHourEveningStart!.getTime()).toBeLessThan(events.civilDusk!.getTime())
  })
  it('matches published positions to a fiftieth of a degree', () => {
    // NREL's SPA report, table A5.1 (Golden, Colorado, 2003-10-17 12:30:30 -7): topocentric azimuth 194.340°,
    // zenith 50.088° before refraction.
    const golden = sunPosition(new Date('2003-10-17T19:30:30Z'), 39.742476, -105.1786)
    expect(Math.abs(golden.azimuth - 194.34)).toBeLessThan(0.02)
    expect(Math.abs(90 - golden.altitude - 50.088)).toBeLessThan(0.05)
  })
  it('puts the sun on each event’s altitude at the time it gives', () => {
    for (const [lat, lng] of [
      [53.9, -122.8],
      [-33.9, 151.2],
      [1.3, 103.8],
    ])
      for (const day of ['2026-01-05', '2026-03-20', '2026-06-21', '2026-11-03']) {
        const events = solarEvents(new Date(day + 'T12:00:00Z'), lat, lng)
        expect(sunPosition(events.sunrise!, lat, lng).altitude).toBeCloseTo(-0.833, 2)
        expect(sunPosition(events.sunset!, lat, lng).altitude).toBeCloseTo(-0.833, 2)
        expect(sunPosition(events.civilDusk!, lat, lng).altitude).toBeCloseTo(-6, 2)
        expect(sunPosition(events.solarNoon, lat, lng).altitude).toBeCloseTo(events.noonAltitude, 3)
      }
  })
  it('reports polar night and polar day', () => {
    const winter = solarEvents(new Date('2026-12-21T12:00:00Z'), 69.65, 18.96)
    expect(winter.polar).toBe('night')
    expect(winter.sunrise).toBeNull()
    expect(winter.daylightMs).toBe(0)
    const summer = solarEvents(new Date('2026-06-21T12:00:00Z'), 69.65, 18.96)
    expect(summer.polar).toBe('day')
    expect(summer.daylightMs).toBe(86_400_000)
  })
  it('places the sun high in the south at a northern noon', () => {
    const noon = solarEvents(new Date('2026-06-21T12:00:00Z'), 51.5074, -0.1278).solarNoon
    const position = sunPosition(noon, 51.5074, -0.1278)
    expect(position.altitude).toBeCloseTo(90 - 51.5074 + 23.44, 0)
    expect(position.azimuth).toBeCloseTo(180, 0)
    expect(skyLightAt(position.altitude)).toBe('day')
    expect(skyLightAt(2)).toBe('golden-hour')
    expect(skyLightAt(-5)).toBe('blue-hour')
    expect(skyLightAt(-30)).toBe('night')
  })
})

describe('moon', () => {
  it('names the phase at a known new and full moon', () => {
    const newMoon = moonPhase(new Date('2026-02-17T12:01:00Z'))
    expect(newMoon.illumination).toBeLessThan(0.02)
    expect(newMoon.name).toBe('New moon')
    const full = moonPhase(new Date('2026-03-03T11:38:00Z'))
    expect(full.illumination).toBeGreaterThan(0.98)
    expect(full.name).toBe('Full moon')
    const later = moonPhase(new Date('2026-03-08T00:00:00Z'))
    expect(later.waxing).toBe(false)
    expect(later.name).toBe('Waning gibbous')
    expect(() => moonPhase(new Date(NaN))).toThrow(RangeError)
  })
  it('rises and sets about once a day', () => {
    const times = moonTimes(new Date('2026-03-03T00:00:00Z'), 51.5, 0)
    expect(times.rise).not.toBeNull()
    expect(times.set).not.toBeNull()
    expect(moonPosition(new Date('2026-03-03T00:00:00Z'), 51.5, 0).distanceKm).toBeGreaterThan(356_000)
  })
})

describe('time zones', () => {
  it('turns wall-clock time into an instant and back', () => {
    const paris = zonedTime('2026-12-25', '18:30', 'Europe/Paris')
    expect(paris.toISOString()).toBe('2026-12-25T17:30:00.000Z')
    expect(zonedClock(paris, 'Asia/Tokyo')).toEqual({ day: '2026-12-26', time: '02:30' })
    expect(timeZoneOffsetMs(paris, 'America/Los_Angeles')).toBe(-8 * 3_600_000)
  })
  it('refuses skipped times and impossible dates', () => {
    expect(() => zonedTime('2026-03-08', '02:30', 'America/New_York')).toThrow(/skipped/)
    expect(() => zonedTime('2026-02-30', '12:00', 'UTC')).toThrow(/does not exist/)
    expect(() => zonedTime('2026-02-03', '12:00', 'Not/AZone')).toThrow(RangeError)
    // Clocks going back: the first of the two 01:30s.
    expect(zonedTime('2026-11-01', '01:30', 'America/New_York').toISOString()).toBe('2026-11-01T05:30:00.000Z')
  })
})
