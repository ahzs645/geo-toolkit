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
  ['Vegetation Analysis', 'swir', 'nir', 'red'],
  ['Agriculture', 'swir', 'nir', 'blue'],
  ['Healthy Vegetation', 'nir', 'swir', 'blue'],
  ['Land/Water Interface', 'nir', 'swir', 'red'],
  ['Short-Wave Infrared', 'swir2', 'swir', 'red'],
  ['Bathymetric', 'red', 'green', 'coastal'],
]
/** The first band of each kind that the names tell of, counted from 1. */
function kindsIn(names: readonly string[]) {
  const at = new Map<string, number>()
  names.forEach((name, i) => {
    const kind = KINDS.find(([, pattern]) => pattern.test(name.replace(/_/g, ' ')))?.[0]
    if (kind && !at.has(kind)) at.set(kind, i + 1)
  })
  return at
}
const WORDS: Record<string, string> = { red: 'red', green: 'green', blue: 'blue', nir: 'nir', rededge: 'edge', swir: 'swir', swir1: 'swir', swir2: 'swir2' } // prettier-ignore
/**
 * The numbers of the bands an index needs, given in words such as `NIR Red` in its order, or nothing where the names of
 * the bands do not tell them all. `L`, the soil factor of SAVI, is one half.
 */
export function indexBands(order: string, names: readonly string[]): string | undefined {
  const at = kindsIn(names)
  const numbers = order.split(' ').map((word) => (word === 'L' ? 0.5 : at.get(WORDS[word.toLowerCase()] ?? '')))
  return numbers.every((n) => n !== undefined) ? numbers.join(' ') : undefined
}
/**
 * The band combinations that an image can be shown in, bands counted from 1. Which band is which is read from the names
 * where they say so. Unnamed bands are taken in the usual order of aerial photos: red, green, blue, near infrared.
 */
export function bandCombinations(names: readonly string[]): BandCombination[] {
  const at = kindsIn(names)
  if (!at.size && (names.length === 3 || names.length === 4))
    ['red', 'green', 'blue', 'nir'].slice(0, names.length).forEach((kind, i) => at.set(kind, i + 1))
  return SETS.flatMap(([name, r, g, b]) => {
    const [red, green, blue] = [r, g, b].map((kind) => at.get(kind))
    return red && green && blue ? [{ name, red, green, blue }] : []
  })
}
