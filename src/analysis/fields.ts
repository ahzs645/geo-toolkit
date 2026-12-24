/** Column names of a layer's features, and names that are still free among them. */
import type { Feature, Geometry } from 'geojson'

export const fieldNames = (features: readonly Feature<Geometry | null>[]) => [
  ...new Set(features.flatMap((f) => Object.keys(f.properties ?? {}))),
]
/** `name`, or `name_1` and so on where it is taken, in capitals or not. */
export function freeName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()))
  let answer = name
  for (let i = 1; used.has(answer.toLowerCase()); i++) answer = `${name}_${i}`
  return answer
}
