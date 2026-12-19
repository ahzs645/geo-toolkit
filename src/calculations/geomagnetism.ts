/**
 * The Earth's main magnetic field from the World Magnetic Model 2025 (WMM2025), for magnetic declination
 * (the angle from true north to magnetic north) and the full field at a place, height and date.
 *
 * Model: WMM2025, produced by NOAA's National Centers for Environmental Information (NCEI) and the British
 * Geological Survey for the US National Geospatial-Intelligence Agency and the UK Defence Geographic Centre.
 * Coefficients: the official `WMM.COF` (header `2025.0 WMM-2025 11/13/2024`), degree and order 12, epoch
 * 2025.0, valid 2025.0 to 2030.0, downloaded from https://www.ncei.noaa.gov/products/world-magnetic-model
 * (WMM2025COF.zip). The model is a work of the US Government and in the public domain.
 *
 * Method: the standard spherical-harmonic synthesis of the WMM2025 technical report (Chulliat et al., 2025,
 * section 1.2): geodetic to geocentric coordinates on WGS84, Gauss coefficients moved to the date by their
 * secular variation, Schmidt semi-normalised associated Legendre functions, and the geocentric field rotated
 * back to the ellipsoid. Checked against NCEI's published WMM2025 test values.
 *
 * Pure maths with no DOM or Node API. Outside 2025.0 to 2030.0 the result is extrapolated and loses accuracy;
 * compare `decimalYear(date)` with `WMM_EPOCH` and `WMM_VALID_UNTIL` to warn. Near the magnetic poles the
 * declination changes quickly over short distances and a compass is unreliable.
 */

/** The model's epoch, as a decimal year. */
export const WMM_EPOCH = 2025.0
/** The end of the model's validity, as a decimal year; a newer model replaces it then. */
export const WMM_VALID_UNTIL = 2030.0

/** The field at a point: angles in degrees, intensities in nanotesla (nT). */
export interface MagneticField {
  /** Declination (D): east of true north positive. */
  declination: number
  /** Inclination (I), or dip: below the horizontal positive. */
  inclination: number
  /** Total intensity (F). */
  totalIntensity: number
  /** Horizontal intensity (H). */
  horizontalIntensity: number
  /** Northward component (X). */
  north: number
  /** Eastward component (Y). */
  east: number
  /** Downward component (Z). */
  down: number
}

const MAX_DEGREE = 12
/** Geomagnetic reference radius, km. */
const REFERENCE_RADIUS_KM = 6371.2
/** WGS84 semi-major axis, km, and flattening. */
const WGS84_A_KM = 6378.137
const WGS84_F = 1 / 298.257223563
const WGS84_E2 = WGS84_F * (2 - WGS84_F)
const RAD = Math.PI / 180

/**
 * WMM2025 coefficients as published in `WMM.COF`: degree n, order m, g and h (nT) at the epoch, and their
 * secular variation g-dot and h-dot (nT per year).
 */
const WMM2025_COEFFICIENTS: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
  [1, 0, -29351.8, 0.0, 12.0, 0.0],
  [1, 1, -1410.8, 4545.4, 9.7, -21.5],
  [2, 0, -2556.6, 0.0, -11.6, 0.0],
  [2, 1, 2951.1, -3133.6, -5.2, -27.7],
  [2, 2, 1649.3, -815.1, -8.0, -12.1],
  [3, 0, 1361.0, 0.0, -1.3, 0.0],
  [3, 1, -2404.1, -56.6, -4.2, 4.0],
  [3, 2, 1243.8, 237.5, 0.4, -0.3],
  [3, 3, 453.6, -549.5, -15.6, -4.1],
  [4, 0, 895.0, 0.0, -1.6, 0.0],
  [4, 1, 799.5, 278.6, -2.4, -1.1],
  [4, 2, 55.7, -133.9, -6.0, 4.1],
  [4, 3, -281.1, 212.0, 5.6, 1.6],
  [4, 4, 12.1, -375.6, -7.0, -4.4],
  [5, 0, -233.2, 0.0, 0.6, 0.0],
  [5, 1, 368.9, 45.4, 1.4, -0.5],
  [5, 2, 187.2, 220.2, 0.0, 2.2],
  [5, 3, -138.7, -122.9, 0.6, 0.4],
  [5, 4, -142.0, 43.0, 2.2, 1.7],
  [5, 5, 20.9, 106.1, 0.9, 1.9],
  [6, 0, 64.4, 0.0, -0.2, 0.0],
  [6, 1, 63.8, -18.4, -0.4, 0.3],
  [6, 2, 76.9, 16.8, 0.9, -1.6],
  [6, 3, -115.7, 48.8, 1.2, -0.4],
  [6, 4, -40.9, -59.8, -0.9, 0.9],
  [6, 5, 14.9, 10.9, 0.3, 0.7],
  [6, 6, -60.7, 72.7, 0.9, 0.9],
  [7, 0, 79.5, 0.0, 0, 0.0],
  [7, 1, -77.0, -48.9, -0.1, 0.6],
  [7, 2, -8.8, -14.4, -0.1, 0.5],
  [7, 3, 59.3, -1.0, 0.5, -0.8],
  [7, 4, 15.8, 23.4, -0.1, 0.0],
  [7, 5, 2.5, -7.4, -0.8, -1.0],
  [7, 6, -11.1, -25.1, -0.8, 0.6],
  [7, 7, 14.2, -2.3, 0.8, -0.2],
  [8, 0, 23.2, 0.0, -0.1, 0.0],
  [8, 1, 10.8, 7.1, 0.2, -0.2],
  [8, 2, -17.5, -12.6, 0.0, 0.5],
  [8, 3, 2.0, 11.4, 0.5, -0.4],
  [8, 4, -21.7, -9.7, -0.1, 0.4],
  [8, 5, 16.9, 12.7, 0.3, -0.5],
  [8, 6, 15.0, 0.7, 0.2, -0.6],
  [8, 7, -16.8, -5.2, 0, 0.3],
  [8, 8, 0.9, 3.9, 0.2, 0.2],
  [9, 0, 4.6, 0.0, 0, 0.0],
  [9, 1, 7.8, -24.8, -0.1, -0.3],
  [9, 2, 3.0, 12.2, 0.1, 0.3],
  [9, 3, -0.2, 8.3, 0.3, -0.3],
  [9, 4, -2.5, -3.3, -0.3, 0.3],
  [9, 5, -13.1, -5.2, 0.0, 0.2],
  [9, 6, 2.4, 7.2, 0.3, -0.1],
  [9, 7, 8.6, -0.6, -0.1, -0.2],
  [9, 8, -8.7, 0.8, 0.1, 0.4],
  [9, 9, -12.9, 10.0, -0.1, 0.1],
  [10, 0, -1.3, 0.0, 0.1, 0.0],
  [10, 1, -6.4, 3.3, 0.0, 0.0],
  [10, 2, 0.2, 0.0, 0.1, -0.0],
  [10, 3, 2.0, 2.4, 0.1, -0.2],
  [10, 4, -1.0, 5.3, 0, 0.1],
  [10, 5, -0.6, -9.1, -0.3, -0.1],
  [10, 6, -0.9, 0.4, 0.0, 0.1],
  [10, 7, 1.5, -4.2, -0.1, 0.0],
  [10, 8, 0.9, -3.8, -0.1, -0.1],
  [10, 9, -2.7, 0.9, 0, 0.2],
  [10, 10, -3.9, -9.1, 0, -0.0],
  [11, 0, 2.9, 0.0, 0.0, 0.0],
  [11, 1, -1.5, 0.0, 0, -0.0],
  [11, 2, -2.5, 2.9, 0.0, 0.1],
  [11, 3, 2.4, -0.6, 0.0, -0.0],
  [11, 4, -0.6, 0.2, 0.0, 0.1],
  [11, 5, -0.1, 0.5, -0.1, -0.0],
  [11, 6, -0.6, -0.3, 0.0, -0.0],
  [11, 7, -0.1, -1.2, 0, 0.1],
  [11, 8, 1.1, -1.7, -0.1, -0.0],
  [11, 9, -1.0, -2.9, -0.1, 0.0],
  [11, 10, -0.2, -1.8, -0.1, 0.0],
  [11, 11, 2.6, -2.3, -0.1, 0.0],
  [12, 0, -2.0, 0.0, 0.0, 0.0],
  [12, 1, -0.2, -1.3, 0.0, -0.0],
  [12, 2, 0.3, 0.7, 0, 0.0],
  [12, 3, 1.2, 1.0, 0, -0.1],
  [12, 4, -1.3, -1.4, 0, 0.1],
  [12, 5, 0.6, 0, 0, -0.0],
  [12, 6, 0.6, 0.6, 0.1, -0.0],
  [12, 7, 0.5, -0.1, 0, -0.0],
  [12, 8, -0.1, 0.8, 0.0, 0.0],
  [12, 9, -0.4, 0.1, 0.0, -0.0],
  [12, 10, -0.2, -1.0, -0.1, -0.0],
  [12, 11, -1.3, 0.1, 0, 0.0],
  [12, 12, -0.7, 0.2, -0.1, -0.1],
]

const index = (n: number, m: number) => (n * (n + 1)) / 2 + m
const SIZE = index(MAX_DEGREE, MAX_DEGREE) + 1
const G = new Float64Array(SIZE)
const H = new Float64Array(SIZE)
const G_DOT = new Float64Array(SIZE)
const H_DOT = new Float64Array(SIZE)
for (const [n, m, g, h, gDot, hDot] of WMM2025_COEFFICIENTS) {
  const i = index(n, m)
  G[i] = g
  H[i] = h
  G_DOT[i] = gDot
  H_DOT[i] = hDot
}

/** When to evaluate the model: an instant, or a decimal year on the model's own scale (2025.5). */
export type MagneticDate = Date | { decimalYear: number }

/** A date as a decimal year in UTC (2025-07-02T12:00Z is about 2025.5), the time scale the model uses. */
export function decimalYear(date: Date): number {
  const year = date.getUTCFullYear()
  const start = Date.UTC(year, 0, 1)
  return year + (date.getTime() - start) / (Date.UTC(year + 1, 0, 1) - start)
}

/**
 * The main field at a place. `lat` and `lng` are geodetic WGS84 degrees, `altitudeKm` the height above the
 * WGS84 ellipsoid in kilometres (0 by default; the difference from sea level is negligible for declination).
 * `date` is an instant, or `{ decimalYear }` for the model's own time scale. A bare number is refused: epoch
 * milliseconds read as a decimal year put the model a trillion years out and give a confident wrong answer.
 */
export function magneticField(lat: number, lng: number, date: MagneticDate, altitudeKm = 0): MagneticField {
  if (![lat, lng, altitudeKm].every(Number.isFinite)) throw new RangeError('magneticField needs finite coordinates')
  const t = date instanceof Date ? decimalYear(date) : date?.decimalYear
  if (typeof t !== 'number') throw new TypeError('magneticField needs a Date or { decimalYear }')
  if (!Number.isFinite(t)) throw new RangeError('magneticField needs a valid date')
  const dt = t - WMM_EPOCH

  // Geodetic to geocentric spherical coordinates. The poles themselves are nudged off so the east component,
  // divided by cos(latitude), stays finite; declination is undefined there anyway.
  const phi = Math.max(-89.999999, Math.min(89.999999, lat)) * RAD
  const lambda = lng * RAD
  const sinPhi = Math.sin(phi)
  const cosPhi = Math.cos(phi)
  const rc = WGS84_A_KM / Math.sqrt(1 - WGS84_E2 * sinPhi * sinPhi)
  const p = (rc + altitudeKm) * cosPhi
  const z = (rc * (1 - WGS84_E2) + altitudeKm) * sinPhi
  const r = Math.hypot(p, z)
  const phiC = Math.asin(z / r)

  // Schmidt semi-normalised P(n, m) and dP/d(theta) of cos(theta), theta the geocentric colatitude.
  const cosTheta = Math.sin(phiC)
  const sinTheta = Math.cos(phiC)
  const P = new Float64Array(SIZE)
  const dP = new Float64Array(SIZE)
  P[0] = 1
  for (let n = 1; n <= MAX_DEGREE; n++) {
    for (let m = 0; m <= n; m++) {
      const i = index(n, m)
      if (n === m) {
        const k = n === 1 ? 1 : Math.sqrt((2 * n - 1) / (2 * n))
        const prev = index(n - 1, n - 1)
        P[i] = k * sinTheta * P[prev]
        dP[i] = k * (cosTheta * P[prev] + sinTheta * dP[prev])
      } else {
        const a = index(n - 1, m)
        const k = Math.sqrt(n * n - m * m)
        // P(n - 2, m) only exists from n = m + 2; below that its weight is zero.
        const back = n - 2 >= m ? Math.sqrt((n - 1) * (n - 1) - m * m) : 0
        const b = back ? index(n - 2, m) : 0
        P[i] = ((2 * n - 1) * cosTheta * P[a] - back * P[b]) / k
        dP[i] = ((2 * n - 1) * (cosTheta * dP[a] - sinTheta * P[a]) - back * dP[b]) / k
      }
    }
  }

  // Field components in geocentric north, east and down.
  let xC = 0
  let yC = 0
  let zC = 0
  const ratio = REFERENCE_RADIUS_KM / r
  let scale = ratio * ratio
  for (let n = 1; n <= MAX_DEGREE; n++) {
    scale *= ratio
    for (let m = 0; m <= n; m++) {
      const i = index(n, m)
      const g = G[i] + dt * G_DOT[i]
      const h = H[i] + dt * H_DOT[i]
      const cosM = Math.cos(m * lambda)
      const sinM = Math.sin(m * lambda)
      const term = g * cosM + h * sinM
      xC += scale * term * dP[i]
      yC += scale * m * (g * sinM - h * cosM) * P[i]
      zC -= scale * (n + 1) * term * P[i]
    }
  }
  yC /= sinTheta

  // Rotate from the geocentric to the ellipsoidal (geodetic) frame.
  const tilt = phiC - phi
  const north = xC * Math.cos(tilt) - zC * Math.sin(tilt)
  const east = yC
  const down = xC * Math.sin(tilt) + zC * Math.cos(tilt)
  const horizontalIntensity = Math.hypot(north, east)
  return {
    declination: Math.atan2(east, north) / RAD,
    inclination: Math.atan2(down, horizontalIntensity) / RAD,
    totalIntensity: Math.hypot(horizontalIntensity, down),
    horizontalIntensity,
    north,
    east,
    down,
  }
}

/** Magnetic declination in degrees, east of true north positive: magnetic bearing = true bearing − declination. */
export function magneticDeclination(lat: number, lng: number, date: MagneticDate, altitudeKm = 0): number {
  return magneticField(lat, lng, date, altitudeKm).declination
}
