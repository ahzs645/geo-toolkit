/**
 * ArcGIS Pro writes its maps, layers and layouts as CIM ("cartographic information model") documents: as JSON since
 * 3.0, as XML before. Both come out here as the same plain objects, with the property names Esri publishes for the
 * JSON (https://github.com/Esri/cim-spec). XML has no types for numbers and booleans, so read values with the helpers.
 */
export type Cim = { type?: string; [property: string]: unknown }

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
export const decode = (text: string) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, name: string) => {
    if (name[0] !== '#') return entities[name] ?? all
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1))
    return code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

/** Names whose JSON form is not just the XML one with its first letter small. */
const renamed: Record<string, string> = {
  XMin: 'xmin',
  YMin: 'ymin',
  XMax: 'xmax',
  YMax: 'ymax',
  WKID: 'wkid',
  LatestWKID: 'latestWkid',
  WKT: 'wkt',
  URL: 'url',
}
const propertyOf = (name: string) => {
  const plain = name.slice(name.indexOf(':') + 1)
  return renamed[plain] ?? plain.charAt(0).toLowerCase() + plain.slice(1)
}

type Open = { name: string; type?: string; nil: boolean; children: [name: string, value: unknown][]; text: string }
function valueOf({ type, nil, children, text }: Open): unknown {
  if (nil) return null
  if (type?.startsWith('ArrayOf')) return children.map(([, value]) => value)
  if (!children.length && (!type || /^(string|double|int|long|short|boolean|float|dateTime)$/.test(type))) return text
  return { ...(type ? { type } : {}), ...Object.fromEntries(children) }
}

const deepest = 400
function fromXml(source: string): unknown {
  const token = /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[([^]*?)\]\]>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g // prettier-ignore
  const root: Open = { name: '', nil: false, children: [], text: '' }
  const stack = [root]
  let at = 0
  for (let m = token.exec(source); m; m = token.exec(source)) {
    const top = stack[stack.length - 1]
    if (m.index > at) top.text += decode(source.slice(at, m.index))
    at = token.lastIndex
    const [, cdata, close, open, attributes, empty] = m
    if (cdata !== undefined) top.text += cdata
    else if (open) {
      const given = Object.fromEntries(
        [...attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(([, key, a, b]) => [key.slice(key.indexOf(':') + 1), decode(a ?? b)]), // prettier-ignore
      )
      const next: Open = { name: open, type: given.type?.slice(given.type.indexOf(':') + 1), nil: given.nil === 'true', children: [], text: '' } // prettier-ignore
      if (empty) top.children.push([propertyOf(open), valueOf(next)])
      else if (stack.push(next) > deepest) throw new Error('This document is nested too deeply.')
    } else if (close) {
      if (stack.length < 2 || top.name !== close) throw new Error('This document is damaged.')
      stack.pop()
      stack[stack.length - 1].children.push([propertyOf(close), valueOf(top)])
    }
  }
  if (stack.length > 1 || !root.children.length) throw new Error('This document is damaged.')
  return root.children[0][1]
}

/** Reads one CIM document, whichever of the two it is written as. The file's extension does not say. */
export function parseCim(source: string): Cim {
  const text = source.replace(/^\uFEFF/, '').trimStart()
  const value: unknown = text[0] === '<' ? fromXml(text) : JSON.parse(text)
  if (typeof value !== 'object' || value === null) throw new Error('This document is damaged.')
  return value as Cim
}

export const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : undefined
export const number = (value: unknown): number | undefined => {
  const n = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}
/** Properties at their default are often left out, so say what that is. */
export const flag = (value: unknown, otherwise = false) =>
  value === true || value === 'true' ? true : value === false || value === 'false' ? false : otherwise
export const one = (value: unknown): Cim | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Cim) : undefined
export const many = (value: unknown): Cim[] =>
  Array.isArray(value) ? (value as unknown[]).map(one).filter((item): item is Cim => !!item) : []
export const texts = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap((item) => (item === null ? [] : [String(item)])) : []) // prettier-ignore
export const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? value.map((item) => number(item) ?? 0) : []
/** Leaves out what is undefined, so that a description holds only what was said. */
export const given = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as T
