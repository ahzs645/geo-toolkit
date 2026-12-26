/**
 * Times of records: reading them from dates, years and text, and steps of calendar units. Tables keep no time zone, so
 * times are counted as if all were in one: milliseconds since 1970.
 */
export const timeUnits = [
  'Milliseconds',
  'Seconds',
  'Minutes',
  'Hours',
  'Days',
  'Weeks',
  'Months',
  'Years',
  'Decades',
  'Centuries',
] as const
export type TimeUnit = (typeof timeUnits)[number]
export type TimeInterval = { value: number; unit: TimeUnit }

const second = 1000,
  minute = 60 * second,
  hour = 60 * minute,
  day = 24 * hour
const fixed: Partial<Record<TimeUnit, number>> = {
  Milliseconds: 1,
  Seconds: second,
  Minutes: minute,
  Hours: hour,
  Days: day,
  Weeks: 7 * day,
}
const months: Partial<Record<TimeUnit, number>> = { Months: 1, Years: 12, Decades: 120, Centuries: 1200 }
/** The first moment of a year; `Date.UTC` takes 0 to 99 for the 1900s. */
const utc = (y: number, m = 0, d = 1, h = 0, min = 0, s = 0, ms = 0) => {
  const at = new Date(0)
  at.setUTCFullYear(y, m, d)
  at.setUTCHours(h, min, s, ms)
  return at.getTime()
}

/** A time of a field: a date, or a year, month or day written as a number or text. Null for anything else. */
export function parseTime(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const text = String(value).trim()
  const plain = /^(\d{4})(\d\d)?(\d\d)?(?:(\d\d)(\d\d)(\d\d)?)?(?:\.0+)?$/.exec(text)
  const dated =
    plain ??
    /^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?(?:[T ,]+(\d{1,2}):(\d\d)(?::(\d\d)(?:\.(\d{1,3})\d*)?)?)?\s*(?:Z|[+-]\d\d:?\d\d)?$/i.exec(
      text,
    )
  const [, y, m = '1', d = '1', h = '0', min = '0', s = '0', ms = '0'] = dated ?? []
  if (y) {
    if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31 || Number(h) > 23) return null
    return utc(
      Number(y),
      Number(m) - 1,
      Number(d),
      Number(h),
      Number(min),
      Number(s),
      plain ? 0 : Number(ms.padEnd(3, '0')),
    )
  }
  const american = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d\d)(?::(\d\d))?\s*([AP]M)?)?$/i.exec(text)
  if (!american) return null
  const [, mo, da, yr, hr = '0', mi = '0', se = '0', half] = american
  if (Number(mo) > 12 || Number(da) > 31) return null
  return utc(
    Number(yr),
    Number(mo) - 1,
    Number(da),
    half ? (Number(hr) % 12) + (/p/i.test(half) ? 12 : 0) : Number(hr),
    Number(mi),
    Number(se),
  )
}
/** The time a number of units later. A month after 31 January is the last day of February. */
export function addTime(at: number, { value, unit }: TimeInterval): number {
  const by = months[unit]
  if (!by) return at + value * fixed[unit]!
  const whole = Math.trunc(value * by)
  const from = new Date(at)
  const [y, m, d] = [from.getUTCFullYear(), from.getUTCMonth() + whole, from.getUTCDate()]
  const last = new Date(utc(y, m + 1, 0)).getUTCDate()
  const moved = utc(y, m, Math.min(d, last)) + (((at % day) + day) % day)
  // Part of a month goes by its average length.
  return moved + (value * by - whole) * 30.436875 * day
}
/** The nearest start of a unit. */
export function snapTime(at: number, unit: TimeUnit): number {
  const floor = floorTime(at, unit),
    next = addTime(floor, { value: 1, unit })
  return at - floor < next - at ? floor : next
}
export function floorTime(at: number, unit: TimeUnit): number {
  const by = months[unit]
  // Weeks start on Sunday, and 1 January 1970 was a Thursday.
  if (unit === 'Weeks') return Math.floor((at + 4 * day) / (7 * day)) * 7 * day - 4 * day
  if (!by) return Math.floor(at / fixed[unit]!) * fixed[unit]!
  const date = new Date(at),
    y = date.getUTCFullYear()
  if (by === 1) return utc(y, date.getUTCMonth())
  const years = by / 12
  return utc(Math.floor(y / years) * years)
}
/** How far apart two times are, in a unit, to the thousandth. */
export function timeBetween(from: number, to: number, unit: TimeUnit): number {
  const by = months[unit]
  if (!by) return Math.round(((to - from) / fixed[unit]!) * 1000) / 1000
  const [a, b] = [new Date(from), new Date(to)]
  const whole = Math.trunc(((b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth()) / by)
  const near = addTime(from, { value: whole, unit })
  const next = addTime(from, { value: whole + (to >= near ? 1 : -1), unit })
  const rest = to === near ? 0 : (to - near) / Math.abs(next - near)
  return Math.round((whole + rest) * 1000) / 1000
}
/** The unit in which an extent is easy to step through. */
export function timeUnitFor([start, end]: readonly [number, number]): TimeUnit {
  const long = end - start
  return long >= 3 * 365 * day
    ? 'Years'
    : long >= 90 * day
      ? 'Months'
      : long >= 3 * day
        ? 'Days'
        : long >= 3 * hour
          ? 'Hours'
          : long >= 3 * minute
            ? 'Minutes'
            : 'Seconds'
}
/** 1997, or 5 June 1997 14:30, as short as the time itself. A span of dates needs them alike, so a unit may be asked for. */
export function timeText(at: number, unit?: TimeUnit | null): string {
  const date = new Date(at)
  const iso = date.toISOString()
  const whole = unit ?? 'Seconds'
  if (['Years', 'Decades', 'Centuries'].includes(whole) && floorTime(at, 'Years') === at) return iso.slice(0, 4)
  const month = date.toLocaleString('en-CA', { month: 'short', timeZone: 'UTC' }).replace('.', '')
  if (whole === 'Months' && floorTime(at, 'Months') === at) return `${month} ${iso.slice(0, 4)}`
  return iso.slice(0, 10) + (at % day ? ' ' + iso.slice(11, at % minute ? 19 : 16) : '')
}
