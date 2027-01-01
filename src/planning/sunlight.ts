import type { GeoPoint } from '../calculations/polygon.js'
import { solarPosition, type SolarPosition } from './sun.js'

export interface SolarSample extends SolarPosition {
  /** Absolute time, including the distinction between repeated wall times. */
  utcMs: number
  /** Minutes since 00:00 on the local clock. */
  wallMinutes: number
}

export interface SolarDay {
  /** Chronological samples every five elapsed minutes from the start of the civil day. */
  samples: SolarSample[]
  /** First geometric horizon crossings in each direction, rounded to the minute. */
  rise: SolarSample | null
  set: SolarSample | null
  /** Highest five-minute sample. This may be below the horizon. */
  peak: SolarSample
  daylightMinutes: number
}

/**
 * Trace the solar centre over an ISO calendar date in an IANA time zone.
 * Counts daylight at minute midpoints, including daylight split by midnight.
 * No atmospheric refraction, disk radius, terrain or obstruction correction.
 * Returns null for invalid input or a skipped civil date.
 */
export function solarDay(date: string, timeZone: string, observer: GeoPoint): SolarDay | null {
  const midnight = Date.parse(`${date}T00:00:00Z`)
  if (
    !Number.isFinite(midnight) ||
    date.startsWith('0000') ||
    new Date(midnight).toISOString().slice(0, 10) !== date ||
    !(Math.abs(observer.lat) <= 90 && Math.abs(observer.lng) <= 180)
  )
    return null

  let clock: Intl.DateTimeFormat
  try {
    clock = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
  } catch {
    return null
  }
  const parts = (ms: number) => Object.fromEntries(clock.formatToParts(ms).map((p) => [p.type, Number(p.value)]))
  // Find the date boundaries in elapsed time. A local midnight can be skipped
  // or duplicated, so resolving 00:00 and adding 24 hours is not sufficient.
  const key = Number(date.replace(/-/g, ''))
  function boundary(target: number) {
    let lo = -1440
    let hi = 2880
    while (lo < hi) {
      const minute = Math.floor((lo + hi) / 2)
      const { year, month, day } = parts(midnight + minute * 60000)
      if (year * 10000 + month * 100 + day < target) lo = minute + 1
      else hi = minute
    }
    return midnight + lo * 60000
  }

  const start = boundary(key)
  const end = boundary(key + 1)
  if (start >= end) return null
  const sample = (utcMs: number): SolarSample => {
    const { hour, minute } = parts(utcMs)
    return { ...solarPosition(new Date(utcMs), observer), utcMs, wallMinutes: hour * 60 + minute }
  }

  const samples: SolarSample[] = []
  let rise: SolarSample | null = null
  let set: SolarSample | null = null
  let daylightMinutes = 0
  let above = solarPosition(new Date(start - 30000), observer).altitude > 0
  for (let ms = start; ms < end; ms += 60000) {
    if ((ms - start) % 300000 === 0) samples.push(sample(ms))
    const next = solarPosition(new Date(ms + 30000), observer).altitude > 0
    if (next) daylightMinutes++
    if (next && !above) rise ??= sample(ms)
    if (!next && above) set ??= sample(ms)
    above = next
  }
  const peak = samples.reduce((best, point) => (point.altitude > best.altitude ? point : best))
  return { samples, rise, set, peak, daylightMinutes }
}
