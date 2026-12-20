export interface AnnualPeak {
  year: number
  dischargeM3s: number
}
const euler = 0.5772156649015329
// Gumbel maximum, method of moments (NIST/SEMATECH 1.3.6.6.16).
function moments(q: number[]) {
  const mean = q.reduce((a, b) => a + b, 0) / q.length
  const s = Math.sqrt(q.reduce((a, b) => a + (b - mean) ** 2, 0) / (q.length - 1))
  const scale = (s * Math.sqrt(6)) / Math.PI
  return { location: mean - euler * scale, scale }
}
function quantile(fit: ReturnType<typeof moments>, years: number) {
  return fit.location - fit.scale * Math.log(-Math.log1p(-1 / years))
}
/** One complete, independent instantaneous discharge maximum per water
 * or calendar year, for one site and a consistent flow regime. */
export function annualPeakFrequency(
  peaks: readonly AnnualPeak[],
  periods: readonly number[] = [2, 5, 10, 25, 50, 100, 200],
) {
  const n = peaks.length
  if (n < 10) throw new Error('Provide at least 10 annual discharge peaks for this screen.')
  const seen = new Set<number>()
  let firstYear = Infinity,
    lastYear = -Infinity
  for (const { year, dischargeM3s: q } of peaks) {
    if (!Number.isInteger(year) || year < 1 || year > 9999 || !Number.isFinite(q) || q < 0)
      throw new Error('Invalid year or peak discharge.')
    if (seen.has(year)) throw new Error('Only one peak per year is allowed.')
    firstYear = Math.min(year, firstYear)
    lastYear = Math.max(year, lastYear)
    seen.add(year)
  }
  if (!periods.length || periods.some((t) => !Number.isFinite(t) || t < 2))
    throw new Error('Use return periods of at least 2 years.')
  const q = peaks.map((p) => p.dischargeM3s).sort((a, b) => b - a)
  const fit = moments(q)
  if (!(fit.scale > 0 && Number.isFinite(fit.scale))) throw new Error('Check the peaks. A variable series is required.')
  const missingYears: number[] = []
  for (let year = firstYear; year <= lastYear; year++) if (!seen.has(year)) missingYears.push(year)
  // Fixed seed so changes in the band reflect the record, not a redraw.
  let seed = 17117
  const sample = q.slice(),
    replicates: ReturnType<typeof moments>[] = []
  for (let b = 0; b < 500; b++) {
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      sample[i] = q[Math.floor((n * seed) / 4294967296)]
    }
    replicates.push(moments(sample))
  }
  const estimates = periods.map((years) => {
    const sorted = replicates.map((f) => quantile(f, years)).sort((a, b) => a - b)
    return {
      years,
      aep: 1 / years,
      dischargeM3s: quantile(fit, years),
      lowerM3s: sorted[24],
      upperM3s: sorted[474],
      extrapolated: years > n,
    }
  })
  return {
    n,
    firstYear,
    lastYear,
    missingYears,
    shortRecord: n < 30,
    fit,
    estimates,
    empirical: q.map((dischargeM3s, i) => ({ years: (n + 1) / (i + 1), dischargeM3s })),
  }
}
