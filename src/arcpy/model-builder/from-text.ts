import type { ToolParameter, ToolValue } from '../system-tools/index.js'

/** Parts between `mark`, which stands for itself inside quotes. */
export function parts(text: string, mark: ';' | ' '): string[] {
  const found: string[] = []
  let now = ''
  let quote = ''
  for (const c of text) {
    if (quote ? c === quote : c === "'" || c === '"') {
      quote = quote ? '' : c
      if (mark === ';') now += c
    } else if (c === mark && !quote) {
      if (now || mark === ';') found.push(now)
      now = ''
    } else now += c
  }
  if (now) found.push(now)
  return found
}
const bare = (text: string) => text.trim().replace(/^(['"])(.*)\1$/, '$2')
/** A value that no form knows: text, or several. */
export const splitText = (value: unknown): ToolValue | undefined =>
  value === undefined || value === null || value === ''
    ? undefined
    : Array.isArray(value)
      ? value.map(String)
      : String(value)
/** A value as a form holds it, from the text that ArcGIS keeps. One the form does not offer is left out. */
export function valueOf(p: ToolParameter, given: unknown): ToolValue | undefined {
  if (given === undefined || given === null || given === '' || given === '#') return undefined
  const text = Array.isArray(given) ? given.map(String).join(';') : String(given)
  if (p.type === 'Boolean') return String(/^(true|1|yes)$/i.test(text) || text.toUpperCase() === p.keywords?.[0].toUpperCase())
  if (p.type === 'Value Table') return parts(text, ';').map((row) => parts(row.trim(), ' ').map((cell) => (cell === '#' ? '' : cell)))
  if (p.type === 'Field Mappings') return text
  if (p.multiple) return parts(text, ';').map(bare).filter(Boolean)
  if (!p.choices) return text
  return p.choices.find((c) => c.value.toLowerCase() === text.toLowerCase() || c.label.toLowerCase() === text.toLowerCase())?.value
} // prettier-ignore
