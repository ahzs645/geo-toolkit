/**
 * Watching a reading against a threshold: which risk it stands at, when it crosses, how likely that is, and what an
 * event or a piece of work would change. Times are hours on any axis the caller keeps; values are in the caller's
 * units. Nothing here forecasts: the series comes from a reading, a model or an ensemble.
 */

export type RiskLevel = 'low' | 'medium' | 'high'
/** A reading at a time, in hours. */
export type WatchSample = readonly [time: number, value: number]

export interface WatchRule {
  /** Which side of the threshold is the bad one: water `above` a mark, a fire front `below` a distance. */
  direction: 'above' | 'below'
  high: number
  medium?: number
}

const past = (value: number, threshold: number, direction: WatchRule['direction']) =>
  direction === 'above' ? value >= threshold : value <= threshold

export function riskLevel(value: number, rule: WatchRule): RiskLevel {
  if (!Number.isFinite(value)) return 'low'
  if (past(value, rule.high, rule.direction)) return 'high'
  return rule.medium !== undefined && past(value, rule.medium, rule.direction) ? 'medium' : 'low'
}

/** The series' value at a time, straight between samples and held flat past its ends. NaN for an empty series. */
export function valueAt(series: readonly WatchSample[], time: number): number {
  if (!series.length) return Number.NaN
  if (time <= series[0][0]) return series[0][1]
  let low = 0
  let high = series.length - 1
  if (time >= series[high][0]) return series[high][1]
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (series[middle][0] <= time) low = middle
    else high = middle
  }
  const [from, a] = series[low]
  const [to, b] = series[high]
  return to === from ? b : a + ((b - a) * (time - from)) / (to - from)
}

/** When the series first stands at or past `threshold`, from `from` on; null when it never does. */
export function crossingTime(
  series: readonly WatchSample[],
  threshold: number,
  direction: WatchRule['direction'],
  from = Number.NEGATIVE_INFINITY,
): number | null {
  if (!series.length) return null
  const start = Math.max(from, series[0][0])
  if (past(valueAt(series, start), threshold, direction)) return start
  let previous: WatchSample = [start, valueAt(series, start)]
  for (const sample of series) {
    if (sample[0] <= start) continue
    if (past(sample[1], threshold, direction)) {
      const change = sample[1] - previous[1]
      return change === 0 ? sample[0] : previous[0] + ((threshold - previous[1]) / change) * (sample[0] - previous[0])
    }
    previous = sample
  }
  return null
}

/** Share of an ensemble whose member crosses the threshold in the window. NaN with no members. */
export function crossingShare(
  members: readonly (readonly WatchSample[])[],
  rule: WatchRule,
  from: number,
  to: number,
): number {
  if (!members.length) return Number.NaN
  const crossed = members.filter((member) => {
    const time = crossingTime(member, rule.high, rule.direction, from)
    return time !== null && time <= to
  })
  return crossed.length / members.length
}

/** A stretch of time a reading spends at one level. */
export interface LevelSpan {
  from: number
  to: number
  level: RiskLevel
}

/** The levels a series stands at between two times, end to end, cut where it passes a threshold. */
export function levelSpans(series: readonly WatchSample[], rule: WatchRule, from: number, to: number): LevelSpan[] {
  if (!series.length || !(to > from)) return []
  const cuts = new Set([from, to])
  const inside = (time: number) => time > from && time < to
  series.forEach(([time, value], i) => {
    if (inside(time)) cuts.add(time)
    const next = series[i + 1]
    if (!next) return
    for (const threshold of [rule.high, rule.medium]) {
      if (threshold === undefined || value === next[1]) continue
      const share = (threshold - value) / (next[1] - value)
      const at = time + share * (next[0] - time)
      if (share > 0 && share < 1 && inside(at)) cuts.add(at)
    }
  })
  const times = [...cuts].sort((a, b) => a - b)
  const spans: LevelSpan[] = []
  for (let i = 1; i < times.length; i++) {
    const [start, end] = [times[i - 1], times[i]]
    const level = riskLevel(valueAt(series, (start + end) / 2), rule)
    const last = spans[spans.length - 1]
    if (last?.level === level) last.to = end
    else spans.push({ from: start, to: end, level })
  }
  return spans
}

/** The share of an ensemble standing past `threshold` at each time, as a series of its own. */
export function shareOver(
  members: readonly (readonly WatchSample[])[],
  threshold: number,
  direction: WatchRule['direction'],
  times: readonly number[],
): WatchSample[] {
  if (!members.length) return []
  return times.map((time) => [
    time,
    members.filter((member) => past(valueAt(member, time), threshold, direction)).length / members.length,
  ])
}

/** Where the middle of an ensemble lies at each time. By default the middle 8 in 10. */
export function ensembleBand(
  members: readonly (readonly WatchSample[])[],
  times: readonly number[],
  [low, high]: readonly [low: number, high: number] = [0.1, 0.9],
): [time: number, low: number, high: number][] {
  if (!members.length) return []
  return times.map((time) => {
    const values = members.map((member) => valueAt(member, time)).sort((a, b) => a - b)
    const pick = (share: number) => {
      const at = share * (values.length - 1)
      const under = Math.floor(at)
      return values[under] + (at - under) * (values[Math.min(under + 1, values.length - 1)] - values[under])
    }
    return [time, pick(low), pick(high)]
  })
}

/** The calibrated wording for a probability, on the IPCC's scale. */
export function likelihoodWords(probability: number): string {
  if (!Number.isFinite(probability)) return 'Unknown'
  if (probability >= 0.9) return 'Very likely'
  if (probability >= 0.66) return 'Likely'
  if (probability >= 0.33) return 'About as likely as not'
  if (probability >= 0.1) return 'Unlikely'
  return 'Very unlikely'
}

/** How far a forecast this many hours out should be trusted. */
export function forecastTrust(hoursAhead: number): 'High' | 'Medium' | 'Low' | 'Very low' {
  if (hoursAhead <= 24) return 'High'
  if (hoursAhead <= 24 * 7) return 'Medium'
  return hoursAhead <= 24 * 30 ? 'Low' : 'Very low'
}

/** What an event or a piece of work does to a reading: it ramps in, holds, then fades out. */
export interface WatchResponse {
  /** When it starts. */
  at: number
  /** The most it moves the reading, in the reading's units. */
  change: number
  /** Hours to reach that. */
  ramp: number
  /** Hours it lasts at full effect; left out, it does not fade. */
  hold?: number
  /** Hours to fade away. Defaults to the ramp. */
  fade?: number
}

/** The part of a response in effect at a time, 0 to 1. */
export function responseShare({ at, ramp, hold, fade = ramp }: WatchResponse, time: number): number {
  const since = time - at
  if (since <= 0) return 0
  if (ramp > 0 && since < ramp) return since / ramp
  if (hold === undefined || since <= ramp + hold) return 1
  const left = 1 - (since - ramp - hold) / fade
  return fade > 0 && left > 0 ? left : 0
}

/** The series with every response added, kept inside `bounds`. Responses add; they do not interact. */
export function applyResponses(
  series: readonly WatchSample[],
  responses: readonly WatchResponse[],
  bounds: readonly [min: number, max: number] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
): WatchSample[] {
  if (!series.length) return []
  // Corners of each envelope join the samples, so a short event between two samples is not lost.
  const [first, last] = [series[0][0], series[series.length - 1][0]]
  const times = new Set(series.map(([time]) => time))
  for (const { at, ramp, hold, fade = ramp } of responses)
    for (const time of hold === undefined
      ? [at, at + ramp]
      : [at, at + ramp, at + ramp + hold, at + ramp + hold + fade])
      if (time > first && time < last) times.add(time)
  return [...times]
    .sort((a, b) => a - b)
    .map((time) => {
      const change = responses.reduce((sum, item) => sum + item.change * responseShare(item, time), 0)
      return [time, Math.min(bounds[1], Math.max(bounds[0], valueAt(series, time) + change))]
    })
}

/** Words for a consequence, 0 to 1, from least to most. */
export const consequenceNames = ['Minor', 'Moderate', 'Serious', 'Major', 'Severe'] as const
export const consequenceWords = (consequence: number): (typeof consequenceNames)[number] =>
  consequenceNames[Math.min(4, Math.max(0, Math.floor(consequence * 5)))]

/** Likelihood and consequence, each 0 to 1. */
export interface RiskPosition {
  likelihood: number
  consequence: number
}

/** Expected impact, 0 to 100. */
export const riskScore = ({ likelihood, consequence }: RiskPosition): number => likelihood * consequence * 100

/**
 * Combined exposure of several risks out of 100: the chance-weighted impact that at least one of them lands, taking
 * them as independent. It never passes 100 and never falls as risks are added.
 */
export function combinedExposure(risks: readonly RiskPosition[]): number {
  return 100 * (1 - risks.reduce((clear, risk) => clear * (1 - risk.likelihood * risk.consequence), 1))
}
