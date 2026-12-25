/** The functions of Rescale by Function and what each asks for, in the order its text has them, before the four thresholds. */
const middle = ['Midpoint', 'Spread']
const ends = ['Minimum', 'Maximum']
const deviation = ['Mean multiplier', 'Standard deviation multiplier']
export const transformations: { value: string; label: string; settings: string[] }[] = [
  { value: 'EXPONENTIAL', label: 'Exponential', settings: ['Input shift', 'Base factor'] },
  { value: 'GAUSSIAN', label: 'Gaussian', settings: middle },
  { value: 'LARGE', label: 'Large', settings: middle },
  { value: 'LINEAR', label: 'Linear', settings: ends },
  { value: 'LOGARITHM', label: 'Logarithm', settings: ['Input shift', 'Factor'] },
  { value: 'LOGISTICDECAY', label: 'Logistic decay', settings: [...ends, 'Y intercept percent'] },
  { value: 'LOGISTICGROWTH', label: 'Logistic growth', settings: [...ends, 'Y intercept percent'] },
  { value: 'MSLARGE', label: 'MS Large', settings: deviation },
  { value: 'MSSMALL', label: 'MS Small', settings: deviation },
  { value: 'NEAR', label: 'Near', settings: middle },
  { value: 'POWER', label: 'Power', settings: ['Input shift', 'Exponent'] },
  { value: 'SMALL', label: 'Small', settings: middle },
  { value: 'SYMMETRICLINEAR', label: 'Symmetric linear', settings: ends },
]
export const thresholds = [
  'Lower threshold',
  'Value below threshold',
  'Upper threshold',
  'Value above threshold',
] as const
/** A transformation's text as the function and what is given for each of its settings, '' for what the tool works out. */
export function readTransformation(text: string) {
  const [name, ...rest] = text.trim().split(/\s+/)
  const kind =
    transformations.find((t) => t.value === name.toUpperCase()) ?? transformations.find((t) => t.value === 'MSSMALL')!
  const labels = [...kind.settings, ...thresholds]
  return { kind, labels, values: labels.map((_, i) => (!rest[i] || rest[i] === '#' ? '' : rest[i])) }
}
export const transformationText = (kind: string, values: string[]) =>
  [kind, ...values.map((v) => v.trim().replace(/\s+/g, '') || '#')].join(' ')
