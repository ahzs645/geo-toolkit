import { flag, given, many, number, one, text, texts, type Cim } from './cim.js'
import { plainWords } from './words.js'

/** What a click on a feature shows. */
export type ProjectPopup = {
  /** False where the map shows none for the layer. */
  on: boolean
  /** With fields in braces, `{NAME}`, and expressions as `{expression/name}`. So is `text`. Empty for the usual one. */
  title: string
  /** What it says above its fields, as plain text. */
  text?: string
  /** The fields it lists, in order. Left out where it lists those of the layer. */
  fields?: { name: string; label?: string; decimals?: number; thousands?: boolean }[]
  /** The Arcade expressions it names. */
  expressions: { name: string; title: string; expression: string }[]
  /** What else it has, by name. */
  other: string[]
}

const others: [RegExp, string][] = [
  [/Image|Chart/, 'Charts and pictures'],
  [/Attachment/, 'Attachments'],
  [/RelatedRecords/, 'Related records'],
  [/Carousel/, 'Charts and pictures'],
  [/Expression/, 'Content made by Arcade'],
]
/** What Configure Pop-ups set for a layer. Undefined for one with the usual pop-up. */
export function popupOf(layer: Cim): ProjectPopup | undefined {
  const cim = one(layer.popupInfo)
  const on = flag(layer.showPopups, true)
  if (!cim) return on ? undefined : { on, title: '', expressions: [], other: [] }
  const media = many(cim.mediaInfos)
  const tables = media.filter((m) => m.type === 'CIMTableMediaInfo')
  const lists = tables.flatMap((m) => (Array.isArray(m.fields) && !flag(m.useLayerFields) ? texts(m.fields) : []))
  const words = media.filter((m) => m.type === 'CIMTextMediaInfo').map((m) => plainWords(m.text)).filter(Boolean) // prettier-ignore
  const formats = new Map(many(cim.fieldDescriptions).map((f) => [text(f.fieldName), f]))
  return given<ProjectPopup>({
    on,
    title: plainWords(cim.title),
    text: words.join('\n\n') || undefined,
    fields: lists.length || (media.length && !tables.length) ? lists.map((name) => given({ name, label: text(formats.get(name)?.alias), decimals: number(one(formats.get(name)?.numberFormat)?.roundingValue) })) : undefined, // prettier-ignore
    expressions: many(cim.expressionInfos).flatMap((e) => (text(e.name) && text(e.expression) ? [{ name: text(e.name)!, title: text(e.title) ?? '', expression: text(e.expression)! }] : [])), // prettier-ignore
    other: [...new Set(media.flatMap((m) => (/^CIM(Text|Table)MediaInfo$/.test(m.type ?? '') ? [] : (others.find(([pattern]) => pattern.test(m.type ?? ''))?.[1] ?? 'More content'))))], // prettier-ignore
  })
}
