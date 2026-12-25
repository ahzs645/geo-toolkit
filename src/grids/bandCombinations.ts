export type BandCombination = { name: string; red: number; green: number; blue: number }

const KINDS: [kind: string, pattern: RegExp][] = [
  ['nir2', /near.?infra.?red.?(narrow|2)|nir.?2|b8a/i],
  ['nir', /near.?infra.?red|^nir|nir\b|^infra.?red/i],
  ['swir2', /(swir|short.?wave.*infra.?red).?2/i],
  ['swir', /swir|short.?wave.*infra.?red/i],
  ['edge', /red.?edge/i],
  ['coastal', /coastal|aerosol/i],
  ['red', /\bred\b|^red/i],
  ['green', /green/i],
  ['blue', /blue/i],
]
const SETS: [name: string, red: string, green: string, blue: string][] = [
  ['Natural Color', 'red', 'green', 'blue'],
  ['Color Infrared', 'nir', 'red', 'green'],
  ['Agriculture', 'swir', 'nir', 'blue'],
  ['Healthy Vegetation', 'nir', 'swir', 'blue'],
  ['Land/Water Interface', 'nir', 'swir', 'red'],
  ['Short-Wave Infrared', 'swir2', 'swir', 'red'],
]
/**
 * The band combinations that an image can be shown in, bands counted from 1. Which band is which is read from the names
 * where they say so. Unnamed bands are taken in the usual order of aerial photos: red, green, blue, near infrared.
 */
export function bandCombinations(names: readonly string[]): BandCombination[] {
  const at = new Map<string, number>()
  names.forEach((name, i) => {
    const kind = KINDS.find(([, pattern]) => pattern.test(name.replace(/_/g, ' ')))?.[0]
    if (kind && !at.has(kind)) at.set(kind, i + 1)
  })
  if (!at.size && (names.length === 3 || names.length === 4))
    ['red', 'green', 'blue', 'nir'].slice(0, names.length).forEach((kind, i) => at.set(kind, i + 1))
  return SETS.flatMap(([name, r, g, b]) => {
    const [red, green, blue] = [r, g, b].map((kind) => at.get(kind))
    return red && green && blue ? [{ name, red, green, blue }] : []
  })
}
