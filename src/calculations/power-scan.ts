import { wireElevation } from './power-lines.js'

/** Local metres along and right of a straight baseline. Ground and z share a datum. */
export interface LineReturn {
  x: number
  y: number
  z: number
  ground: number
  /** Host classification or evidence of foliage, never inferred from height alone. */
  vegetation?: boolean
}
export interface WireFit {
  start: number
  end: number
  sag: number
  count: number
  offset: number
}
export interface ScanSupport {
  x: number
  y: number
  top: number
  ground: number
}

function median(values: number[]) {
  values.sort((a, b) => a - b)
  const i = Math.floor(values.length / 2)
  return (values[i] + values[values.length - 1 - i]) / 2
}
function valid(p: LineReturn) {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) && Number.isFinite(p.ground)
}

/** Find prominent crossarms in a narrow, already aligned strip. Tune to scan density. */
export function detectSupports(
  points: LineReturn[],
  opts: { minHeight: number; minReturns: number; minSpacing: number; halfWidth: number },
): ScanSupport[] {
  const { minHeight, minReturns, minSpacing, halfWidth } = opts
  if (![minHeight, minReturns, minSpacing, halfWidth].every((n) => Number.isFinite(n) && n > 0))
    throw new RangeError('Invalid detection limits')
  const bins = new Map<number, LineReturn[]>()
  for (const p of points) {
    if (!valid(p) || p.vegetation || Math.abs(p.y) > halfWidth || p.z - p.ground < minHeight) continue
    const key = Math.floor(p.x)
    if (!bins.has(key)) bins.set(key, [])
    bins.get(key)!.push(p)
  }
  const candidates = Array.from(bins.keys(), (i) => {
    const window = [i - 1, i, i + 1, i + 2].flatMap((k) => bins.get(k) ?? [])
    return { window, n: window.length }
  })
    .filter((r) => r.n >= minReturns)
    .sort((a, b) => b.n - a.n)
  const result: ScanSupport[] = []
  for (const { window } of candidates) {
    const x = median(window.map((p) => p.x))
    if (result.some((s) => Math.abs(s.x - x) < minSpacing)) continue
    const top = window.reduce((v, p) => Math.max(v, p.z), -Infinity)
    const body = window.filter((p) => p.z < top - 3)
    if (body.length < minReturns / 8) continue
    const ys = window.map((p) => p.y).sort((a, b) => a - b)
    const lo = ys[Math.floor(ys.length * 0.02)],
      hi = ys[Math.floor(ys.length * 0.98)]
    result.push({ x, y: (lo + hi) / 2, top, ground: median(body.map((p) => p.ground)) })
  }
  return result.sort((a, b) => a.x - b.x)
}

// Solve normal equations for a quadratic using endpoint heights and chord drop.
function solve(rows: { t: number; z: number }[]) {
  const m = Array.from({ length: 3 }, () => [0, 0, 0, 0])
  for (const { t, z } of rows) {
    const r = [1 - t, t, -4 * t * (1 - t), z]
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) m[i][j] += r[i] * r[j]
  }
  for (let i = 0; i < 3; i++) {
    const pivot = m[i][i]
    if (Math.abs(pivot) < 1e-8) return null
    for (let k = i; k < 4; k++) m[i][k] /= pivot
    for (let j = 0; j < 3; j++)
      if (i !== j) {
        const factor = m[j][i]
        for (let k = i; k < 4; k++) m[j][k] -= factor * m[i][k]
      }
  }
  return m.map((row) => row[3])
}

/** One robust quadratic per expected lateral band. Sparse or implausible fits stay missing. */
export function fitWireBands(
  points: LineReturn[],
  a: ScanSupport,
  b: ScanSupport,
  offsets: number[],
  opts: { radius: number; minHeight: number; endBuffer: number },
) {
  const length = b.x - a.x
  if (!(length > opts.endBuffer * 2) || opts.endBuffer < 0 || !(opts.radius > 0))
    throw new RangeError('Invalid span window')
  return offsets.map((offset): WireFit | null => {
    const bins = Array.from({ length: 30 }, () => [] as LineReturn[])
    for (const p of points) {
      if (
        !valid(p) ||
        p.vegetation ||
        p.z - p.ground < opts.minHeight ||
        p.x <= a.x + opts.endBuffer ||
        p.x >= b.x - opts.endBuffer
      )
        continue
      const t = (p.x - a.x) / length
      if (Math.abs(p.y - a.y - t * (b.y - a.y) - offset) <= opts.radius) bins[Math.floor(30 * t)].push(p)
    }
    let rows = bins
      .filter((bin) => bin.length >= 3)
      .map((bin) => ({
        t: (median(bin.map((p) => p.x)) - a.x) / length,
        z: median(bin.map((p) => p.z)),
        n: bin.length,
      }))
    // Refit after dropping off-trace bins, while requiring coverage across the span.
    for (let pass = 0; pass < 3; pass++) {
      if (rows.length < 18 || rows[0].t > 0.15 || rows[rows.length - 1].t < 0.85) return null
      const fit = solve(rows)
      if (!fit) return null
      const [start, end, sag] = fit
      const err = rows.map((p) => Math.abs(wireElevation(start, end, sag, p.t) - p.z))
      const middle = median([...err])
      if (pass === 2) {
        if (!(sag >= 0) || start > a.top + 1 || end > b.top + 1 || middle > opts.radius) return null
        return { start, end, sag, offset, count: rows.reduce((n, r) => n + r.n, 0) }
      }
      rows = rows.filter((_, i) => err[i] <= Math.max(0.35, 4 * middle))
    }
    return null
  })
}

/** Smallest signed vertical gap to a candidate return per distance bin.
 * This does not model swing, clearance envelopes, or horizontal separation. */
export function vegetationProfile(
  points: LineReturn[],
  a: ScanSupport,
  b: ScanSupport,
  bands: (WireFit | null)[],
  opts: { bins: number; radius: number; endBuffer: number },
) {
  if (
    !Number.isInteger(opts.bins) ||
    opts.bins <= 0 ||
    opts.bins > 100000 ||
    !(opts.radius > 0) ||
    opts.endBuffer < 0 ||
    !(b.x - a.x > 2 * opts.endBuffer)
  )
    throw new RangeError('Invalid profile window')
  const result = Array.from(
    { length: opts.bins },
    () => null as { t: number; gap: number; band: number; z: number } | null,
  )
  for (const p of points) {
    if (!valid(p) || !p.vegetation || p.x <= a.x + opts.endBuffer || p.x >= b.x - opts.endBuffer) continue
    const t = (p.x - a.x) / (b.x - a.x)
    const i = Math.floor(t * opts.bins)
    for (const [band, w] of bands.entries()) {
      if (!w || Math.abs(p.y - a.y - t * (b.y - a.y) - w.offset) > opts.radius) continue
      const gap = wireElevation(w.start, w.end, w.sag, t) - p.z
      const old = result[i]
      if (!old || gap < old.gap) result[i] = { t, gap, band, z: p.z }
    }
  }
  return result
}
