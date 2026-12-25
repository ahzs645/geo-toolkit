/** What ArcGIS writes of an item in its own metadata format, the parts that its Item Description shows. */
import { each, inside } from './domains.js'

/** Plain text, without the HTML that ArcGIS keeps a summary, a description and use limitations in. */
export type ItemMetadata = {
  title?: string
  tags?: string[]
  summary?: string
  description?: string
  credits?: string
  useLimitations?: string
}
/** The text of HTML: a line for each block, and entities as their characters. */
const text = (html: string | null) =>
  (html ?? '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&') // prettier-ignore
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n\s*/g, '\n')
    .trim()

/** Reads the metadata document of a geodatabase item or of an `.shp.xml` file. Null where it says none of this. */
export function readItemMetadata(xml: string): ItemMetadata | null {
  const title = text(inside(xml, 'resTitle'))
  const keys = each(xml, 'searchKeys').flatMap((list) =>
    each(list, 'keyword').map((key) => text(inside(key, 'keyword'))),
  )
  const tags = [...new Set(keys.filter(Boolean))]
  const [summary, description, credits] = ['idPurp', 'idAbs', 'idCredit'].map((tag) => text(inside(xml, tag)))
  const useLimitations = text(inside(xml, 'useLimit'))
  const found = {
    ...(title && { title }),
    ...(tags.length && { tags }),
    ...(summary && { summary }),
    ...(description && { description }),
    ...(credits && { credits }),
    ...(useLimitations && { useLimitations }),
  }
  return Object.keys(found).length ? found : null
}
