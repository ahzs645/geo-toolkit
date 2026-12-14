/**
 * WMS time dimensions (OGC WMS 1.3.0, Annex C): the times a layer's capabilities list, as instants
 * and `start/end/step` ranges with ISO 8601 durations, and the time to ask for at a moment.
 * DOM-free: the capabilities document is read as text.
 */

export interface TimeDimension {
  /** Every time the layer has, oldest first (ISO 8601, UTC, to the minute or second). */
  times: string[]
  /** The layer's declared default (servers draw it when no time is asked for), else its latest. */
  latest: string | null
}

const ISO_DURATION = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/

/** An ISO 8601 duration of days, hours, minutes and seconds, in milliseconds; null for any other. */
export function durationMs(text: string): number | null {
  const match = ISO_DURATION.exec(text.trim())
  if (!match || text.trim() === 'P' || text.trim() === 'PT') return null
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  const ms = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
  return ms > 0 ? ms : null
}

const isoMinute = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')

/** At most this many times from one `start/end/step` range: a range of days at 10 minutes is cut to its end. */
export const MAX_TIMES = 500

/** The times in a WMS time dimension: a comma list of instants and `start/end/step` ranges. */
export function expandTimeDimension(text: string): string[] {
  const times: string[] = []
  for (const part of text
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)) {
    const pieces = part.split('/')
    if (pieces.length !== 3) {
      if (!Number.isNaN(Date.parse(part))) times.push(isoMinute(Date.parse(part)))
      continue
    }
    const start = Date.parse(pieces[0])
    const end = Date.parse(pieces[1])
    const step = durationMs(pieces[2])
    if (Number.isNaN(start) || Number.isNaN(end) || !step || end < start) continue
    const first = Math.max(start, end - (MAX_TIMES - 1) * step)
    // Counted back from the end, so a cut range keeps the latest times on the step.
    const offset = (end - first) % step
    for (let at = first + offset; at <= end; at += step) times.push(isoMinute(at))
  }
  return [...new Set(times)].sort()
}

/** Reads a layer's time dimension from a capabilities document (null when it has none). */
export function parseTimeDimension(capabilities: string, layer: string): TimeDimension | null {
  const at = capabilities.indexOf(`<Name>${layer}</Name>`)
  if (at < 0) return null
  const rest = capabilities.slice(at)
  const end = rest.indexOf('</Layer>')
  const block = end < 0 ? rest : rest.slice(0, end)
  const match = /<Dimension\s+name="time"([^>]*)>([^<]*)<\/Dimension>/i.exec(block)
  if (!match) return null
  const times = expandTimeDimension(match[2])
  const declared = /default="([^"]+)"/i.exec(match[1])?.[1]
  const latest = declared && !Number.isNaN(Date.parse(declared)) ? isoMinute(Date.parse(declared)) : null
  return { times, latest: latest ?? times.at(-1) ?? null }
}

/**
 * The layer's time to draw at `at`: the latest it has at or before it, or its oldest when `at` is
 * earlier still. A server that answers only times it has (`nearestValue="0"`) is then asked for one
 * of its own, when layers on different steps share a timeline.
 */
export function timeAtOrBefore(times: readonly string[], at: string): string | null {
  if (!times.length) return null
  const target = Date.parse(at)
  let chosen = times[0]
  for (const time of times) {
    if (Date.parse(time) <= target) chosen = time
    else break
  }
  return chosen
}
