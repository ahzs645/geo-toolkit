import { color, quickselect } from 'd3'
import { paletteInterpolator } from './paletteScale.js'

type Observation = number | null | undefined

export interface ContinuousScaleOptions {
  domain: readonly [number, number]
  colors: readonly string[]
  missingColor?: string
  reverse?: boolean
}

export interface ContinuousScale {
  domain: readonly [number, number]
  gradient: string
  missingColor: string
  colorForValue(value: Observation): string
  /** Write three bytes at the supplied byte offset, preserving other attributes. */
  writeRgb(target: Uint8Array, offset: number, value: Observation): void
}

/**
 * Find a display domain without changing the observations. A full extent needs
 * one pass and no scratch array. Optional quantiles use R-7 interpolation on a
 * private copy of the finite values, with no subsampling or rounding.
 */
export function numericDomain(
  values: ArrayLike<Observation>,
  [low, high]: readonly [number, number] = [0, 1],
): [number, number] | null {
  if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high > 1 || low > high)
    throw new Error('Quantiles must be ordered within 0–1.')
  const samples = low === 0 && high === 1 ? null : new Float64Array(values.length)
  let min = Infinity
  let max = -Infinity
  let count = 0
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    if (value < min) min = value
    if (value > max) max = value
    if (samples) samples[count++] = value
  }
  if (min === Infinity) return null
  if (!samples || min === max) return [min, max]
  const quantile = (p: number) => {
    if (p === 0) return min
    if (p === 1) return max
    const rank = p * (count - 1)
    const index = Math.floor(rank)
    quickselect(samples, index, 0, count - 1)
    const a = samples[index]
    if (rank === index) return a
    // Only the adjacent order statistic is needed, so the other rows stay unsorted.
    quickselect(samples, index + 1, index + 1, count - 1)
    const b = samples[index + 1]
    const fraction = rank - index
    return Number.isFinite(b - a) ? a + (b - a) * fraction : a * (1 - fraction) + b * fraction
  }
  const lower = quantile(low)
  return [lower, low === high ? lower : quantile(high)]
}

function opaqueHex(value: string) {
  // The palette parser also supports modern space-separated CSS rgb() and hsl().
  const parsed = color(value) ?? color(paletteInterpolator({ colors: [value, value] })(0.5))
  if (!parsed || parsed.opacity !== 1) throw new Error('An RGB scale requires opaque colours.')
  return parsed.formatHex()
}

/** One sRGB ramp for CSS legends, individual marks and packed point buffers. */
export function resolveContinuousScale({
  domain: [min, max],
  colors,
  missingColor = '#94a3b8',
  reverse = false,
}: ContinuousScaleOptions): ContinuousScale {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max)
    throw new Error('Data domain must be finite and ordered.')
  const absent = opaqueHex(missingColor)
  const stops = colors.map(opaqueHex)
  if (reverse) stops.reverse()
  const at = paletteInterpolator({ colors: stops })
  // Include every authored stop and the exact midpoint, even on a diverging ramp.
  const segments = stops.length - 1
  const last = segments > 0 && min !== max ? 2 * segments * Math.ceil(256 / segments) : 0
  const missing = last + 1
  const hex: string[] = []
  const bytes = new Uint8Array((missing + 1) * 3)
  for (let i = 0; i <= missing; i++) {
    const rgb = color(i === missing ? absent : at(last ? i / last : 0.5))!.rgb()
    hex.push(rgb.formatHex())
    bytes[i * 3] = rgb.r
    bytes[i * 3 + 1] = rgb.g
    bytes[i * 3 + 2] = rgb.b
  }
  const span = max - min
  const index = (value: Observation) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return missing
    if (value <= min || !last) return 0
    if (value >= max) return last
    // Halving avoids overflow when the extremes have opposite signs.
    const t = Number.isFinite(span) ? (value - min) / span : (value / 2 - min / 2) / (max / 2 - min / 2)
    return Math.round(t * last)
  }
  return {
    domain: [min, max],
    gradient: `linear-gradient(to right, ${(last ? stops : [hex[0], hex[0]]).join(', ')})`,
    missingColor: hex[missing],
    colorForValue: (value) => hex[index(value)],
    writeRgb(target, offset, value) {
      if (!Number.isInteger(offset) || offset < 0 || offset + 3 > target.length)
        throw new RangeError('RGB output needs three available bytes at an integer offset.')
      const start = index(value) * 3
      target[offset] = bytes[start]
      target[offset + 1] = bytes[start + 1]
      target[offset + 2] = bytes[start + 2]
    },
  }
}
