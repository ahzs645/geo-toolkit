/**
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md
 *
 * The sky over any place from 4500 BC to today: Sun, Moon and stars in the equator and equinox of the date,
 * the paths of the solstices, equinoxes and lunar standstills, and rising and setting against a real skyline.
 * Pure maths: no network, no `Intl`, no `Date`. `astronomy.ts` stays the quick choice for the present day.
 *
 * The frame of date is built here rather than by rotating a modern position with a precession polynomial
 * fitted to our own centuries, because that puts the midsummer Sun of 2500 BC a tenth of a degree too low:
 * - Sun: mean longitude and equation of centre of date (Meeus, Astronomical Algorithms, 2nd ed., ch. 25); its
 *   latitude is zero, since the ecliptic is the plane of its path.
 * - Moon: longitude, latitude and distance of date from Meeus ch. 47 (Chapront's ELP-2000/82, shortened).
 * - Stars: catalogue places with proper motion, carried to the ecliptic of date (Meeus ch. 21).
 * - All then turn to the equator of date with Laskar's obliquity (1986), and to the horizon with mean sidereal
 *   time, parallax and Saemundsson's refraction.
 * Nutation (under 0.005°) is left out. Against JPL's DE441 the Sun is within 0.025° back to 4500 BC. The Moon is
 * within 0.01° over the last 1500 years, 0.1° in 2500 BC and 0.25° in 4500 BC, nearly all of it along its path:
 * less than half an hour of its motion, and well inside the doubt about the clock.
 *
 * Years are astronomical: 0 is 1 BC, -2499 is 2500 BC. Angles are in degrees, bearings clockwise from true
 * north. An instant is a Julian day in Universal Time. ANCIENT CLOCK TIMES ARE NOMINAL: how far the Earth's
 * spin has slowed is uncertain by minutes in classical times and by an hour or more before 2000 BC, so a path
 * across the sky is right while the hour, and the Moon's place at that hour, is a label.
 */

const RAD = Math.PI / 180
const ARCSECOND = RAD / 3600
const J2000 = 2451545
const DAYS_PER_CENTURY = 36525
const EARTH_RADIUS_KM = 6378.137
const MOON_RADIUS_KM = 1737.4
const AU_KM = 149597870.7
/** The Sun's radius seen from one astronomical unit, degrees. */
const SUN_SEMIDIAMETER = 959.63 / 3600

/** The mean tilt of the Moon's orbit to the ecliptic, degrees. */
export const MOON_INCLINATION = 5.145
/** The Moon's mean horizontal parallax: how far the horizon view sits below the one from the Earth's centre. */
export const MOON_MEAN_PARALLAX = 0.9507

const clampUnit = (value: number) => Math.max(-1, Math.min(1, value))
const wrap360 = (degrees: number) => ((degrees % 360) + 360) % 360
/** The same angle in -180 up to 180. */
const wrap180 = (degrees: number) => wrap360(degrees + 180) - 180
const polynomial = (x: number, ...coefficients: number[]) =>
  coefficients.reduceRight((sum, coefficient) => sum * x + coefficient, 0)

// ---- Dates ----

/** `gregorian` is today's calendar, also run backwards before 1582; `julian` is the one Rome and Europe used until then. */
export type Calendar = 'gregorian' | 'julian'

/** A day and time in the Gregorian calendar (run backwards before 1582), so the seasons keep their dates in every age. */
export interface SkyDate {
  /** Astronomical year: 0 is 1 BC. */
  year: number
  /** 1 is 1 January. */
  dayOfYear: number
  /** Minutes of Universal Time from midnight; outside 0-1440 runs into the neighbouring days. */
  minutesUt: number
}

export interface CalendarDate {
  calendar: Calendar
  /** Astronomical year: 0 is 1 BC. */
  year: number
  /** 1-12. */
  month: number
  day: number
  minutesUt: number
}

/** The Julian day at 0h on 1 January. */
function yearStart(year: number, calendar: Calendar): number {
  const before = year - 1
  const leapDays = Math.floor(before / 4)
  return calendar === 'julian'
    ? 1721423.5 + 365 * before + leapDays
    : 1721425.5 + 365 * before + leapDays - Math.floor(before / 100) + Math.floor(before / 400)
}

export const daysInYear = (year: number, calendar: Calendar = 'gregorian'): number =>
  yearStart(year + 1, calendar) - yearStart(year, calendar)

export const julianDay = ({ year, dayOfYear, minutesUt }: SkyDate): number =>
  yearStart(year, 'gregorian') + dayOfYear - 1 + minutesUt / 1440

/** The year an instant falls in, and the whole and part days since it began. */
function splitYear(jd: number, calendar: Calendar) {
  let year = Math.floor((jd - yearStart(1, calendar)) / 365.25) + 1
  while (yearStart(year + 1, calendar) <= jd) year++
  while (yearStart(year, calendar) > jd) year--
  const days = jd - yearStart(year, calendar)
  return { year, day: Math.floor(days), minutesUt: (days - Math.floor(days)) * 1440 }
}

export function skyDate(jd: number): SkyDate {
  const { year, day, minutesUt } = splitYear(jd, 'gregorian')
  return { year, dayOfYear: day + 1, minutesUt }
}

const monthLengths = (year: number, calendar: Calendar) =>
  [31, daysInYear(year, calendar) === 366 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const

/** An instant's date in the calendar asked for, which the answer names. */
export function calendarDate(jd: number, calendar: Calendar): CalendarDate {
  const { year, day, minutesUt } = splitYear(jd, calendar)
  let month = 0
  let left = day
  for (const length of monthLengths(year, calendar)) {
    if (left < length) break
    left -= length
    month++
  }
  return { calendar, year, month: month + 1, day: left + 1, minutesUt }
}

/** The Julian day of a date in the calendar it names. */
export function julianDayOf({ calendar, year, month, day, minutesUt }: CalendarDate): number {
  const before = monthLengths(year, calendar)
    .slice(0, month - 1)
    .reduce((sum, length) => sum + length, 0)
  return yearStart(year, calendar) + before + day - 1 + minutesUt / 1440
}

/** The Julian day of a JavaScript time (`date.getTime()`, milliseconds from 1970). */
export const julianDayFromMs = (ms: number): number => ms / 86_400_000 + 2440587.5

/** `2500 BC`, `AD 43`, `1066`: AD is written only where a bare number could be misread. */
export const yearLabel = (year: number): string =>
  year <= 0 ? `${1 - year} BC` : year < 1000 ? `AD ${year}` : String(year)

/** The astronomical year of a year as written: 2500 BC is -2499. */
export const astronomicalYear = (year: number, era: 'BC' | 'AD'): number => (era === 'BC' ? 1 - year : year)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** `21 Jun 2500 BC`; `withYear: false` gives `21 Jun`. */
export const calendarDateLabel = (
  { year, month, day }: Pick<CalendarDate, 'year' | 'month' | 'day'>,
  { withYear = true }: { withYear?: boolean } = {},
): string => `${day} ${MONTHS[month - 1]}${withYear ? ` ${yearLabel(year)}` : ''}`

/**
 * Seconds that uniform time (which the orbits keep) runs ahead of Universal Time (which the spinning Earth
 * keeps), by the expressions of Espenak and Meeus (NASA/TP-2006-214141). Measured since 1600, inferred from
 * recorded eclipses back to about 700 BC, extrapolated before that.
 */
export function deltaTSeconds(year: number): number {
  const parabola = -20 + 32 * ((year - 1820) / 100) ** 2
  if (year < -500 || year >= 2150) return parabola
  if (year < 500)
    return polynomial(year / 100, 10583.6, -1014.41, 33.78311, -5.952053, -0.1798452, 0.022174192, 0.0090316521)
  if (year < 1600)
    return polynomial((year - 1000) / 100, 1574.2, -556.01, 71.23472, 0.319781, -0.8503463, -0.005050998, 0.0083572073)
  if (year < 1700) return polynomial(year - 1600, 120, -0.9808, -0.01532, 1 / 7129)
  if (year < 1800) return polynomial(year - 1700, 8.83, 0.1603, -0.0059285, 0.00013336, -1 / 1174000)
  if (year < 1860)
    return polynomial(
      year - 1800,
      13.72,
      -0.332447,
      0.0068612,
      0.0041116,
      -0.00037436,
      0.0000121272,
      -0.0000001699,
      0.000000000875,
    )
  if (year < 1900) return polynomial(year - 1860, 7.62, 0.5737, -0.251754, 0.01680668, -0.0004473624, 1 / 233174)
  if (year < 1920) return polynomial(year - 1900, -2.79, 1.494119, -0.0598939, 0.0061966, -0.000197)
  if (year < 1941) return polynomial(year - 1920, 21.2, 0.84493, -0.0761, 0.0020936)
  if (year < 1961) return polynomial(year - 1950, 29.07, 0.407, -1 / 233, 1 / 2547)
  if (year < 1986) return polynomial(year - 1975, 45.45, 1.067, -1 / 260, -1 / 718)
  if (year < 2005) return polynomial(year - 2000, 63.86, 0.3345, -0.060374, 0.0017275, 0.000651814, 0.00002373599)
  if (year < 2050) return polynomial(year - 2000, 62.92, 0.32217, 0.005589)
  return parabola - 0.5628 * (2150 - year)
}

/** Julian centuries of uniform time from J2000 at an instant of Universal Time. */
function centuries(jd: number): number {
  const year = 2000 + (jd - J2000) / 365.2425
  return (jd - J2000 + deltaTSeconds(year) / 86400) / DAYS_PER_CENTURY
}

// ---- Sun, Moon and stars in the ecliptic of date ----

/** Tilt of the Earth's axis at a Julian day, degrees (Laskar 1986, good for 10,000 years either side of today). */
export function obliquity(jd: number): number {
  return (
    polynomial(
      centuries(jd) / 100,
      84381.448,
      -4680.93,
      -1.55,
      1999.25,
      -51.38,
      -249.67,
      -39.05,
      7.12,
      27.87,
      5.79,
      2.45,
    ) / 3600
  )
}

/** Longitude and latitude from the equinox and ecliptic of date, and the distance from the Earth's centre. */
interface EclipticPlace {
  longitude: number
  latitude: number
  distanceKm: number
}

/**
 * The fourth-power term of the equinox's drift, degrees (Simon et al. 1994), which the usual formulas for the
 * Sun's and Moon's longitude leave out: nothing now, 0.03° in 2500 BC, 0.1° in 4500 BC.
 */
const EQUINOX_DRIFT = -0.00002353 / 3600

function sunEcliptic(T: number): EclipticPlace {
  const meanLongitude = polynomial(T, 280.46646, 36000.76983, 0.0003032, 0.00000002, EQUINOX_DRIFT)
  const anomaly = polynomial(T, 357.52911, 35999.05029, -0.0001537) * RAD
  const centre =
    polynomial(T, 1.914602, -0.004817, -0.000014) * Math.sin(anomaly) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * anomaly) +
    0.000289 * Math.sin(3 * anomaly)
  const eccentricity = polynomial(T, 0.016708634, -0.000042037, -0.0000001267)
  const au = (1.000001018 * (1 - eccentricity ** 2)) / (1 + eccentricity * Math.cos(anomaly + centre * RAD))
  // Aberration: the light we see left the Sun eight minutes ago.
  return { longitude: meanLongitude + centre - 0.00569 / au, latitude: 0, distanceKm: au * AU_KM }
}

// Meeus, tables 47.A and 47.B: multiples of the Moon's elongation, the Sun's anomaly, the Moon's anomaly and
// its argument of latitude, then the sine term of the longitude (millionths of a degree) and the cosine term
// of the distance (metres), or the sine term of the latitude.
const MOON_LONGITUDE_DISTANCE = [
  0, 0, 1, 0, 6288774, -20905355, 2, 0, -1, 0, 1274027, -3699111, 2, 0, 0, 0, 658314, -2955968, 0, 0, 2, 0, 213618,
  -569925, 0, 1, 0, 0, -185116, 48888, 0, 0, 0, 2, -114332, -3149, 2, 0, -2, 0, 58793, 246158, 2, -1, -1, 0, 57066,
  -152138, 2, 0, 1, 0, 53322, -170733, 2, -1, 0, 0, 45758, -204586, 0, 1, -1, 0, -40923, -129620, 1, 0, 0, 0, -34720,
  108743, 0, 1, 1, 0, -30383, 104755, 2, 0, 0, -2, 15327, 10321, 0, 0, 1, 2, -12528, 0, 0, 0, 1, -2, 10980, 79661, 4, 0,
  -1, 0, 10675, -34782, 0, 0, 3, 0, 10034, -23210, 4, 0, -2, 0, 8548, -21636, 2, 1, -1, 0, -7888, 24208, 2, 1, 0, 0,
  -6766, 30824, 1, 0, -1, 0, -5163, -8379, 1, 1, 0, 0, 4987, -16675, 2, -1, 1, 0, 4036, -12831, 2, 0, 2, 0, 3994,
  -10445, 4, 0, 0, 0, 3861, -11650, 2, 0, -3, 0, 3665, 14403, 0, 1, -2, 0, -2689, -7003, 2, 0, -1, 2, -2602, 0, 2, -1,
  -2, 0, 2390, 10056, 1, 0, 1, 0, -2348, 6322, 2, -2, 0, 0, 2236, -9884, 0, 1, 2, 0, -2120, 5751, 0, 2, 0, 0, -2069, 0,
  2, -2, -1, 0, 2048, -4950, 2, 0, 1, -2, -1773, 4130, 2, 0, 0, 2, -1595, 0, 4, -1, -1, 0, 1215, -3958, 0, 0, 2, 2,
  -1110, 0, 3, 0, -1, 0, -892, 3258, 2, 1, 1, 0, -810, 2616, 4, -1, -2, 0, 759, -1897, 0, 2, -1, 0, -713, -2117, 2, 2,
  -1, 0, -700, 2354, 2, 1, -2, 0, 691, 0, 2, -1, 0, -2, 596, 0, 4, 0, 1, 0, 549, -1423, 0, 0, 4, 0, 537, -1117, 4, -1,
  0, 0, 520, -1571, 1, 0, -2, 0, -487, -1739, 2, 1, 0, -2, -399, 0, 0, 0, 2, -2, -381, -4421, 1, 1, 1, 0, 351, 0, 3, 0,
  -2, 0, -340, 0, 4, 0, -3, 0, 330, 0, 2, -1, 2, 0, 327, 0, 0, 2, 1, 0, -323, 1165, 1, 1, -1, 0, 299, 0, 2, 0, 3, 0,
  294, 0, 2, 0, -1, -2, 0, 8752,
]
const MOON_LATITUDE = [
  0, 0, 0, 1, 5128122, 0, 0, 1, 1, 280602, 0, 0, 1, -1, 277693, 2, 0, 0, -1, 173237, 2, 0, -1, 1, 55413, 2, 0, -1, -1,
  46271, 2, 0, 0, 1, 32573, 0, 0, 2, 1, 17198, 2, 0, 1, -1, 9266, 0, 0, 2, -1, 8822, 2, -1, 0, -1, 8216, 2, 0, -2, -1,
  4324, 2, 0, 1, 1, 4200, 2, 1, 0, -1, -3359, 2, -1, -1, 1, 2463, 2, -1, 0, 1, 2211, 2, -1, -1, -1, 2065, 0, 1, -1, -1,
  -1870, 4, 0, -1, -1, 1828, 0, 1, 0, 1, -1794, 0, 0, 0, 3, -1749, 0, 1, -1, 1, -1565, 1, 0, 0, 1, -1491, 0, 1, 1, 1,
  -1475, 0, 1, 1, -1, -1410, 0, 1, 0, -1, -1344, 1, 0, 0, -1, -1335, 0, 0, 3, 1, 1107, 4, 0, 0, -1, 1021, 4, 0, -1, 1,
  833, 0, 0, 1, -3, 777, 4, 0, -2, 1, 671, 2, 0, 0, -3, 607, 2, 0, 2, -1, 596, 2, -1, 1, -1, 491, 2, 0, -2, 1, -451, 0,
  0, 3, -1, 439, 2, 0, 2, 1, 422, 2, 0, -3, -1, 421, 2, 1, -1, 1, -366, 2, 1, 0, 1, -351, 4, 0, 0, 1, 331, 2, -1, 1, 1,
  315, 2, -2, 0, -1, 302, 0, 0, 1, 3, -283, 2, 1, 1, -1, -229, 1, 1, 0, -1, 223, 1, 1, 0, 1, 223, 0, 1, -2, -1, -220, 2,
  1, -1, -1, -220, 1, 0, 1, 1, -185, 2, -1, -2, -1, 181, 0, 1, 2, 1, -177, 4, 0, -2, -1, 176, 4, -1, -1, -1, 166, 1, 0,
  1, -1, -164, 4, 0, 1, -1, 132, 1, 0, -1, -1, -119, 4, -1, 0, -1, 115, 2, -2, 0, 1, 107,
]

function moonEcliptic(T: number): EclipticPlace {
  const meanLongitude = polynomial(
    T,
    218.3164477,
    481267.88123421,
    -0.0015786,
    1 / 538841,
    -1 / 65194000 + EQUINOX_DRIFT,
  )
  const L = meanLongitude * RAD
  const D = polynomial(T, 297.8501921, 445267.1114034, -0.0018819, 1 / 545868, -1 / 113065000) * RAD
  const M = polynomial(T, 357.5291092, 35999.0502909, -0.0001536, 1 / 24490000) * RAD
  const N = polynomial(T, 134.9633964, 477198.8675055, 0.0087414, 1 / 69699, -1 / 14712000) * RAD
  const F = polynomial(T, 93.272095, 483202.0175233, -0.0036539, -1 / 3526000, 1 / 863310000) * RAD
  // Terms with the Sun's anomaly shrink as the Earth's orbit grows rounder.
  const roundness = [1, 1 - 0.002516 * T - 0.0000074 * T * T]
  roundness.push(roundness[1] ** 2)
  const venus = (119.75 + 131.849 * T) * RAD
  const jupiter = (53.09 + 479264.29 * T) * RAD
  const flattening = (313.45 + 481266.484 * T) * RAD

  let longitude = 3958 * Math.sin(venus) + 1962 * Math.sin(L - F) + 318 * Math.sin(jupiter)
  let distance = 0
  const A = MOON_LONGITUDE_DISTANCE
  for (let i = 0; i < A.length; i += 6) {
    const angle = A[i] * D + A[i + 1] * M + A[i + 2] * N + A[i + 3] * F
    const factor = roundness[Math.abs(A[i + 1])]
    longitude += A[i + 4] * factor * Math.sin(angle)
    distance += A[i + 5] * factor * Math.cos(angle)
  }
  let latitude =
    -2235 * Math.sin(L) +
    382 * Math.sin(flattening) +
    175 * (Math.sin(venus - F) + Math.sin(venus + F)) +
    127 * Math.sin(L - N) -
    115 * Math.sin(L + N)
  const B = MOON_LATITUDE
  for (let i = 0; i < B.length; i += 5) {
    const angle = B[i] * D + B[i + 1] * M + B[i + 2] * N + B[i + 3] * F
    latitude += B[i + 4] * roundness[Math.abs(B[i + 1])] * Math.sin(angle)
  }
  return {
    longitude: meanLongitude + longitude / 1e6,
    latitude: latitude / 1e6,
    distanceKm: 385000.56 + distance / 1000,
  }
}

/** A point fixed among the stars: a catalogue place for J2000 (`BrightStar` is one). */
export interface FixedStar {
  rightAscension: number
  declination: number
  /** Arcseconds a year along the sky. */
  properMotionRa?: number
  properMotionDec?: number
}

export type SkyBody = 'sun' | 'moon' | FixedStar

/** Turns J2000 catalogue places into the ecliptic of one date (Meeus eq. 21.5-21.7). */
function starEcliptic(T: number): (star: FixedStar) => EclipticPlace {
  const sinE0 = Math.sin(84381.448 * ARCSECOND)
  const cosE0 = Math.cos(84381.448 * ARCSECOND)
  const eta = polynomial(T, 0, 47.0029, -0.03302, 0.00006) * ARCSECOND
  const node = 174.876384 * RAD + polynomial(T, 0, -869.8089, 0.03536) * ARCSECOND
  // Simon et al. 1994: Meeus' own cubic loses 0.1° by 4500 BC.
  const precession = polynomial(T, 0, 5028.82, 1.112022, 0.0000773, EQUINOX_DRIFT * 3600) * ARCSECOND
  const years = T * 100
  return (star) => {
    const ra = star.rightAscension * RAD
    const dec = star.declination * RAD
    const alongRa = (star.properMotionRa ?? 0) * years * ARCSECOND
    const alongDec = (star.properMotionDec ?? 0) * years * ARCSECOND
    // Straight-line motion from the J2000 direction, in J2000 equatorial axes.
    const x = Math.cos(dec) * Math.cos(ra) - alongRa * Math.sin(ra) - alongDec * Math.sin(dec) * Math.cos(ra)
    const y = Math.cos(dec) * Math.sin(ra) + alongRa * Math.cos(ra) - alongDec * Math.sin(dec) * Math.sin(ra)
    const z = Math.sin(dec) + alongDec * Math.cos(dec)
    const yEcliptic = y * cosE0 + z * sinE0
    const zEcliptic = z * cosE0 - y * sinE0
    const lon = Math.atan2(yEcliptic, x)
    const lat = Math.atan2(zEcliptic, Math.hypot(x, yEcliptic))
    const a = Math.cos(eta) * Math.cos(lat) * Math.sin(node - lon) - Math.sin(eta) * Math.sin(lat)
    const b = Math.cos(lat) * Math.cos(node - lon)
    const c = Math.cos(eta) * Math.sin(lat) + Math.sin(eta) * Math.cos(lat) * Math.sin(node - lon)
    return {
      longitude: (precession + node - Math.atan2(a, b)) / RAD,
      latitude: Math.asin(clampUnit(c)) / RAD,
      distanceKm: Infinity,
    }
  }
}

function eclipticPlace(body: SkyBody, T: number): EclipticPlace {
  return body === 'sun' ? sunEcliptic(T) : body === 'moon' ? moonEcliptic(T) : starEcliptic(T)(body)
}

// ---- The observer's sky ----

export interface SkyObserver {
  latitude: number
  /** East positive. */
  longitude: number
}

export interface SkyPoint {
  /** Degrees clockwise from true north. */
  bearing: number
  /** Degrees above the level horizon. */
  altitude: number
}

export interface BodyPlace {
  bearing: number
  /** True altitude of the centre from where the observer stands, without refraction. */
  altitude: number
  /** Altitude of the centre as seen, lifted by refraction. */
  apparentAltitude: number
  /** From the Earth's centre, equator and equinox of date. */
  declination: number
  rightAscension: number
  /** Angular radius of the disc; 0 for a star. */
  semidiameter: number
  /** From the Earth's centre; Infinity for a star. */
  distanceKm: number
}

/** Degrees the air lifts something at a true altitude (Saemundsson; 10 °C, 1010 hPa). */
export function refraction(altitude: number): number {
  // The formula turns back on itself below the ground, where the exact lift no longer matters.
  const h = Math.max(-1, altitude)
  return 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * RAD) / 60
}

/** Greenwich mean sidereal time, degrees (Meeus eq. 12.4). */
function siderealTime(jd: number): number {
  const days = jd - J2000
  const T = days / DAYS_PER_CENTURY
  return wrap360(280.46061837 + 360.98564736629 * days + 0.000387933 * T * T - (T * T * T) / 38710000)
}

/** Bearing and altitude of a point at an hour angle and declination (radians), from the Earth's centre. */
function horizontal(hourAngle: number, dec: number, sinLat: number, cosLat: number): SkyPoint {
  const altitude = Math.asin(clampUnit(sinLat * Math.sin(dec) + cosLat * Math.cos(dec) * Math.cos(hourAngle)))
  const bearing = Math.atan2(
    -Math.cos(dec) * Math.sin(hourAngle),
    Math.sin(dec) * cosLat - Math.cos(dec) * sinLat * Math.cos(hourAngle),
  )
  return { bearing: wrap360(bearing / RAD), altitude: altitude / RAD }
}

/** The altitude from the ground of something `ratio` Earth radii away (its sine is the horizontal parallax). */
const fromTheGround = (altitude: number, ratio: number) =>
  ratio === 0 ? altitude : Math.atan2(Math.sin(altitude * RAD) - ratio, Math.cos(altitude * RAD)) / RAD

interface SkyFrame {
  siderealTime: number
  sinLat: number
  cosLat: number
  sinObliquity: number
  cosObliquity: number
}

function skyFrame(jd: number, observer: SkyObserver, tilt = obliquity(jd) * RAD): SkyFrame {
  return {
    siderealTime: siderealTime(jd) + observer.longitude,
    sinLat: Math.sin(observer.latitude * RAD),
    cosLat: Math.cos(observer.latitude * RAD),
    sinObliquity: Math.sin(tilt),
    cosObliquity: Math.cos(tilt),
  }
}

function placeInFrame(place: EclipticPlace, frame: SkyFrame, disc: 'sun' | 'moon' | null): BodyPlace {
  const lon = place.longitude * RAD
  const lat = place.latitude * RAD
  const ra = Math.atan2(Math.sin(lon) * frame.cosObliquity - Math.tan(lat) * frame.sinObliquity, Math.cos(lon))
  const dec = Math.asin(
    clampUnit(Math.sin(lat) * frame.cosObliquity + Math.cos(lat) * frame.sinObliquity * Math.sin(lon)),
  )
  const geocentric = horizontal(frame.siderealTime * RAD - ra, dec, frame.sinLat, frame.cosLat)
  const ratio = EARTH_RADIUS_KM / place.distanceKm
  const altitude = fromTheGround(geocentric.altitude, ratio)
  // Overhead the Moon is an Earth radius nearer than on the horizon, and looks 2% bigger.
  const range = place.distanceKm * (1 - ratio * Math.sin(geocentric.altitude * RAD))
  const semidiameter =
    disc === 'sun' ? (SUN_SEMIDIAMETER * AU_KM) / range : disc === 'moon' ? Math.asin(MOON_RADIUS_KM / range) / RAD : 0
  return {
    bearing: geocentric.bearing,
    altitude,
    apparentAltitude: altitude + refraction(altitude),
    declination: dec / RAD,
    rightAscension: wrap360(ra / RAD),
    semidiameter,
    distanceKm: place.distanceKm,
  }
}

const discOf = (body: SkyBody) => (body === 'sun' || body === 'moon' ? body : null)

/** Where a body stands in an observer's sky at a Julian day (Universal Time). */
export function bodyPlace(body: SkyBody, jd: number, observer: SkyObserver): BodyPlace {
  return placeInFrame(eclipticPlace(body, centuries(jd)), skyFrame(jd, observer), discOf(body))
}

/** Places many stars for one instant: `const place = starPlacer(jd, observer); stars.map(place)`. */
export function starPlacer(jd: number, observer: SkyObserver): (star: FixedStar) => BodyPlace {
  const ofDate = starEcliptic(centuries(jd))
  const frame = skyFrame(jd, observer)
  return (star) => placeInFrame(ofDate(star), frame, null)
}

const TRACK_NODE_DAYS = 0.25

/**
 * A quick `bodyPlace` for one body over a day or two: the slow motion along the ecliptic is worked out every six
 * hours and read between by a cubic (within a millionth of a degree), and only the Earth's turn at each call.
 */
export function bodyTrack(
  body: SkyBody,
  startJd: number,
  endJd: number,
  observer: SkyObserver,
): (jd: number) => BodyPlace {
  const first = startJd - TRACK_NODE_DAYS
  const nodes: EclipticPlace[] = []
  for (let i = 0; i < Math.ceil((endJd - first) / TRACK_NODE_DAYS) + 2; i++)
    nodes.push(eclipticPlace(body, centuries(first + i * TRACK_NODE_DAYS)))
  const tilt = obliquity(startJd) * RAD
  return (jd) => {
    const x = (jd - first) / TRACK_NODE_DAYS
    const i = Math.max(1, Math.min(nodes.length - 3, Math.floor(x)))
    const t = x - i
    const weights = [
      (-t * (t - 1) * (t - 2)) / 6,
      ((t + 1) * (t - 1) * (t - 2)) / 2,
      (-(t + 1) * t * (t - 2)) / 2,
      ((t + 1) * t * (t - 1)) / 6,
    ]
    const at = nodes[i]
    const place = { longitude: 0, latitude: 0, distanceKm: 0 }
    weights.forEach((weight, k) => {
      const node = nodes[i - 1 + k]
      place.longitude += weight * wrap180(node.longitude - at.longitude)
      place.latitude += weight * node.latitude
      if (at.distanceKm !== Infinity) place.distanceKm += weight * node.distanceKm
    })
    place.longitude += at.longitude
    if (at.distanceKm === Infinity) place.distanceKm = Infinity
    return placeInFrame(place, skyFrame(jd, observer, tilt), discOf(body))
  }
}

/** A body's path as seen across a day from `startJd`. */
export function bodyPath(
  body: SkyBody,
  startJd: number,
  observer: SkyObserver,
  { days = 1, stepMinutes = 10 }: { days?: number; stepMinutes?: number } = {},
): (SkyPoint & { julianDay: number })[] {
  const track = bodyTrack(body, startJd, startJd + days, observer)
  const steps = Math.ceil((days * 1440) / stepMinutes)
  return Array.from({ length: steps + 1 }, (_, i) => {
    const jd = startJd + (days * i) / steps
    const place = track(jd)
    return { bearing: place.bearing, altitude: place.apparentAltitude, julianDay: jd }
  })
}

// ---- Paths that belong to a year rather than a day ----

/**
 * The path across the sky, as seen, of something at a fixed declination: one point for each step of the sky's
 * turn, from the north round by the east. The Sun at a solstice or an equinox, the Moon at a standstill (give
 * those the Moon's parallax), or a star.
 */
export function declinationPath(
  declination: number,
  latitude: number,
  {
    parallax = 0,
    stepDegrees = 1,
    refracted = true,
  }: { parallax?: number; stepDegrees?: number; refracted?: boolean } = {},
): SkyPoint[] {
  const dec = declination * RAD
  const sinLat = Math.sin(latitude * RAD)
  const cosLat = Math.cos(latitude * RAD)
  const ratio = Math.sin(parallax * RAD)
  const steps = Math.ceil(360 / stepDegrees)
  return Array.from({ length: steps + 1 }, (_, i) => {
    const point = horizontal((-180 + (360 * i) / steps) * RAD, dec, sinLat, cosLat)
    const altitude = fromTheGround(point.altitude, ratio)
    return { bearing: point.bearing, altitude: refracted ? altitude + refraction(altitude) : altitude }
  })
}

export type SkyArcId =
  | 'june-solstice'
  | 'equinox'
  | 'december-solstice'
  | 'major-north'
  | 'major-south'
  | 'minor-north'
  | 'minor-south'

export interface SkyArc {
  id: SkyArcId
  body: 'sun' | 'moon'
  declination: number
  /** To hand to `declinationPath`. */
  parallax: number
}

/**
 * The declinations a year's alignments are measured against: the Sun at the solstices and equinoxes, the Moon
 * at the furthest north and south it comes to at a major standstill and at a minor one. The standstill figures
 * are means; the Moon's orbit wobbles 0.15° either side of them.
 */
export function yearArcs(year: number): SkyArc[] {
  const tilt = obliquity(yearStart(year, 'gregorian') + 182)
  const sun = (id: SkyArcId, declination: number): SkyArc => ({ id, body: 'sun', declination, parallax: 0 })
  const moon = (id: SkyArcId, declination: number): SkyArc => ({
    id,
    body: 'moon',
    declination,
    parallax: MOON_MEAN_PARALLAX,
  })
  return [
    sun('june-solstice', tilt),
    sun('equinox', 0),
    sun('december-solstice', -tilt),
    moon('major-north', tilt + MOON_INCLINATION),
    moon('major-south', -tilt - MOON_INCLINATION),
    moon('minor-north', tilt - MOON_INCLINATION),
    moon('minor-south', -tilt + MOON_INCLINATION),
  ]
}

export interface Seasons {
  marchEquinox: number
  juneSolstice: number
  septemberEquinox: number
  decemberSolstice: number
}

/** The Julian days (Universal Time) of a year's equinoxes and solstices, within about a quarter of an hour today. */
export function seasons(year: number): Seasons {
  const start = yearStart(year, 'gregorian')
  const when = (longitude: number) => {
    let jd = start + 79 + (longitude / 360) * 365.2422
    for (let i = 0; i < 6; i++) jd += wrap180(longitude - sunEcliptic(centuries(jd)).longitude) / 0.98565
    return jd
  }
  return { marchEquinox: when(0), juneSolstice: when(90), septemberEquinox: when(180), decemberSolstice: when(270) }
}

export type StandstillKind = 'major' | 'minor'

export interface Standstill {
  kind: StandstillKind
  /** The middle of the standstill, when the Moon's orbit tilts most (major) or least (minor) to the equator. */
  julianDay: number
  /** The month's furthest north and south nearest the kind: the greatest of a major standstill, the least of a minor. */
  north: { julianDay: number; declination: number }
  south: { julianDay: number; declination: number }
}

/** How far either side of the middle of a standstill its extreme months are looked for. */
const STANDSTILL_REACH_DAYS = 210

/** The lunar standstill nearest the middle of a year; major and minor each come every 18.6 years. */
export function lunarStandstill(year: number, kind: StandstillKind): Standstill {
  const target = kind === 'major' ? 0 : 180
  let middle = yearStart(year, 'gregorian') + 182.5
  for (let i = 0; i < 4; i++) {
    const T = centuries(middle)
    const node = polynomial(T, 125.0445479, -1934.1362891, 0.0020754, 1 / 467441, -1 / 60616000)
    middle -= (wrap180(target - node) / 1934.1362891) * DAYS_PER_CENTURY
  }
  const tilt = obliquity(middle) * RAD
  const declinationAt = (jd: number) => {
    const { longitude, latitude } = moonEcliptic(centuries(jd))
    return (
      Math.asin(
        clampUnit(
          Math.sin(latitude * RAD) * Math.cos(tilt) +
            Math.cos(latitude * RAD) * Math.sin(tilt) * Math.sin(longitude * RAD),
        ),
      ) / RAD
    )
  }
  const step = 1
  const samples: number[] = []
  for (let day = -STANDSTILL_REACH_DAYS; day <= STANDSTILL_REACH_DAYS; day += step)
    samples.push(declinationAt(middle + day))
  const extreme = (side: 1 | -1) => {
    let best: { julianDay: number; declination: number } | null = null
    for (let i = 1; i < samples.length - 1; i++) {
      if (side * samples[i] < side * samples[i - 1] || side * samples[i] <= side * samples[i + 1]) continue
      // The month's turning point lies within a day of this sample: close in by thirds.
      let low = middle - STANDSTILL_REACH_DAYS + (i - 1) * step
      let high = low + 2 * step
      while (high - low > 1e-4) {
        const third = (high - low) / 3
        if (side * declinationAt(low + third) < side * declinationAt(high - third)) low += third
        else high -= third
      }
      const julianDay = (low + high) / 2
      const declination = declinationAt(julianDay)
      const further = best === null ? 0 : side * (declination - best.declination)
      if (best === null || (kind === 'major' ? further > 0 : further < 0)) best = { julianDay, declination }
    }
    return best!
  }
  return { kind, julianDay: middle, north: extreme(1), south: extreme(-1) }
}

// ---- Moon phase ----

export type LunarPhaseName =
  | 'New moon'
  | 'Waxing crescent'
  | 'First quarter'
  | 'Waxing gibbous'
  | 'Full moon'
  | 'Waning gibbous'
  | 'Last quarter'
  | 'Waning crescent'

export interface LunarPhase {
  /** Share of the disc lit, 0-1. */
  litFraction: number
  /** How far the Moon has drawn ahead of the Sun along the ecliptic: 0 new, 90 first quarter, 180 full, 270 last. */
  elongation: number
  waxing: boolean
  name: LunarPhaseName
}

const PHASES: readonly LunarPhaseName[] = [
  'New moon',
  'Waxing crescent',
  'First quarter',
  'Waxing gibbous',
  'Full moon',
  'Waning gibbous',
  'Last quarter',
  'Waning crescent',
]

export function lunarPhase(jd: number): LunarPhase {
  const T = centuries(jd)
  const sun = sunEcliptic(T)
  const moon = moonEcliptic(T)
  const elongation = wrap360(moon.longitude - sun.longitude)
  const separation = Math.acos(clampUnit(Math.cos(moon.latitude * RAD) * Math.cos(elongation * RAD)))
  const phaseAngle = Math.atan2(
    sun.distanceKm * Math.sin(separation),
    moon.distanceKm - sun.distanceKm * Math.cos(separation),
  )
  // A principal phase is named for about a day either side of its instant (the Moon gains 12.2° a day).
  const quarter = Math.round(elongation / 90)
  const near = Math.abs(elongation - quarter * 90) < 12.2
  return {
    litFraction: (1 + Math.cos(phaseAngle)) / 2,
    elongation,
    waxing: elongation < 180,
    name: near ? PHASES[(quarter % 4) * 2] : PHASES[Math.floor(elongation / 90) * 2 + 1],
  }
}

/** Which way the Moon's bright edge faces: degrees clockwise from straight up, as the observer sees it. */
export function brightLimbAngle(moon: SkyPoint, sun: SkyPoint): number {
  const turn = (sun.bearing - moon.bearing) * RAD
  const from = moon.altitude * RAD
  const to = sun.altitude * RAD
  return wrap360(
    Math.atan2(
      Math.sin(turn) * Math.cos(to),
      Math.sin(to) * Math.cos(from) - Math.cos(to) * Math.sin(from) * Math.cos(turn),
    ) / RAD,
  )
}

// ---- Rising and setting against a skyline ----

/**
 * Which part of the disc meets the skyline: `gleam` its top edge (first gleam at rising, last gleam at
 * setting), `half` its centre, `full` its bottom edge (the whole orb just clear of the ground).
 */
export type DiscLimb = 'gleam' | 'half' | 'full'
export const DISC_LIMBS: readonly DiscLimb[] = ['gleam', 'half', 'full']

export interface SkylineContact {
  julianDay: number
  bearing: number
  /** Altitude of the skyline there, where the limb is seen to touch it. */
  altitude: number
}

/** Null for a limb that never reaches the skyline, as when only the Sun's top edge shows. */
export type SkylineContacts = Record<DiscLimb, SkylineContact | null>

export interface RiseSet {
  /** Null when nothing rises in the day asked for: about once a month for the Moon. */
  rise: SkylineContacts | null
  set: SkylineContacts | null
  /** The top edge stays above the skyline, or below it, all day. */
  always: 'up' | 'down' | null
}

export interface RiseSetOptions {
  observer: SkyObserver
  /** Julian day the day starts: for a place's own day, its midnight, not Greenwich's. */
  start: number
  /** Length of the search; a rising or setting belongs to it by its gleam. */
  hours?: number
  /** Spacing of the search: a peak or notch the body passes in less time can be missed. */
  stepMinutes?: number
}

/** The rest of the disc clears the ground within this of the gleam, or not at all. */
const DISC_HOURS = 3

/**
 * When and where a body rises over and sets behind a skyline. `horizonAltitudeAt` gives the skyline's altitude
 * in degrees at any bearing (0-360), as the eye sees it; `() => 0` is a level sea horizon. Behind a jagged
 * skyline a body can come and go: the rising is its first appearance of the day on the eastern side, the setting
 * its last disappearance on the western side.
 */
export function riseSetAgainst(
  horizonAltitudeAt: (bearing: number) => number,
  body: SkyBody,
  { observer, start, hours = 24, stepMinutes = 2 }: RiseSetOptions,
): RiseSet {
  const step = stepMinutes / 1440
  const from = start - DISC_HOURS / 24
  const end = start + hours / 24
  const count = Math.ceil((end + DISC_HOURS / 24 - from) / step)
  const track = bodyTrack(body, from, from + count * step, observer)

  const look = (jd: number) => {
    const place = track(jd)
    const ground = horizonAltitudeAt(place.bearing)
    const above = (offset: number) => {
      const edge = place.altitude + offset * place.semidiameter
      return edge + refraction(edge) - ground
    }
    return { jd, bearing: place.bearing, ground, gleam: above(1), half: above(0), full: above(-1) }
  }
  const samples = Array.from({ length: count + 1 }, (_, i) => look(from + i * step))

  /** Every time a limb crosses the skyline upwards (or downwards), in order. */
  const crossings = (limb: DiscLimb, rising: boolean): SkylineContact[] => {
    const found: SkylineContact[] = []
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1][limb] > 0 === samples[i][limb] > 0 || samples[i][limb] > 0 !== rising) continue
      let low = samples[i - 1].jd
      let high = samples[i].jd
      for (let k = 0; k < 16; k++) {
        const middle = (low + high) / 2
        if (look(middle)[limb] > 0 === rising) high = middle
        else low = middle
      }
      const at = look((low + high) / 2)
      found.push({ julianDay: at.jd, bearing: at.bearing, altitude: at.ground })
    }
    return found
  }
  const inDay = (contact: SkylineContact) => contact.julianDay >= start && contact.julianDay < end
  const eastern = (contact: SkylineContact) => contact.bearing < 180

  const ups = crossings('gleam', true).filter(inDay)
  // Far north a body can climb out from behind a hill west of north: better that than no rising at all.
  const firstUp = ups.find(eastern) ?? ups[0]
  const downs = crossings('gleam', false).filter(inDay).reverse()
  const lastDown = downs.find((contact) => !eastern(contact)) ?? downs[0]

  const reach = DISC_HOURS / 24
  const rise = firstUp && {
    gleam: firstUp,
    half: null as SkylineContact | null,
    full: null as SkylineContact | null,
  }
  if (rise)
    for (const limb of ['half', 'full'] as const)
      rise[limb] =
        crossings(limb, true).find(
          ({ julianDay: jd }) => jd >= firstUp.julianDay - step && jd < firstUp.julianDay + reach,
        ) ?? null
  const set = lastDown && {
    gleam: lastDown,
    half: null as SkylineContact | null,
    full: null as SkylineContact | null,
  }
  if (set)
    for (const limb of ['half', 'full'] as const)
      set[limb] =
        crossings(limb, false)
          .reverse()
          .find(({ julianDay: jd }) => jd <= lastDown.julianDay + step && jd > lastDown.julianDay - reach) ?? null
  const day = samples.filter(({ jd }) => jd >= start && jd < end)
  const always = day.every(({ gleam }) => gleam > 0) ? 'up' : day.every(({ gleam }) => gleam <= 0) ? 'down' : null
  return { rise: rise ?? null, set: set ?? null, always }
}
