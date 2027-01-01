/** Ordered from left to right looking along a street, in one consistent unit. */
export interface StreetBand {
  width: number
  minWidth?: number
  maxWidth?: number
  locked?: boolean
}

export interface StreetLayout {
  width: number
  /** Positive for unused right-of-way, negative for an overrun. */
  remaining: number
  /** Distances from the left edge, plus a signed offset from the occupied centreline. */
  positions: { start: number; center: number; end: number; offset: number }[]
}

function distance(value: number): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError('Expected a finite nonnegative distance.')
  return value
}

function limits(band: StreetBand) {
  const width = distance(band.width)
  const min = distance(band.minWidth ?? 0)
  const max = band.maxWidth === undefined ? Infinity : distance(band.maxWidth)
  if (width < min || width > max) throw new RangeError('Band width is outside its bounds.')
  return band.locked ? { min: width, max: width } : { min, max }
}

function bounded(value: number, { min, max }: { min: number; max: number }) {
  return Math.min(max, Math.max(min, value))
}

function residual(target: number, width: number) {
  const error = target - width
  return Math.abs(error) <= 16 * Number.EPSILON * Math.max(target, width) ? 0 : error
}

/** Layout never changes authored dimensions, even when the bands overrun the right-of-way. */
export function layoutStreetBands(bands: readonly Pick<StreetBand, 'width'>[], targetWidth?: number): StreetLayout {
  const width = distance(bands.reduce((sum, band) => sum + distance(band.width), 0))
  let edge = 0
  const positions = bands.map((band) => {
    const start = edge
    const center = start + band.width / 2
    edge += band.width
    return { start, center, end: edge, offset: center - width / 2 }
  })
  return { width, remaining: residual(distance(targetWidth ?? width), width), positions }
}

/**
 * Proportionally stretch or shrink unlocked bands. As a band hits a bound, its
 * unused share is redistributed. Zero-width bands share equally once all
 * positive-width candidates are exhausted. The caller chooses whether to
 * accept a partial fit by inspecting the signed remainder.
 *
 * With a step, widths, bounds and target must all be multiples of it. Allocate
 * whole steps by largest remainder, breaking ties in the original order.
 */
export function fitStreetBands(bands: readonly StreetBand[], targetWidth: number, step?: number) {
  const bounds = bands.map(limits)
  const widths = bands.map((band) => band.width)
  let remaining = layoutStreetBands(bands, targetWidth).remaining
  if (step !== undefined) {
    const onGrid = (n: number) => {
      const ticks = n / step
      return Number.isSafeInteger(Math.round(ticks)) && Math.abs(ticks - Math.round(ticks)) < 1e-7
    }
    if (
      !(step > 0 && Number.isFinite(step)) ||
      !onGrid(targetWidth) ||
      !widths.every(onGrid) ||
      !bounds.every(({ min, max }) => onGrid(min) && (max === Infinity || onGrid(max)))
    )
      throw new RangeError('Use a positive step aligned with the widths, bounds and target.')
  }

  // Each pass either uses all remaining space or fixes at least one band.
  const grow = remaining > 0
  for (let pass = 0; pass < bands.length && remaining !== 0; pass++) {
    const free = widths.map((w, i) => (grow ? w < bounds[i].max : w > bounds[i].min))
    const count = free.filter(Boolean).length
    if (!count) break
    const weight = widths.reduce((total, w, i) => total + (free[i] ? w : 0), 0)
    // Allocate the available budget directly. Subtracting a nearly equal
    // reduction from each width loses precision for very small targets.
    const fixed = widths.reduce((total, w, i) => total + (free[i] ? 0 : w), 0)
    const available = Math.max(0, targetWidth - fixed)
    let saturated = false
    widths.forEach((width, i) => {
      if (!free[i]) return
      const value = available * (weight === 0 ? 1 / count : width / weight)
      widths[i] = bounded(value, bounds[i])
      if (widths[i] !== value) saturated = true
    })
    remaining = residual(
      targetWidth,
      widths.reduce((sum, w) => sum + w, 0),
    )
    if (!saturated) break
  }

  if (step !== undefined) {
    const ticks = widths.map((w) => w / step)
    const base = ticks.map((t) => Math.floor(t + 1e-7))
    let extra = Math.round((targetWidth - remaining) / step) - base.reduce((sum, n) => sum + n, 0)
    const order = ticks.map((t, i) => ({ i, fraction: t - base[i] })).sort((a, b) => b.fraction - a.fraction)
    for (const { i } of order) {
      if (extra <= 0) break
      if (base[i] >= Math.round(bounds[i].max / step)) continue
      base[i]++
      extra--
    }
    base.forEach((n, i) => {
      // For example, 3 * 0.1 exceeds 0.3 by one ulp. Keep the result reusable
      // as input to the next fit without violating an exact design bound.
      if (!bands[i].locked) widths[i] = bounded(n * step, bounds[i])
    })
    remaining = residual(
      targetWidth,
      widths.reduce((sum, w) => sum + w, 0),
    )
  }
  return { widths, remaining, fits: remaining === 0 }
}

/** Shift an internal edge to the right by delta, preserving the pair's total width. */
export function moveStreetDivider(bands: readonly StreetBand[], leftIndex: number, delta: number): number[] {
  if (!Number.isInteger(leftIndex) || leftIndex < 0 || leftIndex + 1 >= bands.length || !Number.isFinite(delta))
    throw new RangeError('Expected an interior divider and a finite shift.')
  const bounds = bands.map(limits)
  const widths = bands.map((band) => band.width)
  const right = leftIndex + 1
  const a = widths[leftIndex]
  const b = widths[right]
  const low = Math.max(bounds[leftIndex].min - a, b - bounds[right].max)
  const high = Math.min(bounds[leftIndex].max - a, b - bounds[right].min)
  const shift = Math.max(low, Math.min(high, delta))
  widths[leftIndex] = bounded(a + shift, bounds[leftIndex])
  widths[right] = bounded(b - shift, bounds[right])
  return widths
}

/** Already-reserved horizontal footprint including any host-defined margins. */
export interface StreetReservation {
  center: number
  radius: number
}

/** Signed horizontal gap to the nearest reservation or edge. Negative values mean an overlap. */
export function streetClearance(width: number, candidate: StreetReservation, reserved: readonly StreetReservation[]) {
  const { center, radius } = candidate
  distance(radius)
  if (!Number.isFinite(center)) throw new RangeError('Expected a finite position.')
  return reserved.reduce(
    (gap, other) => {
      if (!Number.isFinite(other.center)) throw new RangeError('Expected a finite position.')
      return Math.min(gap, Math.abs(other.center - center) - distance(other.radius) - radius)
    },
    Math.min(center, distance(width) - center) - radius,
  )
}

/** Return the centre of the widest available gap, or null when none can hold this radius. */
export function findStreetSlot(width: number, radius: number, reserved: readonly StreetReservation[]): number | null {
  distance(width)
  distance(radius)
  const intervals = reserved.map((other) => {
    const r = distance(other.radius)
    if (!Number.isFinite(other.center)) throw new RangeError('Expected a finite position.')
    return { start: Math.max(0, other.center - r), end: Math.min(width, other.center + r) }
  })
  intervals.push({ start: width, end: width })
  let edge = 0
  let best = -1
  let center = null
  for (const { start, end } of intervals.sort((a, b) => a.start - b.start)) {
    if (start > end) continue
    const gap = start - edge
    if (gap > best && residual(gap, radius * 2) >= 0) {
      best = gap
      center = edge + gap / 2
    }
    edge = Math.max(edge, end)
  }
  return center
}
