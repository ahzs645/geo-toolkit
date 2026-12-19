import { describe, expect, it } from 'vitest'
import { WMM_EPOCH, WMM_VALID_UNTIL, decimalYear, magneticDeclination, magneticField } from './geomagnetism'

/**
 * NCEI's published WMM2025 test values (WMM2025_TEST_VALUES.txt, the table of the WMM2025 report, from
 * https://www.ncei.noaa.gov/products/world-magnetic-model): decimal year, height above the WGS84 ellipsoid (km),
 * geodetic latitude and longitude (degrees), X, Y, Z, H, F (nT), inclination and declination (degrees).
 */
const REPORT_VALUES: ReadonlyArray<readonly number[]> = [
  [2025.0, 0.0, 80.0, 0.0, 6521.6, 145.9, 54791.5, 6523.2, 55178.5, 83.21, 1.28],
  [2025.0, 0.0, 0.0, 120.0, 39677.8, -109.6, -10580.2, 39677.9, 41064.3, -14.93, -0.16],
  [2025.0, 0.0, -80.0, 240.0, 6117.5, 15751.9, -52022.5, 16898.1, 54698.2, -72.0, 68.78],
  [2025.0, 100.0, 80.0, 0.0, 6216.0, 92.4, 52598.8, 6216.7, 52964.9, 83.26, 0.85],
  [2025.0, 100.0, 0.0, 120.0, 37688.6, -96.2, -10152.1, 37688.7, 39032.1, -15.08, -0.15],
  [2025.0, 100.0, -80.0, 240.0, 5907.6, 14780.3, -49540.7, 15917.1, 52035.0, -72.19, 68.21],
  [2027.5, 0.0, 80.0, 0.0, 6500.8, 294.5, 54869.4, 6507.5, 55253.9, 83.24, 2.59],
  [2027.5, 0.0, 0.0, 120.0, 39701.6, -167.4, -10381.8, 39702.0, 41036.9, -14.65, -0.24],
  [2027.5, 0.0, -80.0, 240.0, 6200.7, 15730.3, -51783.7, 16908.3, 54474.2, -71.92, 68.49],
  [2027.5, 100.0, 80.0, 0.0, 6196.7, 233.8, 52670.5, 6201.1, 53034.3, 83.29, 2.16],
  [2027.5, 100.0, 0.0, 120.0, 37711.5, -148.7, -9969.8, 37711.8, 39007.4, -14.81, -0.23],
  [2027.5, 100.0, -80.0, 240.0, 5984.0, 14760.1, -49317.7, 15927.0, 51825.7, -72.1, 67.93],
]

/**
 * Every fifth row of the higher-precision WMM2025_TestValues.txt shipped in NCEI's WMM2025COF.zip: decimal year,
 * height (km), latitude, longitude, declination, inclination (degrees, to 0.01) and F (nT, to 1e-6).
 */
const PACKAGE_VALUES: ReadonlyArray<readonly number[]> = [
  [2025, 28, 89, -121, -99.77, 88.47, 56214.419888],
  [2025, 39, -59, -8, -15.75, -58.55, 28589.818346],
  [2025.5, 6, -36, -137, 20.28, -52.11, 41280.516301],
  [2025.5, 8, -66, 17, -33.14, -59.55, 35822.382382],
  [2026, 74, -57, 3, -22.51, -58.65, 27606.226129],
  [2026, 62, -14, 99, -1.43, -44.7, 47058.03012],
  [2026.5, 14, 0, 80, -3.1, -17.15, 41327.424134],
  [2026.5, 12, 33, -145, 11.96, 52.51, 40536.110231],
  [2027, 37, -66, -5, -17.22, -59.04, 33360.029814],
  [2027, 44, -43, -111, 24.31, -52.57, 36957.295441],
  [2027.5, 8, 62, 53, 19.39, 76.67, 56368.814385],
  [2027.5, 73, -72, 95, -102.64, -76.49, 56974.931751],
  [2028, 49, 20, 167, 5.1, 26.82, 33898.298187],
  [2028, 75, 79, 125, -18.59, 87.42, 57366.902212],
  [2028.5, 28, 54, -120, 15.43, 73.74, 54578.03765],
  [2028.5, 72, -62, 65, -67.87, -68.5, 47576.992646],
  [2029, 95, -60, -59, 8.58, -55.17, 31687.013474],
  [2029, 38, -76, 49, -64.28, -67.36, 47836.837024],
  [2029.5, 31, 13, -132, 9.04, 31.41, 32978.312476],
  [2029.5, 66, -21, 32, -14.63, -56.68, 29312.444941],
]

describe('magneticField', () => {
  it('matches the WMM2025 report test values', () => {
    for (const [year, height, lat, lng, x, y, z, h, f, inclination, declination] of REPORT_VALUES) {
      const field = magneticField(lat, lng, { decimalYear: year }, height)
      expect(Math.abs(field.declination - declination)).toBeLessThanOrEqual(0.01)
      expect(Math.abs(field.inclination - inclination)).toBeLessThanOrEqual(0.01)
      for (const [actual, expected] of [
        [field.north, x],
        [field.east, y],
        [field.down, z],
        [field.horizontalIntensity, h],
        [field.totalIntensity, f],
      ]) {
        expect(Math.abs(actual - expected)).toBeLessThanOrEqual(0.1)
      }
    }
  })

  it('matches the coefficient package test values across the validity period', () => {
    for (const [year, height, lat, lng, declination, inclination, f] of PACKAGE_VALUES) {
      const field = magneticField(lat, lng, { decimalYear: year }, height)
      expect(Math.abs(field.declination - declination)).toBeLessThanOrEqual(0.005 + 1e-9)
      expect(Math.abs(field.inclination - inclination)).toBeLessThanOrEqual(0.005 + 1e-9)
      expect(Math.abs(field.totalIntensity - f)).toBeLessThan(0.01)
    }
  })

  it('takes a Date as well as a decimal year', () => {
    const date = new Date(Date.UTC(2027, 0, 1))
    expect(decimalYear(date)).toBe(2027)
    expect(magneticField(0, 120, date)).toEqual(magneticField(0, 120, { decimalYear: 2027 }))
    expect(decimalYear(new Date(Date.UTC(2026, 6, 2, 12)))).toBeCloseTo(2026.5, 3)
  })

  it('gives Prince George, BC, a declination of about 16° east in 2026', () => {
    const declination = magneticDeclination(53.92, -122.75, new Date(Date.UTC(2026, 5, 1)))
    expect(declination).toBeGreaterThan(15)
    expect(declination).toBeLessThan(17)
  })

  it('stays finite at the geographic poles', () => {
    for (const lat of [90, -90]) {
      const field = magneticField(lat, 0, { decimalYear: 2026 })
      expect(Object.values(field).every(Number.isFinite)).toBe(true)
    }
  })

  it('rejects coordinates that are not numbers', () => {
    expect(() => magneticField(Number.NaN, 0, { decimalYear: 2026 })).toThrow(RangeError)
    expect(() => magneticField(0, 0, new Date(Number.NaN))).toThrow(RangeError)
    // Epoch milliseconds are not a decimal year: refused rather than evaluated a trillion years out.
    expect(() => magneticField(0, 0, Date.UTC(2026, 5, 1) as never)).toThrow(TypeError)
  })

  it('states its validity period', () => {
    expect(WMM_EPOCH).toBe(2025)
    expect(WMM_VALID_UNTIL).toBe(2030)
  })
})
