/** Domains as a geodatabase's list of items describes them, in Esri's XML. */
import type { FieldType } from './table.js'

/** The codes come as the field holds them, so `codes.find(([code]) => code === value)` gives a value's description. */
export type CodedDomain = { name: string; codes: [code: string | number, description: string][] }
/** The least and the most a value may be, both allowed. A date's are text, as `2024-05-01T00:00:00`. */
export type RangeDomain = { name: string; min: number | string; max: number | string }
/** A domain with what the geodatabase says of it as a whole. `fieldType` is the type of the fields it fits. */
export type GeodatabaseDomain = (CodedDomain | RangeDomain) & { description?: string; fieldType?: FieldType }

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
    hex || code ? String.fromCodePoint(hex ? parseInt(hex, 16) : Number(code)) : (entities[name] ?? all),
  )
export const inside = (xml: string, tag: string) => {
  const found = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)
  return found ? plain(found[1]) : null
}
/** Every element of a name, as it is written. The element may not hold another of its own name. */
export const each = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?</${tag}>`, 'g'))].map(([found]) => found)
/** A value that says its own type, as `<Code xsi:type='xs:short'>1</Code>`. */
export function valueIn(xml: string, tag: string): string | number | null {
  const found = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)
  if (!found) return null
  return /:(?:short|int|long|double|float)["']/.test(found[1]) ? Number(found[2]) : plain(found[2])
}

export const esriTypes: Record<string, FieldType> = {
  SmallInteger: 'int16', Integer: 'int32', BigInteger: 'int64', Single: 'float32', Double: 'float64', String: 'string',
  Date: 'datetime', DateOnly: 'date', TimeOnly: 'time', TimestampOffset: 'datetimeoffset',
} // prettier-ignore
const isDomain = (xml: string, kind: string) =>
  new RegExp(`^\\s*(?:<\\?[^>]*>\\s*)?<(?:\\w+:)?GP${kind}Domain`).test(xml)

export function codedDomain(xml: string): CodedDomain | null {
  const name = inside(xml, 'DomainName')
  if (!name || !isDomain(xml, 'CodedValue')) return null
  const codes = each(xml, 'CodedValue').map(
    (value) => [valueIn(value, 'Code') ?? '', inside(value, 'Name') ?? ''] as [string | number, string],
  )
  return { name, codes }
}
export function rangeDomain(xml: string): RangeDomain | null {
  const [name, min, max] = [inside(xml, 'DomainName'), valueIn(xml, 'MinValue'), valueIn(xml, 'MaxValue')]
  return name && min !== null && max !== null && isDomain(xml, 'Range') ? { name, min, max } : null
}
export function domainIn(xml: string): GeodatabaseDomain | null {
  const domain = codedDomain(xml) ?? rangeDomain(xml)
  if (!domain) return null
  const description = inside(xml, 'Description')
  const fieldType = esriTypes[(inside(xml, 'FieldType') ?? '').replace('esriFieldType', '')]
  return { ...domain, ...(description && { description }), ...(fieldType && { fieldType }) }
}
