/** Characters XML 1.0 cannot hold, even escaped: one of them, pasted with a name, makes the whole file unreadable. */
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }

/** Text for SVG or another XML file, inside an element or a quoted attribute. For popup HTML use `escapeHtml`. */
export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(NOT_XML, '')
    .replace(/[&<>"']/g, (char) => ESCAPES[char])
}
