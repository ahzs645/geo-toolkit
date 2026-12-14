/**
 * Sun and moon positions, solar events and the moon's phase for a place and time. Pure maths
 * (the low-precision formulas of the Astronomical Almanac, good to a minute or so for the sun and
 * a few minutes for the moon); no network and no time-zone data. Angles are in degrees: altitude
 * above the horizon, azimuth clockwise from north. Times are `Date` instants; format them in a
 * time zone with `Intl.DateTimeFormat` (see `zonedTime` to build an instant from local time).
 */

const RAD = Math.PI / 180
const DAY_MS = 86_400_000
const J1970 = 2440588
const J2000 = 2451545
const OBLIQUITY = RAD * 23.4397

const toJulian = (date: Date) => date.getTime() / DAY_MS - 0.5 + J1970
const fromJulian = (julian: number) => new Date((julian + 0.5 - J1970) * DAY_MS)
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

const solarMeanAnomaly = (days: number) => RAD * (357.5291 + 0.98560028 * days)

function eclipticLongitude(meanAnomaly: number) {
  const centre =
    RAD * (1.9148 * Math.sin(meanAnomaly) + 0.02 * Math.sin(2 * meanAnomaly) + 0.0003 * Math.sin(3 * meanAnomaly))
  return meanAnomaly + centre + RAD * 102.9372 + Math.PI
}

function sunCoords(days: number) {
  const longitude = eclipticLongitude(solarMeanAnomaly(days))
  return { dec: declination(longitude, 0), ra: rightAscension(longitude, 0) }
}

/** Degrees clockwise from north, 0–360. */
const compass = (azimuthFromSouth: number) => (((azimuthFromSouth / RAD + 180) % 360) + 360) % 360

export interface SkyPosition {
  /** Degrees above the horizon (negative below it). */
  altitude: number
  /** Degrees clockwise from north. */
  azimuth: number
}

/** Where the sun is in the sky. */
export function sunPosition(date: Date, lat: number, lng: number): SkyPosition {
  const lw = RAD * -lng
  const phi = RAD * lat
  const days = toDays(date)
  const coords = sunCoords(days)
  const hourAngle = siderealTime(days, lw) - coords.ra
  return {
    altitude: altitudeOf(hourAngle, phi, coords.dec) / RAD,
    azimuth: compass(azimuthOf(hourAngle, phi, coords.dec)),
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

const J0 = 0.0009

/**
 * The solar day nearest `date` at this longitude: pass local noon of the day you want (for a
 * city's day, `zonedTime(day, '12:00', timeZone)`).
 */
export function solarEvents(date: Date, lat: number, lng: number): SolarEvents {
  const lw = RAD * -lng
  const phi = RAD * lat
  const days = toDays(date)
  const cycle = Math.round(days - J0 - lw / (2 * Math.PI))
  const approx = (hourAngle: number) => J0 + (hourAngle + lw) / (2 * Math.PI) + cycle
  const ds = approx(0)
  const meanAnomaly = solarMeanAnomaly(ds)
  const longitude = eclipticLongitude(meanAnomaly)
  const dec = declination(longitude, 0)
  const transit = (a: number) => J2000 + a + 0.0053 * Math.sin(meanAnomaly) - 0.0069 * Math.sin(2 * longitude)
  const noon = transit(ds)

  const pair = (altitude: number): [Date | null, Date | null] => {
    const cosine = (Math.sin(RAD * altitude) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec))
    if (!(cosine >= -1 && cosine <= 1)) return [null, null]
    const set = transit(approx(Math.acos(cosine)))
    return [fromJulian(noon - (set - noon)), fromJulian(set)]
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
    solarNoon: fromJulian(noon),
    nadir: fromJulian(noon - 0.5),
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
  const sun = sunCoords(days)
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
