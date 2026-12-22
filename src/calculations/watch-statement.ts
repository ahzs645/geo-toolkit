/**
 * A small statement language for asking a set of readings one thing at a time, so an answer can show exactly what was
 * run:
 *
 *   select latest flow, wind where place = 'coldwater'
 *   select max flow where place = 'coldwater' between '-7d' and 'now'
 *   watch flow at 'coldwater' above 166 m³/s
 *
 * It only parses and prints. The caller owns the metrics, the places and the reading.
 */

export type StatementWindow = { fromHours: number; toHours: number }
export type WatchStatement =
  | {
      kind: 'select'
      /** `series` returns every reading in the window. */
      reduce: 'latest' | 'series' | 'min' | 'max' | 'mean'
      metrics: string[]
      place: string | null
      window: StatementWindow | null
    }
  | { kind: 'watch'; metric: string; place: string; direction: 'above' | 'below'; threshold: number; unit: string }

export type StatementResult = { ok: true; statement: WatchStatement } | { ok: false; error: string }

const WORD = String.raw`[a-z][\w-]*`
const PLACE = String.raw`'([^']+)'`
const SELECT = new RegExp(
  String.raw`^select\s+(?:(latest|min|max|mean)\s+)?(${WORD}(?:\s*,\s*${WORD})*)` +
    String.raw`(?:\s+where\s+place\s*=\s*${PLACE})?(?:\s+between\s+${PLACE}\s+and\s+${PLACE})?$`,
  'i',
)
const WATCH = new RegExp(
  String.raw`^watch\s+(${WORD})\s+at\s+${PLACE}\s+(above|below)\s+(-?\d+(?:\.\d+)?)\s*(\S.*)?$`,
  'i',
)

/** Hours from now: `now`, `-7d`, `+36h`. Null when it is none of these. */
export function parseOffset(text: string): number | null {
  if (/^now$/i.test(text.trim())) return 0
  const match = /^([+-]?\d+(?:\.\d+)?)\s*(h|d)$/i.exec(text.trim())
  return match ? Number(match[1]) * (match[2].toLowerCase() === 'd' ? 24 : 1) : null
}

const printOffset = (hours: number) =>
  hours === 0 ? 'now' : hours % 24 === 0 ? `${hours > 0 ? '+' : ''}${hours / 24}d` : `${hours > 0 ? '+' : ''}${hours}h`

export function isStatement(text: string): boolean {
  return /^\s*(select|watch)\s/i.test(text)
}

export function parseStatement(text: string): StatementResult {
  const source = text.trim().replace(/;$/, '').replace(/\s+/g, ' ')
  const select = SELECT.exec(source)
  if (select) {
    const [, reduce, metrics, place, from, to] = select
    let window: StatementWindow | null = null
    if (from !== undefined && to !== undefined) {
      const [fromHours, toHours] = [parseOffset(from), parseOffset(to)]
      if (fromHours === null || toHours === null)
        return { ok: false, error: "Write a window as '-7d', '+36h' or 'now'." }
      if (fromHours >= toHours) return { ok: false, error: 'The window ends before it starts.' }
      window = { fromHours, toHours }
    }
    const statement: WatchStatement = {
      kind: 'select',
      reduce: (reduce?.toLowerCase() as 'latest' | undefined) ?? (window ? 'series' : 'latest'),
      metrics: metrics.split(',').map((name) => name.trim().toLowerCase()),
      place: place ?? null,
      window,
    }
    return { ok: true, statement }
  }
  const watch = WATCH.exec(source)
  if (watch) {
    const [, metric, place, direction, threshold, unit] = watch
    return {
      ok: true,
      statement: {
        kind: 'watch',
        metric: metric.toLowerCase(),
        place,
        direction: direction.toLowerCase() as 'above' | 'below',
        threshold: Number(threshold),
        unit: unit?.trim() ?? '',
      },
    }
  }
  return {
    ok: false,
    error: /^watch\b/i.test(source)
      ? "Write a watch as: watch flow at 'place' above 166 m³/s"
      : "Write a question as: select latest flow where place = 'place'",
  }
}

export function printStatement(statement: WatchStatement): string {
  if (statement.kind === 'watch') {
    const { metric, place, direction, threshold, unit } = statement
    return `watch ${metric} at '${place}' ${direction} ${threshold}${unit ? ` ${unit}` : ''}`
  }
  const { reduce, metrics, place, window } = statement
  return [
    `select ${reduce === 'series' ? '' : `${reduce} `}${metrics.join(', ')}`,
    place === null ? '' : `where place = '${place}'`,
    window ? `between '${printOffset(window.fromHours)}' and '${printOffset(window.toHours)}'` : '',
  ]
    .filter(Boolean)
    .join(' ')
}
