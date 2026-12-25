/** Domains as a geodatabase's list of items describes them, in Esri's XML. */

/** The codes come as the field holds them, so `codes.find(([code]) => code === value)` gives a value's description. */
export type CodedDomain = { name: string; codes: [code: string | number, description: string][] }

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
    hex || code ? String.fromCodePoint(hex ? parseInt(hex, 16) : Number(code)) : (entities[name] ?? all),
  )
const inside = (xml: string, tag: string) => {
  const found = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)
  return found ? plain(found[1]) : null
}

export function codedDomain(xml: string): CodedDomain | null {
  const name = inside(xml, 'DomainName')
  if (!name || !/^\s*(?:<\?[^>]*>\s*)?<(?:\w+:)?GPCodedValueDomain/.test(xml)) return null
  const codes = [...xml.matchAll(/<CodedValue(?:\s[^>]*)?>([\s\S]*?)<\/CodedValue>/g)].map(([, value]) => {
    const [, attributes = '', code = ''] = /<Code([^>]*)>([\s\S]*?)<\/Code>/.exec(value) ?? []
    const number = /:(?:short|int|long|double|float)["']/.test(attributes)
    return [number ? Number(code) : plain(code), inside(value, 'Name') ?? ''] as [string | number, string]
  })
  return { name, codes }
}

/** The name of the domain of each field that has one, from the description of a table. */
export function domainsOf(xml: string): Map<string, string> {
  const found = new Map<string, string>()
  for (const [field] of xml.matchAll(/<GPFieldInfoEx(?:\s[^>]*)?>[\s\S]*?<\/GPFieldInfoEx>/g)) {
    const [name, domain] = [inside(field, 'Name'), inside(field, 'DomainName')]
    if (name && domain) found.set(name, domain)
  }
  return found
}
