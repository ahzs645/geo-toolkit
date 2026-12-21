/**
 * Travel-time estimates for routes on foot and on skis by the Munter method, the time-planning rule published
 * by the Swiss mountain guide Werner Munter and reproduced in avalanche-course and ski-touring guide material
 * (for example AIARE's field book): time in hours = (horizontal km + vertical units) /
 * rate, where every 100 m of climbing counts as one unit (one kilometre's worth) and every 200 m of descent as
 * one unit. Rates are in units per hour: about 4 on foot or skinning uphill, 10 descending on skis, 2 off trail
 * or in difficult terrain. A rate measured on one's own trips (`calibrateMunterRate`) replaces the table.
 * Written from the published rule; no code from any other application.
 *
 * Pure maths: estimates for planning, not including breaks, route finding or conditions.
 */

/** How a leg is travelled; each has its own Munter rate. */
export type TravelActivity = 'hike' | 'ski-tour' | 'ski-descent' | 'snowshoe' | 'difficult'

/**
 * Munter rates in units per hour (one unit = 1 km horizontally, 100 m up or 200 m down). The published rule
 * gives 4 on foot and skinning uphill, 10 for descending on skis and 2 for bushwhacking or difficult terrain;
 * it gives no separate snowshoe rate, so snowshoeing uses the on-foot rate.
 */
export const MUNTER_RATES: Readonly<Record<TravelActivity, number>> = Object.freeze({
  hike: 4,
  'ski-tour': 4,
  'ski-descent': 10,
  snowshoe: 4,
  difficult: 2,
})

/** A leg's horizontal distance and the climbing and descent along it, in metres. */
export interface TravelLegInput {
  distanceMeters: number
  ascentMeters: number
  descentMeters: number
}

const ASCENT_METERS_PER_UNIT = 100
const DESCENT_METERS_PER_UNIT = 200

const nonNegative = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0)

/** Munter units for a leg: km + ascent / 100 m + descent / 200 m. Negative or missing values count as zero. */
export function munterUnits(leg: TravelLegInput): number {
  return (
    nonNegative(leg.distanceMeters) / 1000 +
    nonNegative(leg.ascentMeters) / ASCENT_METERS_PER_UNIT +
    nonNegative(leg.descentMeters) / DESCENT_METERS_PER_UNIT
  )
}

function checkedRate(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) throw new RangeError(`A Munter rate must be positive, got ${rate}`)
  return rate
}

/**
 * Hours for one leg by the Munter method. `options.rate` (units per hour) replaces the activity's table rate,
 * for a personal rate from `calibrateMunterRate`.
 */
export function munterHours(leg: TravelLegInput, activity: TravelActivity, options: { rate?: number } = {}): number {
  return munterUnits(leg) / checkedRate(options.rate ?? MUNTER_RATES[activity])
}

/**
 * The personal Munter rate (units per hour) that a leg actually took `actualHours` to travel; pass it back as
 * `rate`. NaN when the hours are not positive or the leg has no length.
 */
export function calibrateMunterRate(actualHours: number, leg: TravelLegInput): number {
  const units = munterUnits(leg)
  if (!Number.isFinite(actualHours) || actualHours <= 0 || units <= 0) return Number.NaN
  return units / actualHours
}

/** A point along a profile: cumulative horizontal distance and elevation, both in metres. */
export interface ProfilePoint {
  distanceMeters: number
  elevationMeters: number
}

export interface ProfileTravelOptions {
  /**
   * A personal rate: one number for every activity, or rates by activity that replace those in `MUNTER_RATES`.
   */
  rate?: number | Partial<Readonly<Record<TravelActivity, number>>>
  /**
   * Elevation changes smaller than this, in metres, are treated as noise and not counted as climbing or
   * descent (hysteresis); 3 m by default, about a DEM's vertical noise.
   */
  elevationNoiseMeters?: number
}

export interface ProfileTravelTime {
  hours: number
  ascentMeters: number
  descentMeters: number
  distanceMeters: number
}

/**
 * Hours to travel a sampled elevation profile, with its climbing, descent and length. Climbing and descent are
 * summed with a hysteresis of `elevationNoiseMeters`, so a noisy DEM's small ups and downs do not inflate them.
 * `activity` is one activity for the whole profile or a function of each segment's gradient (rise over run,
 * negative downhill), so a ski route can switch to `'ski-descent'` where it goes down:
 * `profileTravelTime(points, (g) => (g < -0.05 ? 'ski-descent' : 'ski-tour'))`. Points without a finite
 * distance or elevation are skipped; distances should increase along the profile.
 */
export function profileTravelTime(
  points: ReadonlyArray<ProfilePoint>,
  activity: TravelActivity | ((gradient: number) => TravelActivity),
  options: ProfileTravelOptions = {},
): ProfileTravelTime {
  const noise = Math.max(0, options.elevationNoiseMeters ?? 3)
  const { rate } = options
  const rateFor = (kind: TravelActivity) =>
    checkedRate(typeof rate === 'number' ? rate : (rate?.[kind] ?? MUNTER_RATES[kind]))
  const valid = points.filter((p) => Number.isFinite(p.distanceMeters) && Number.isFinite(p.elevationMeters))
  let hours = 0
  let ascentMeters = 0
  let descentMeters = 0
  let distanceMeters = 0
  if (!valid.length) return { hours, ascentMeters, descentMeters, distanceMeters }
  // The last elevation counted; a change is counted once it moves more than the noise from here.
  let reference = valid[0].elevationMeters
  for (let i = 1; i < valid.length; i++) {
    const a = valid[i - 1]
    const b = valid[i]
    const run = Math.max(0, b.distanceMeters - a.distanceMeters)
    const change = b.elevationMeters - reference
    let ascent = 0
    let descent = 0
    if (change > noise) {
      ascent = change
      reference = b.elevationMeters
    } else if (change < -noise) {
      descent = -change
      reference = b.elevationMeters
    }
    const kind =
      typeof activity === 'function' ? activity(run > 0 ? (b.elevationMeters - a.elevationMeters) / run : 0) : activity
    hours += munterUnits({ distanceMeters: run, ascentMeters: ascent, descentMeters: descent }) / rateFor(kind)
    ascentMeters += ascent
    descentMeters += descent
    distanceMeters += run
  }
  return { hours, ascentMeters, descentMeters, distanceMeters }
}

/** A duration in hours as "2 h 15 min", "45 min" or "3 h", to the nearest minute. Non-finite or negative gives "". */
export function formatDuration(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return ''
  const minutes = Math.round(hours * 60)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (!h) return `${m} min`
  return m ? `${h} h ${m} min` : `${h} h`
}
