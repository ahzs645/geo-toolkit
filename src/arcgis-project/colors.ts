import { many, number, numbers, text, type Cim, one } from './cim.js'

export type ProjectColor = {
  /** `#rrggbb`. */
  hex: string
  /** 0 (clear) to 1. */
  alpha: number
}

const hexOf = (parts: readonly number[]) =>
  '#' + parts.map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, '0')).join('') // prettier-ignore
/** From a hue in degrees and shares of 0 to 1. */
function fromHsv(h: number, s: number, v: number) {
  const part = (n: number) => {
    const k = (n + h / 60) % 6
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))
  }
  return [part(5), part(3), part(1)]
}
function fromHsl(h: number, s: number, l: number) {
  const v = l + s * Math.min(l, 1 - l)
  return fromHsv(h, v ? 2 * (1 - l / v) : 0, v)
}
/** From CIE L*a*b* with D50 white, by the way of XYZ, to sRGB. */
function fromLab(l: number, a: number, b: number) {
  const y = (l + 16) / 116
  const from = (t: number) => (t > 6 / 29 ? t ** 3 : 3 * (6 / 29) ** 2 * (t - 4 / 29))
  const [X, Y, Z] = [0.9642 * from(y + a / 500), from(y), 0.8249 * from(y - b / 200)]
  return [
    3.1339 * X - 1.6169 * Y - 0.4906 * Z,
    -0.9785 * X + 1.9160 * Y + 0.0333 * Z,
    0.0720 * X - 0.2290 * Y + 1.4057 * Z,
  ].map((c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055)) // prettier-ignore
}

/**
 * A CIM colour as sRGB. CMYK is turned by the plain formula, not by the press profile that ArcGIS Pro shows it with, so
 * strong inks come out a little brighter than there.
 */
export function colorOf(cim: Cim | undefined): ProjectColor | undefined {
  if (!cim) return
  const values = numbers(cim.values)
  const [a = 0, b = 0, c = 0, d = 0] = values
  const inks = [a, b, c].map((ink) => 255 * (1 - ink / 100) * (1 - d / 100))
  const kinds: Record<string, [rgb: () => number[], alphaAt: number]> = {
    CIMRGBColor: [() => [a, b, c], 3],
    CIMHSVColor: [() => fromHsv(((a % 360) + 360) % 360, b / 100, c / 100), 3],
    CIMHSLColor: [() => fromHsl(((a % 360) + 360) % 360, b / 100, c / 100), 3],
    CIMCMYKColor: [() => inks, 4],
    CIMGrayColor: [() => [a, a, a], 1],
    CIMLABColor: [() => fromLab(a, b, c), 3],
  }
  const kind = kinds[cim.type ?? '']
  if (!kind || !values.length) return
  return { hex: hexOf(kind[0]()), alpha: Math.min(1, Math.max(0, (values[kind[1]] ?? 100) / 100)) }
}

export type ProjectRamp = {
  /** `random` gives each class a colour of its own; `fixed` has a list of them; `continuous` runs from stop to stop. */
  kind: 'continuous' | 'fixed' | 'random'
  /** From 0 to 1. Empty for `random`. */
  stops: [at: number, color: ProjectColor][]
}
const mix = (from: ProjectColor, to: ProjectColor, t: number): ProjectColor => {
  const at = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
  return {
    hex: hexOf([0, 1, 2].map((i) => at(from.hex, i) * (1 - t) + at(to.hex, i) * t)),
    alpha: from.alpha * (1 - t) + to.alpha * t,
  }
}
/** Hue, saturation and value of a colour, for the ramps that go round the colour wheel. */
function toHsv({ hex }: ProjectColor) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const v = Math.max(r, g, b)
  const span = v - Math.min(r, g, b)
  const h = !span ? 0 : v === r ? ((g - b) / span + 6) % 6 : v === g ? (b - r) / span + 2 : (r - g) / span + 4
  return [h * 60, v ? span / v : 0, v]
}
const polarSteps = 8
export function rampOf(cim: Cim | undefined): ProjectRamp | undefined {
  if (!cim) return
  if (cim.type === 'CIMRandomHSVColorRamp') return { kind: 'random', stops: [] }
  if (cim.type === 'CIMFixedColorRamp') {
    const colors = many(cim.colors).flatMap((color) => colorOf(color) ?? [])
    return colors.length ? { kind: 'fixed', stops: colors.map((color, i) => [colors.length > 1 ? i / (colors.length - 1) : 0, color]) } : undefined // prettier-ignore
  }
  if (cim.type === 'CIMMultipartColorRamp') {
    const parts = many(cim.colorRamps).flatMap((part) => rampOf(part) ?? [])
    const weights = numbers(cim.weights)
    const shares = parts.map((_, i) => weights[i] || 1)
    const whole = shares.reduce((sum, share) => sum + share, 0)
    let from = 0
    const stops = parts.flatMap((part, i) => {
      const own = part.stops.map(([at, color]): [number, ProjectColor] => [(from + at * shares[i]) / whole, color])
      from += shares[i]
      return own
    })
    // Where one part ends in the colour the next begins with, once is enough.
    const once = stops.filter(([at, color], i) => !i || at !== stops[i - 1][0] || color.hex !== stops[i - 1][1].hex)
    return once.length
      ? { kind: parts.some((p) => p.kind === 'random') ? 'random' : 'continuous', stops: once }
      : undefined
  }
  const from = colorOf(one(cim.fromColor))
  const to = colorOf(one(cim.toColor))
  if (!from || !to) return
  if (cim.type !== 'CIMPolarContinuousColorRamp') return { kind: 'continuous', stops: [[0, from], [1, to]] } // prettier-ignore
  const [a, b] = [toHsv(from), toHsv(to)]
  let turn = b[0] - a[0]
  const direction = text(cim.polarDirection)
  // Esri's clockwise is the order of the rainbow, red to yellow to green: the hue goes up.
  if (direction === 'Clockwise' && turn < 0) turn += 360
  else if (direction === 'Counterclockwise' && turn > 0) turn -= 360
  else if (direction !== 'Clockwise' && direction !== 'Counterclockwise') {
    if (Math.abs(turn) > 180) turn -= Math.sign(turn) * 360
  }
  return {
    kind: 'continuous',
    stops: Array.from({ length: polarSteps + 1 }, (_, i): [number, ProjectColor] => {
      const t = i / polarSteps
      const [h, s, v] = [a[0] + turn * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
      return [t, { hex: hexOf(fromHsv((h + 720) % 360, s, v)), alpha: from.alpha + (to.alpha - from.alpha) * t }]
    }),
  }
}
/** The colour of a ramp at a share of 0 to 1. */
export function rampColor(ramp: ProjectRamp, share: number): ProjectColor | undefined {
  const { stops } = ramp
  if (!stops.length) return
  const after = stops.findIndex(([at]) => at >= share)
  if (after <= 0) return stops[after === 0 ? 0 : stops.length - 1][1]
  const [[low, from], [high, to]] = [stops[after - 1], stops[after]]
  return mix(from, to, high > low ? (share - low) / (high - low) : 1)
}
/** What a number property says about transparency, 0 (none) to 100 (all). */
export const transparencyOf = (cim: Cim) => Math.min(100, Math.max(0, number(cim.transparency) ?? 0))
