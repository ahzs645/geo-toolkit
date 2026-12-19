/**
 * Bearings relative to true or magnetic north, and how to write them. Angles are degrees clockwise from north.
 * Declination is east of true north positive (as `magneticDeclination` returns it), so a compass needle in a
 * place with 16° east declination points 16° east of true north and a magnetic bearing is 16° smaller than the
 * true one. For the initial bearing between two points see `bearingDegrees` in `/eye-level`.
 */

/** Which north a bearing is measured from. */
export type BearingReference = 'true' | 'magnetic'

/** A bearing folded into 0 ≤ x < 360. Non-finite input stays NaN. */
export function normalizeBearing(degrees: number): number {
  if (!Number.isFinite(degrees)) return Number.NaN
  const folded = degrees % 360
  const positive = folded < 0 ? folded + 360 : folded
  // -1e-14 % 360 + 360 rounds to 360 itself; fold that back to north.
  return positive >= 360 ? 0 : positive + 0
}

/** The magnetic bearing for a true bearing: true − declination. */
export function trueToMagnetic(trueBearing: number, declination: number): number {
  return normalizeBearing(trueBearing - declination)
}

/** The true bearing for a magnetic (compass) bearing: magnetic + declination. */
export function magneticToTrue(magneticBearing: number, declination: number): number {
  return normalizeBearing(magneticBearing + declination)
}

/** A true bearing expressed in the chosen reference. */
export function bearingInReference(trueBearing: number, reference: BearingReference, declination: number): number {
  return reference === 'magnetic' ? trueToMagnetic(trueBearing, declination) : normalizeBearing(trueBearing)
}

const CARDINALS_16 = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
]

/** The nearest compass point on a 4-, 8- or 16-point rose (16 by default): 47° is "NE", 100° on four points "E". */
export function cardinalDirection(degrees: number, points: 4 | 8 | 16 = 16): string {
  const bearing = normalizeBearing(degrees)
  if (Number.isNaN(bearing)) return ''
  const sector = Math.round((bearing / 360) * points) % points
  return CARDINALS_16[sector * (16 / points)]
}

export interface FormatBearingOptions {
  /** Which north the bearing is measured from; written as "T" or "M" after the degrees. Default `'true'`. */
  reference?: BearingReference
  /** Degrees ("047° T"), a compass point ("NE") or both ("047° T (NE)"). Default `'degrees'`. */
  style?: 'degrees' | 'cardinal' | 'both'
  /** Points on the rose for the compass point. Default 16. */
  points?: 4 | 8 | 16
}

/**
 * A bearing for display: three whole degrees and the reference ("047° T", "359° M"), a compass point ("NE") or
 * both ("047° M (NE)"). The bearing is written as given; convert it first with `bearingInReference`.
 * Non-finite input gives an empty string.
 */
export function formatBearing(degrees: number, options: FormatBearingOptions = {}): string {
  const { reference = 'true', style = 'degrees', points = 16 } = options
  const bearing = normalizeBearing(degrees)
  if (Number.isNaN(bearing)) return ''
  const whole = Math.round(bearing) % 360
  const text = `${String(whole).padStart(3, '0')}° ${reference === 'magnetic' ? 'M' : 'T'}`
  if (style === 'degrees') return text
  const cardinal = cardinalDirection(bearing, points)
  return style === 'cardinal' ? cardinal : `${text} (${cardinal})`
}
