import { describe, expect, it } from 'vitest'
import {
  astronomicalYear,
  bodyPath,
  bodyPlace,
  bodyTrack,
  brightLimbAngle,
  calendarDate,
  calendarDateLabel,
  daysInYear,
  declinationPath,
  deltaTSeconds,
  DISC_LIMBS,
  julianDay,
  julianDayFromMs,
  julianDayOf,
  lunarPhase,
  lunarStandstill,
  obliquity,
  riseSetAgainst,
  seasons,
  skyDate,
  starPlacer,
  yearArcs,
  yearLabel,
} from './ancient-sky'
import { moonPhase, moonPosition, solarEvents, sunPosition } from './astronomy'
import { brightStar, brightStars } from './bright-stars'

const STONEHENGE = { latitude: 51.1789, longitude: -1.8262 }
const PRINCE_GEORGE = { latitude: 53.92, longitude: -122.75 }
const day = (year: number, month: number, date: number, hour = 0, minute = 0) =>
  julianDayOf({ calendar: 'gregorian', year, month, day: date, minutesUt: hour * 60 + minute })
const turn = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180)
/** A sky place given in uniform time, as JPL's tables are, asked for at the matching Universal Time. */
const fromUniformTime = (jd: number) => jd - deltaTSeconds(2000 + (jd - 2451545) / 365.2425) / 86400

describe('dates', () => {
  it('gives the Julian days Meeus lists, in both calendars', () => {
    expect(julianDayOf({ calendar: 'gregorian', year: 2000, month: 1, day: 1, minutesUt: 720 })).toBe(2451545)
    expect(julianDayOf({ calendar: 'gregorian', year: 1600, month: 12, day: 31, minutesUt: 0 })).toBe(2305812.5)
    expect(julianDayOf({ calendar: 'julian', year: 837, month: 4, day: 10, minutesUt: 432 })).toBeCloseTo(2026871.8, 6)
    expect(julianDayOf({ calendar: 'julian', year: -1000, month: 7, day: 12, minutesUt: 720 })).toBe(1356001)
    expect(julianDayOf({ calendar: 'julian', year: -4712, month: 1, day: 1, minutesUt: 720 })).toBe(0)
    // The reform: Thursday 4 October 1582 was followed by Friday 15 October.
    expect(julianDayOf({ calendar: 'julian', year: 1582, month: 10, day: 5, minutesUt: 0 })).toBe(day(1582, 10, 15))
  })

  it('reads every day back in the calendar it names', () => {
    for (let jd = 77800.5; jd < 2462000; jd += 1234.25)
      for (const calendar of ['gregorian', 'julian'] as const) {
        const date = calendarDate(jd, calendar)
        expect(date.calendar).toBe(calendar)
        expect(julianDayOf(date)).toBeCloseTo(jd, 6)
        expect(julianDay(skyDate(jd))).toBeCloseTo(jd, 6)
      }
    expect(daysInYear(0)).toBe(366)
    expect(daysInYear(-100)).toBe(365)
    expect(daysInYear(-100, 'julian')).toBe(366)
  })

  it('agrees with JavaScript dates and writes years as people do', () => {
    expect(julianDayFromMs(Date.UTC(2026, 5, 21, 6))).toBe(day(2026, 6, 21, 6))
    expect([yearLabel(-2499), yearLabel(0), yearLabel(43), yearLabel(2026)]).toEqual([
      '2500 BC',
      '1 BC',
      'AD 43',
      '2026',
    ])
    expect(astronomicalYear(2500, 'BC')).toBe(-2499)
    expect(calendarDateLabel(calendarDate(day(-2499, 6, 21), 'julian'))).toBe('11 Jul 2500 BC')
  })
})

describe('obliquity', () => {
  it('follows Laskar: 23.44° now, 23.97-23.98° in 2500 BC', () => {
    expect(obliquity(2451545)).toBeCloseTo(23.4393, 4)
    expect(obliquity(day(-2499, 7, 1))).toBeCloseTo(23.974, 3)
  })

  it('is the Sun’s furthest declination in any year', () => {
    for (const year of [2026, -2499, -4499]) {
      const { juneSolstice, decemberSolstice } = seasons(year)
      expect(bodyPlace('sun', juneSolstice, STONEHENGE).declination).toBeCloseTo(obliquity(juneSolstice), 4)
      expect(bodyPlace('sun', decemberSolstice, STONEHENGE).declination).toBeCloseTo(-obliquity(decemberSolstice), 4)
    }
  })
})

describe('places against JPL Horizons (DE441, apparent, equator of date)', () => {
  // Julian day (Terrestrial Time), right ascension, declination.
  const SUN = [
    [77820.5, 268.345988, -24.124734],
    [90000.1, 27.629139, 11.737761],
    [808055.2, 18.303345, 7.950942],
    [808137.7, 99.791576, 23.665515],
    [1172000.25, 179.545204, 0.201376],
    [1900000.5, 250.440011, -22.405671],
    [2461212.875, 90.024794, 23.437931],
  ]
  const MOON = [
    [77820.5, 235.126294, -16.495925],
    [90000.1, 161.125882, 2.855456],
    [807954.5, 134.114742, 22.985301],
    [808055.2, 21.278018, 7.739367],
    [1172000.25, 304.673722, -14.697621],
    [1900000.5, 165.729413, 5.426398],
    [2461212.875, 173.366201, 0.817598],
  ]
  const gap = (body: 'sun' | 'moon', [jd, ra, dec]: number[]) => {
    const place = bodyPlace(body, fromUniformTime(jd), STONEHENGE)
    return Math.hypot(turn(place.rightAscension, ra) * Math.cos((dec * Math.PI) / 180), place.declination - dec)
  }

  it('puts the Sun within 0.025° from 4500 BC to today', () => {
    for (const row of SUN) expect(gap('sun', row)).toBeLessThan(0.025)
  })

  it('puts the Moon within 0.006° today, 0.12° in 2500 BC and 0.23° in 4500 BC', () => {
    for (const row of MOON) expect(gap('moon', row)).toBeLessThan(row[0] > 1.8e6 ? 0.012 : row[0] > 8e5 ? 0.12 : 0.23)
    expect(gap('moon', MOON[6])).toBeLessThan(0.006)
  })

  it('gives the bearing and airless altitude seen from Stonehenge in 2026', () => {
    const sun = [
      [2461041.5, 354.823638, -61.764236],
      [2461072.87, 130.449168, 8.071132],
      [2461166.98, 166.318364, 54.821312],
      [2461229.72, 65.307776, 9.127488],
    ]
    const moon = [
      [2461041.5, 240.21871, 53.188732],
      [2461072.87, 318.276195, -7.853597],
      [2461229.72, 157.97868, 48.407093],
      [2461323.83, 123.649805, 13.205507],
    ]
    for (const [body, rows] of [
      ['sun', sun],
      ['moon', moon],
    ] as const)
      for (const [jd, bearing, altitude] of rows) {
        const place = bodyPlace(body, jd, STONEHENGE)
        expect(turn(place.bearing, bearing) * Math.cos((altitude * Math.PI) / 180)).toBeLessThan(0.01)
        expect(Math.abs(place.altitude - altitude)).toBeLessThan(0.01)
      }
  })
})

describe('agreement with astronomy.ts for modern dates', () => {
  it('matches its Sun within the minute it promises, and its Moon within the terms it leaves out', () => {
    for (let i = 0; i < 200; i++) {
      const date = new Date(Date.UTC(2020, 0, 1) + i * 11.37 * 86_400_000)
      const jd = julianDayFromMs(date.getTime())
      const { latitude, longitude } = PRINCE_GEORGE
      const sun = bodyPlace('sun', jd, PRINCE_GEORGE)
      const quick = sunPosition(date, latitude, longitude)
      expect(Math.abs(sun.altitude - quick.altitude)).toBeLessThan(0.25)
      expect(turn(sun.bearing, quick.azimuth) * Math.cos((sun.altitude * Math.PI) / 180)).toBeLessThan(0.25)
      // It leaves out the Moon's parallax (under a degree of altitude) and its perturbations (under two and a half).
      const moon = bodyPlace('moon', jd, PRINCE_GEORGE)
      const quickMoon = moonPosition(date, latitude, longitude)
      expect(Math.abs(moon.altitude - quickMoon.altitude)).toBeLessThan(3.5)
      expect(Math.abs(lunarPhase(jd).litFraction - moonPhase(date).illumination)).toBeLessThan(0.03)
    }
  })

  it('finds the same sunrise and sunset to a few minutes', () => {
    // Its one declination for the day, taken at noon, costs it up to three minutes near an equinox this far north.
    const { latitude, longitude } = PRINCE_GEORGE
    for (const month of [0, 2, 5, 8, 11]) {
      const events = solarEvents(new Date(Date.UTC(2026, month, 21, 20)), latitude, longitude)
      const ours = riseSetAgainst(() => 0, 'sun', { observer: PRINCE_GEORGE, start: day(2026, month + 1, 21, 8) })
      expect(Math.abs(ours.rise!.gleam!.julianDay - julianDayFromMs(events.sunrise!.getTime())) * 1440).toBeLessThan(
        3.5,
      )
      expect(Math.abs(ours.set!.gleam!.julianDay - julianDayFromMs(events.sunset!.getTime())) * 1440).toBeLessThan(3.5)
    }
  })
})

// A J2000 place, then the place of date from ERFA's `ltp`, no proper motion.
const PRECESSED = [
  { year: -4500, from: [213.915, 19.182], to: [124.7799, 52.1185] },
  { year: -4500, from: [101.287, -16.716], to: [30.8172, -30.9695] },
  { year: -4500, from: [211.097, 64.376], to: [349.0924, 80.3248] },
  { year: -4500, from: [83.8, -1.2], to: [5.135, -25.6357] },
  { year: -2500, from: [213.915, 19.182], to: [157.5549, 43.3115] },
  { year: -2500, from: [101.287, -16.716], to: [52.0171, -22.495] },
  { year: -2500, from: [211.097, 64.376], to: [183.3644, 88.3795] },
  { year: -2500, from: [83.8, -1.2], to: [28.8832, -14.8512] },
]

describe('stars', () => {
  it('decodes the catalogue, brightest first', () => {
    const stars = brightStars()
    expect(stars).toHaveLength(1629)
    expect(stars[0]).toMatchObject({ name: 'Sirius', hr: 2491, magnitude: -1.46 })
    expect(stars.every((star, i) => i === 0 || star.magnitude >= stars[i - 1].magnitude)).toBe(true)
    expect(
      stars.every((star) => Object.values(star).every((value) => value === star.name || Number.isFinite(value))),
    ).toBe(true)
    expect(brightStars()).toBe(stars)
  })

  it('puts Thuban at the pole about 2800 BC and Polaris there now', () => {
    expect(bodyPlace(brightStar('Thuban')!, day(-2799, 6, 21), STONEHENGE).declination).toBeGreaterThan(89.8)
    expect(bodyPlace(brightStar('Polaris')!, day(2026, 6, 21), STONEHENGE).declination).toBeGreaterThan(89.3)
  })

  it('matches the long-term precession of Vondrák, Capitaine and Wallace (2011) in 2500 and 4500 BC', () => {
    for (const { year, from, to } of PRECESSED) {
      const place = bodyPlace(
        { rightAscension: from[0], declination: from[1] },
        2451545 + (year - 2000) * 365.25,
        STONEHENGE,
      )
      expect(turn(place.rightAscension, to[0]) * Math.cos((to[1] * Math.PI) / 180)).toBeLessThan(0.02)
      expect(Math.abs(place.declination - to[1])).toBeLessThan(0.02)
    }
  })

  it('carries proper motion: Arcturus has moved more than four degrees since 4500 BC', () => {
    const { rightAscension, declination } = brightStar('Arcturus')!
    const still = { rightAscension, declination }
    const moving = bodyPlace(brightStar('Arcturus')!, day(-4499, 1, 1), STONEHENGE)
    const fixed = bodyPlace(still, day(-4499, 1, 1), STONEHENGE)
    const apart = Math.hypot(
      turn(moving.rightAscension, fixed.rightAscension) * Math.cos((fixed.declination * Math.PI) / 180),
      moving.declination - fixed.declination,
    )
    // 2.28″ a year for 6500 years.
    expect(apart).toBeCloseTo(4.11, 1)
  })

  it('places a list as it places one star', () => {
    const jd = day(-2499, 3, 1, 22)
    const place = starPlacer(jd, STONEHENGE)
    const sirius = brightStar('Sirius')!
    expect(place(sirius)).toEqual(bodyPlace(sirius, jd, STONEHENGE))
  })
})

describe('seasons, standstills and phases', () => {
  it('finds the almanac’s equinoxes and solstices of 2026 within a quarter of an hour', () => {
    const found = seasons(2026)
    const almanac = {
      marchEquinox: day(2026, 3, 20, 14, 46),
      juneSolstice: day(2026, 6, 21, 8, 24),
      septemberEquinox: day(2026, 9, 23, 0, 5),
      decemberSolstice: day(2026, 12, 21, 20, 50),
    }
    for (const key of Object.keys(almanac) as (keyof typeof almanac)[])
      expect(Math.abs(found[key] - almanac[key]) * 1440).toBeLessThan(15)
  })

  it('finds the major standstill of 2006 and its extreme Moons', () => {
    const { julianDay: middle, north, south } = lunarStandstill(2004, 'major')
    expect(skyDate(middle).year).toBe(2006)
    // Published: 28°43′ north on 15 September 2006 at 01:26 UT, 28°43′ south on 22 March 2006.
    expect(Math.abs(north.julianDay - day(2006, 9, 15, 1, 26)) * 24).toBeLessThan(1)
    expect(north.declination).toBeCloseTo(28.722, 2)
    expect(calendarDateLabel(calendarDate(south.julianDay, 'gregorian'))).toBe('22 Mar 2006')
    expect(south.declination).toBeCloseTo(-28.723, 2)
    expect(skyDate(lunarStandstill(2026, 'major').julianDay).year).toBe(2025)
    expect(skyDate(lunarStandstill(2012, 'minor').julianDay).year).toBe(2015)
  })

  it('keeps the extreme Moon within its wobble of the mean standstill arcs, in 2500 BC', () => {
    const arcs = Object.fromEntries(yearArcs(-2499).map((arc) => [arc.id, arc.declination]))
    expect(arcs['june-solstice']).toBeCloseTo(23.974, 3)
    expect(arcs['major-north']).toBeCloseTo(29.119, 3)
    expect(arcs['minor-south']).toBeCloseTo(-18.829, 3)
    const major = lunarStandstill(-2499, 'major')
    expect(major.north.declination).toBeCloseTo(29.25, 1)
    const minor = lunarStandstill(-2499, 'minor')
    expect(Math.abs(minor.north.declination - arcs['minor-north'])).toBeLessThan(0.16)
  })

  it('names the full Moon of 28 August 2026 and its neighbours', () => {
    const full = lunarPhase(day(2026, 8, 28, 4, 18))
    expect(Math.abs(full.elongation - 180)).toBeLessThan(0.05)
    expect(full).toMatchObject({ name: 'Full moon' })
    expect(full.litFraction).toBeGreaterThan(0.999)
    expect(lunarPhase(day(2026, 8, 12, 17, 37)).name).toBe('New moon')
    expect(lunarPhase(day(2026, 8, 20, 2, 46))).toMatchObject({ name: 'First quarter', waxing: true })
    expect(lunarPhase(day(2026, 8, 20, 2, 46)).litFraction).toBeCloseTo(0.5, 1)
    expect(lunarPhase(day(2026, 9, 1)).name).toBe('Waning gibbous')
  })

  it('turns the bright limb towards the Sun', () => {
    expect(brightLimbAngle({ bearing: 180, altitude: 20 }, { bearing: 180, altitude: 60 })).toBeCloseTo(0)
    expect(brightLimbAngle({ bearing: 180, altitude: 0 }, { bearing: 270, altitude: 0 })).toBeCloseTo(90)
    expect(brightLimbAngle({ bearing: 180, altitude: 20 }, { bearing: 180, altitude: -10 })).toBeCloseTo(180)
  })
})

describe('paths', () => {
  it('crosses a level horizon where spherical trigonometry says', () => {
    // Flat horizon, no refraction, declination 23.97° at Stonehenge: 49.6°.
    const path = declinationPath(23.97, STONEHENGE.latitude, { refracted: false, stepDegrees: 0.05 })
    const rise = path.find((point, i) => i > 0 && path[i - 1].altitude <= 0 && point.altitude > 0)!
    expect(rise.bearing).toBeCloseTo(49.6, 1)
    expect(Math.max(...path.map((point) => point.altitude))).toBeCloseTo(90 - 51.1789 + 23.97, 3)
  })

  it('lowers the Moon by its parallax on the horizon and not overhead', () => {
    const near = declinationPath(0, 0, { parallax: 0.95, refracted: false })
    const far = declinationPath(0, 0, { refracted: false })
    expect(far[90].altitude - near[90].altitude).toBeCloseTo(0.95, 3)
    expect(far[180].altitude - near[180].altitude).toBeCloseTo(0, 6)
  })

  it('reads a day’s track between its nodes to a hundred-thousandth of a degree', () => {
    const start = day(-2499, 6, 24)
    for (const body of ['sun', 'moon', brightStar('Vega')!] as const) {
      const track = bodyTrack(body, start, start + 1.25, STONEHENGE)
      for (let t = 0; t <= 1.25; t += 0.0371) {
        const exact = bodyPlace(body, start + t, STONEHENGE)
        expect(track(start + t).altitude).toBeCloseTo(exact.altitude, 5)
        expect(track(start + t).declination).toBeCloseTo(exact.declination, 5)
      }
    }
    const path = bodyPath('sun', start, STONEHENGE)
    expect(path).toHaveLength(145)
    expect(path[72].altitude).toBeCloseTo(bodyPlace('sun', start + 0.5, STONEHENGE).apparentAltitude, 5)
  })
})

describe('rising and setting against a skyline', () => {
  const minutes = (contact: { julianDay: number }, expected: number) => Math.abs(contact.julianDay - expected) * 1440

  it('matches JPL Horizons on a level horizon, Sun and Moon', () => {
    // Horizons marks the first whole minute after the upper limb crosses, so up to a minute late.
    const sun = riseSetAgainst(() => 0, 'sun', { observer: PRINCE_GEORGE, start: day(2026, 6, 21, 8) })
    expect(minutes(sun.rise!.gleam!, day(2026, 6, 21, 11, 39))).toBeLessThan(1.2)
    expect(sun.rise!.gleam!.bearing).toBeCloseTo(46.0, 0)
    expect(minutes(sun.set!.gleam!, day(2026, 6, 22, 4, 47))).toBeLessThan(1.2)
    const moon = riseSetAgainst(() => 0, 'moon', { observer: PRINCE_GEORGE, start: day(2026, 6, 21, 8) })
    expect(minutes(moon.rise!.gleam!, day(2026, 6, 21, 20, 18))).toBeLessThan(1.2)
    expect(moon.rise!.gleam!.bearing).toBeCloseTo(93.6, 0)
    expect(minutes(moon.set!.gleam!, day(2026, 6, 22, 7, 58))).toBeLessThan(1.2)
    const december = riseSetAgainst(() => 0, 'sun', { observer: STONEHENGE, start: day(2026, 12, 21) })
    expect(minutes(december.rise!.gleam!, day(2026, 12, 21, 8, 9))).toBeLessThan(1.2)
    expect(december.rise!.gleam!.bearing).toBeCloseTo(128.05, 1)
  })

  it('gives LiDAR Lens’ midsummer sunrise of 2500 BC: first gleam at 49.4° on a 0.6° skyline', () => {
    const start = Math.floor(seasons(-2499).juneSolstice - 0.5) + 0.5
    const { rise } = riseSetAgainst(() => 0.6, 'sun', { observer: STONEHENGE, start })
    const { gleam, half, full } = rise!
    expect(gleam!.bearing).toBeCloseTo(49.4, 1)
    expect(gleam!.bearing).toBeLessThan(half!.bearing)
    expect(half!.bearing).toBeLessThan(full!.bearing)
    const today = Math.floor(seasons(2026).juneSolstice - 0.5) + 0.5
    const now = riseSetAgainst(() => 0.6, 'sun', { observer: STONEHENGE, start: today })
    expect(now.rise!.gleam!.bearing - gleam!.bearing).toBeCloseTo(1.03, 1)
  })

  it('puts each limb, as seen, on the skyline at the moment it gives', () => {
    const skyline = (bearing: number) => 2 + 1.5 * Math.sin((bearing * 7 * Math.PI) / 180)
    const start = day(2026, 3, 5, 8)
    for (const body of ['sun', 'moon'] as const) {
      const { rise, set } = riseSetAgainst(skyline, body, { observer: PRINCE_GEORGE, start })
      for (const [contacts, limb] of [rise!, set!].flatMap((event) =>
        DISC_LIMBS.map((name) => [event, name] as const),
      )) {
        const contact = contacts[limb]!
        const place = bodyPlace(body, contact.julianDay, PRINCE_GEORGE)
        const offset = { gleam: 1, half: 0, full: -1 }[limb] * place.semidiameter
        // Apparent altitude of the limb: refraction differs by hundredths across the disc.
        const lifted = place.apparentAltitude + offset
        expect(contact.altitude).toBeCloseTo(skyline(contact.bearing), 9)
        expect(Math.abs(lifted - contact.altitude)).toBeLessThan(0.05)
      }
      expect(rise!.gleam!.julianDay).toBeLessThan(rise!.half!.julianDay)
      expect(rise!.half!.julianDay).toBeLessThan(rise!.full!.julianDay)
      expect(set!.full!.julianDay).toBeLessThan(set!.half!.julianDay)
      expect(set!.half!.julianDay).toBeLessThan(set!.gleam!.julianDay)
    }
  })

  it('waits for the Sun to clear a wall, and takes the last sight of it', () => {
    // A 10° wall from 80° to 100° hides the equinox sunrise until the Sun has climbed or slid past it.
    const wall = (bearing: number) => (bearing > 80 && bearing < 100 ? 10 : 0)
    const start = day(2026, 3, 20)
    const open = riseSetAgainst(() => 0, 'sun', { observer: STONEHENGE, start })
    const blocked = riseSetAgainst(wall, 'sun', { observer: STONEHENGE, start })
    expect(blocked.rise!.gleam!.julianDay - open.rise!.gleam!.julianDay).toBeGreaterThan(0.03)
    expect(blocked.set!.gleam!.julianDay).toBeCloseTo(open.set!.gleam!.julianDay, 6)
  })

  it('says when a body never rises or never sets, and when the Moon skips a day', () => {
    const arctic = { latitude: 78, longitude: 15 }
    expect(riseSetAgainst(() => 0, 'sun', { observer: arctic, start: day(2026, 6, 21) })).toEqual({
      rise: null,
      set: null,
      always: 'up',
    })
    expect(riseSetAgainst(() => 0, 'sun', { observer: arctic, start: day(2026, 12, 21) }).always).toBe('down')
    const rises = Array.from({ length: 30 }, (_, i) =>
      riseSetAgainst(() => 0, 'moon', { observer: STONEHENGE, start: day(2026, 6, 1 + i) }),
    )
    const without = rises.filter(({ rise }) => rise === null)
    expect(without).toHaveLength(1)
    expect(without[0].always).toBeNull()
  })

  it('serves a star, whose limbs are one point', () => {
    const { rise } = riseSetAgainst(() => 1, brightStar('Sirius')!, { observer: STONEHENGE, start: day(-2499, 1, 1) })
    expect(rise!.gleam!.julianDay).toBeCloseTo(rise!.full!.julianDay, 6)
  })
})
