/**
 * Sun and moon positions, solar events and the moon's phase for a place and time. Pure maths
 * (NOAA's equations for the sun, good to about 0.01°, and the low-precision formulas of the
 * Astronomical Almanac for the moon, good to a few minutes); no network and no time-zone data. Angles are in degrees: altitude
 * above the horizon, azimuth clockwise from north. Times are `Date` instants; format them in a
 * time zone with `Intl.DateTimeFormat` (see `zonedTime` to build an instant from local time).
 */

const RAD = Math.PI / 180
const DAY_MS = 86_400_000
const J1970 = 2440588
const J2000 = 2451545
const OBLIQUITY = RAD * 23.4397

const toJulian = (date: Date) => date.getTime() / DAY_MS - 0.5 + J1970
const toDays = (date: Date) => toJulian(date) - J2000

const rightAscension = (l: number, b: number) =>
  Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY) - Math.tan(b) * Math.sin(OBLIQUITY), Math.cos(l))
const declination = (l: number, b: number) =>
  Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l))
const azimuthOf = (hourAngle: number, phi: number, dec: number) =>
  Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi))
const altitudeOf = (hourAngle: number, phi: number, dec: number) =>
  Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(hourAngle))
const siderealTime = (days: number, lw: number) => RAD * (280.16 + 360.9856235 * days) - lw

function refraction(altitude: number) {
  const h = Math.max(0, altitude)
  return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179))
}

/**
 * The sun's place on the celestial sphere and the equation of time, from NOAA's solar equations (after Meeus,
 * *Astronomical Algorithms*): good to about 0.01° between 1800 and 2100. Every sun figure in the toolkit starts here.
 */
function sunCoords(ms: number) {
  const T = (ms / DAY_MS + J1970 - 0.5 - J2000) / 36_525
  const L = RAD * (280.46646 + T * (36_000.76983 + T * 0.0003032))
  const M = RAD * (357.52911 + T * (35_999.05029 - 0.0001537 * T))
  const eccentricity = 0.016708634 - T * (0.000042037 + 0.0000001267 * T)
  const centre =
    Math.sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * M) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * M) * 0.000289
  const omega = RAD * (125.04 - 1934.136 * T)
  const longitude = L + RAD * (centre - 0.00569 - 0.00478 * Math.sin(omega))
  const obliquity =
    RAD * (23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(omega))
  const y = Math.tan(obliquity / 2) ** 2
  return {
    dec: Math.asin(Math.sin(obliquity) * Math.sin(longitude)),
    ra: Math.atan2(Math.cos(obliquity) * Math.sin(longitude), Math.cos(longitude)),
    /** True solar time minus mean solar time. */
    equationOfTimeMs:
      (240_000 / RAD) *
      (y * Math.sin(2 * L) -
        2 * eccentricity * Math.sin(M) +
        4 * eccentricity * y * Math.sin(M) * Math.cos(2 * L) -
        0.5 * y * y * Math.sin(4 * L) -
        1.25 * eccentricity * eccentricity * Math.sin(2 * M)),
  }
}

/** Degrees clockwise from north, 0–360. */
const compass = (azimuthFromSouth: number) => (((azimuthFromSouth / RAD + 180) % 360) + 360) % 360

export interface SkyPosition {
  /** Degrees above the horizon (negative below it). */
  altitude: number
  /** Degrees clockwise from north. */
  azimuth: number
}

/** Where the sun's centre is in the sky, without refraction. */
export function sunPosition(date: Date, lat: number, lng: number): SkyPosition {
  const ms = date.getTime()
  const phi = RAD * lat
  const { dec, equationOfTimeMs } = sunCoords(ms)
  // Milliseconds past midnight by the sun, as an angle from its noon.
  const hourAngle = RAD * ((((ms % DAY_MS) + equationOfTimeMs) / DAY_MS) * 360 + lng - 180)
  return {
    altitude: altitudeOf(hourAngle, phi, dec) / RAD,
    azimuth: compass(azimuthOf(hourAngle, phi, dec)),
  }
}

/** Sun altitudes (degrees) that define the day's events. */
export const SOLAR_ALTITUDES = {
  sunrise: -0.833,
  civil: -6,
  nautical: -12,
  astronomical: -18,
  /** Golden hour: from 6° above the horizon down to -4°. */
  golden: 6,
  /** Blue hour: from -4° down to -6°. */
  blue: -4,
} as const

export interface SolarEvents {
  solarNoon: Date
  nadir: Date
  /** Null when the sun doesn't cross that altitude this day (polar day or night). */
  sunrise: Date | null
  sunset: Date | null
  civilDawn: Date | null
  civilDusk: Date | null
  nauticalDawn: Date | null
  nauticalDusk: Date | null
  astronomicalDawn: Date | null
  astronomicalDusk: Date | null
  /** Morning golden hour ends (sun reaches 6°); evening golden hour starts. */
  goldenHourMorningEnd: Date | null
  goldenHourEveningStart: Date | null
  /** Blue hour: morning from civil dawn to `blueHourMorningEnd`, evening from `blueHourEveningStart` to civil dusk. */
  blueHourMorningEnd: Date | null
  blueHourEveningStart: Date | null
  /** Milliseconds from sunrise to sunset: a whole day in polar day, 0 in polar night. */
  daylightMs: number
  /** `day` or `night` when the sun stays above or below the horizon all day. */
  polar: 'day' | 'night' | null
  /** The sun's altitude at solar noon, degrees. */
  noonAltitude: number
}

/**
 * The solar day nearest `date` at this longitude: pass local noon of the day you want (for a
 * city's day, `zonedTime(day, '12:00', timeZone)`).
 */
export function solarEvents(date: Date, lat: number, lng: number): SolarEvents {
  const phi = RAD * lat
  // Mean solar noon nearest the date, then the sun's own by the equation of time at that moment.
  const offset = (0.5 - lng / 360) * DAY_MS
  const meanNoon = Math.round((date.getTime() - offset) / DAY_MS) * DAY_MS + offset
  const noon = meanNoon - sunCoords(meanNoon).equationOfTimeMs
  const { dec } = sunCoords(noon)

  /** When the sun crosses an altitude before (-1) or after (1) noon. It moves a little between the two, so ask twice. */
  const crossing = (altitude: number, side: -1 | 1) => {
    let ms = noon
    for (let i = 0; i < 3; i++) {
      const sun = sunCoords(ms)
      const cosine =
        (Math.sin(RAD * altitude) - Math.sin(phi) * Math.sin(sun.dec)) / (Math.cos(phi) * Math.cos(sun.dec))
      if (!(cosine >= -1 && cosine <= 1)) return null
      ms = meanNoon - sun.equationOfTimeMs + (side * Math.acos(cosine) * DAY_MS) / (2 * Math.PI)
    }
    return new Date(ms)
  }
  const pair = (altitude: number): [Date | null, Date | null] => {
    const before = crossing(altitude, -1)
    const after = crossing(altitude, 1)
    return before && after ? [before, after] : [null, null]
  }
  const [sunrise, sunset] = pair(SOLAR_ALTITUDES.sunrise)
  const [civilDawn, civilDusk] = pair(SOLAR_ALTITUDES.civil)
  const [nauticalDawn, nauticalDusk] = pair(SOLAR_ALTITUDES.nautical)
  const [astronomicalDawn, astronomicalDusk] = pair(SOLAR_ALTITUDES.astronomical)
  const [goldenHourMorningEnd, goldenHourEveningStart] = pair(SOLAR_ALTITUDES.golden)
  const [blueHourMorningEnd, blueHourEveningStart] = pair(SOLAR_ALTITUDES.blue)
  const noonAltitude = altitudeOf(0, phi, dec) / RAD
  const polar = sunrise ? null : noonAltitude > SOLAR_ALTITUDES.sunrise ? 'day' : 'night'
  const daylightMs = sunrise && sunset ? sunset.getTime() - sunrise.getTime() : polar === 'day' ? DAY_MS : 0
  return {
    solarNoon: new Date(noon),
    nadir: new Date(noon - DAY_MS / 2),
    sunrise,
    sunset,
    civilDawn,
    civilDusk,
    nauticalDawn,
    nauticalDusk,
    astronomicalDawn,
    astronomicalDusk,
    goldenHourMorningEnd,
    goldenHourEveningStart,
    blueHourMorningEnd,
    blueHourEveningStart,
    daylightMs,
    polar,
    noonAltitude,
  }
}

/** The light the sun gives at an altitude, as photographers name it. */
export type SkyLight = 'day' | 'golden-hour' | 'blue-hour' | 'twilight' | 'night'

export function skyLightAt(sunAltitude: number): SkyLight {
  if (sunAltitude >= SOLAR_ALTITUDES.golden) return 'day'
  if (sunAltitude >= SOLAR_ALTITUDES.blue) return 'golden-hour'
  if (sunAltitude >= SOLAR_ALTITUDES.civil) return 'blue-hour'
  if (sunAltitude >= SOLAR_ALTITUDES.astronomical) return 'twilight'
  return 'night'
}

function moonCoords(days: number) {
  const l = RAD * (218.316 + 13.176396 * days)
  const m = RAD * (134.963 + 13.064993 * days)
  const f = RAD * (93.272 + 13.22935 * days)
  const longitude = l + RAD * 6.289 * Math.sin(m)
  const latitude = RAD * 5.128 * Math.sin(f)
  return {
    ra: rightAscension(longitude, latitude),
    dec: declination(longitude, latitude),
    distance: 385001 - 20905 * Math.cos(m),
  }
}

export interface MoonPosition extends SkyPosition {
  /** Kilometres from the Earth's centre. */
  distanceKm: number
}

/** Where the moon is in the sky (altitude corrected for refraction). */
export function moonPosition(date: Date, lat: number, lng: number): MoonPosition {
  const lw = RAD * -lng
  const phi = RAD * lat
  const days = toDays(date)
  const coords = moonCoords(days)
  const hourAngle = siderealTime(days, lw) - coords.ra
  const altitude = altitudeOf(hourAngle, phi, coords.dec)
  return {
    altitude: (altitude + refraction(altitude)) / RAD,
    azimuth: compass(azimuthOf(hourAngle, phi, coords.dec)),
    distanceKm: coords.distance,
  }
}

export type MoonPhaseName =
  | 'New moon'
  | 'Waxing crescent'
  | 'First quarter'
  | 'Waxing gibbous'
  | 'Full moon'
  | 'Waning gibbous'
  | 'Last quarter'
  | 'Waning crescent'

export interface MoonPhase {
  /** Share of the disc lit, 0–1. */
  illumination: number
  /** Position in the cycle: 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
  phase: number
  waxing: boolean
  name: MoonPhaseName
  /** Days since the last new moon (approximate). */
  ageDays: number
}

const SYNODIC_DAYS = 29.530588853

/** The moon's phase at an instant (the same everywhere on Earth). */
export function moonPhase(date: Date): MoonPhase {
  if (Number.isNaN(date.getTime())) throw new RangeError('Moon phase needs a valid instant')
  const days = toDays(date)
  const sun = sunCoords(date.getTime())
  const moon = moonCoords(days)
  const sunDistance = 149598000
  const elongation = Math.acos(
    Math.sin(sun.dec) * Math.sin(moon.dec) + Math.cos(sun.dec) * Math.cos(moon.dec) * Math.cos(sun.ra - moon.ra),
  )
  const incidence = Math.atan2(sunDistance * Math.sin(elongation), moon.distance - sunDistance * Math.cos(elongation))
  const angle = Math.atan2(
    Math.cos(sun.dec) * Math.sin(sun.ra - moon.ra),
    Math.sin(sun.dec) * Math.cos(moon.dec) - Math.cos(sun.dec) * Math.sin(moon.dec) * Math.cos(sun.ra - moon.ra),
  )
  const illumination = (1 + Math.cos(incidence)) / 2
  const phase = 0.5 + (0.5 * incidence * (angle < 0 ? -1 : 1)) / Math.PI
  // A quarter or a new/full moon lasts about a day either side of its instant.
  const day = 1 / SYNODIC_DAYS
  const near = (target: number) => Math.min(Math.abs(phase - target), 1 - Math.abs(phase - target)) < day
  const name: MoonPhaseName = near(0)
    ? 'New moon'
    : near(0.25)
      ? 'First quarter'
      : near(0.5)
        ? 'Full moon'
        : near(0.75)
          ? 'Last quarter'
          : phase < 0.25
            ? 'Waxing crescent'
            : phase < 0.5
              ? 'Waxing gibbous'
              : phase < 0.75
                ? 'Waning gibbous'
                : 'Waning crescent'
  return { illumination, phase, waxing: phase < 0.5, name, ageDays: phase * SYNODIC_DAYS }
}

export interface MoonTimes {
  rise: Date | null
  set: Date | null
  /** True when the moon stays up or down all through the period. */
  alwaysUp: boolean
  alwaysDown: boolean
}

/** Moonrise and moonset in the 24 hours from `dayStart` (for a city's day, its local midnight). */
export function moonTimes(dayStart: Date, lat: number, lng: number): MoonTimes {
  const horizon = 0.133
  const step = 10 * 60_000
  let rise: Date | null = null
  let set: Date | null = null
  let previous = moonPosition(dayStart, lat, lng).altitude - horizon
  const startAbove = previous > 0
  let everCrossed = false
  for (let t = step; t <= DAY_MS; t += step) {
    const instant = new Date(dayStart.getTime() + t)
    const current = moonPosition(instant, lat, lng).altitude - horizon
    if (previous <= 0 !== current <= 0) {
      everCrossed = true
      const when = new Date(dayStart.getTime() + t - step + (step * previous) / (previous - current))
      if (current > 0) rise ??= when
      else set ??= when
    }
    previous = current
  }
  return { rise, set, alwaysUp: !everCrossed && startAbove, alwaysDown: !everCrossed && !startAbove }
}

function zoneParts(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant))
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'))
}

/** Milliseconds the zone is ahead of UTC at an instant. */
export function timeZoneOffsetMs(instant: Date, timeZone: string): number {
  const ms = instant.getTime()
  return zoneParts(ms - (ms % 1000), timeZone) - (ms - (ms % 1000))
}

/**
 * The instant a wall-clock time happens in a time zone: `zonedTime('2026-12-25', '18:30',
 * 'Europe/Paris')`. Throws a RangeError for a date that doesn't exist, an unknown zone or a
 * time skipped by a clock change; an ambiguous time (clocks going back) takes the first one.
 */
export function zonedTime(day: string, time: string, timeZone: string): Date {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  const clock = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!date || !clock) throw new RangeError('Use a YYYY-MM-DD date and an HH:MM time')
  const [year, month, dayOfMonth] = [Number(date[1]), Number(date[2]), Number(date[3])]
  const [hour, minute] = [Number(clock[1]), Number(clock[2])]
  const wall = Date.UTC(year, month - 1, dayOfMonth, hour, minute)
  const check = new Date(wall)
  if (check.getUTCDate() !== dayOfMonth || check.getUTCMonth() !== month - 1 || hour > 23 || minute > 59)
    throw new RangeError('This local date does not exist')
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
  } catch {
    throw new RangeError(`Unknown time zone: ${timeZone}`)
  }
  // The offset before and after the wall time; try the earlier first.
  const offsets = [
    timeZoneOffsetMs(new Date(wall - DAY_MS / 2), timeZone),
    timeZoneOffsetMs(new Date(wall + DAY_MS / 2), timeZone),
  ]
  for (const offset of offsets) {
    const instant = wall - offset
    if (zoneParts(instant, timeZone) === wall) return new Date(instant)
  }
  throw new RangeError('This local time is skipped by a clock change; choose a nearby time')
}

/** The YYYY-MM-DD date and HH:MM time an instant shows on a time zone's clocks. */
export function zonedClock(instant: Date, timeZone: string): { day: string; time: string } {
  const wall = new Date(zoneParts(instant.getTime(), timeZone))
  const pad = (value: number) => String(value).padStart(2, '0')
  return {
    day: `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`,
    time: `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`,
  }
}
