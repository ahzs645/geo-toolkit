/**
 * A clause of SQL as a filter that any WFS 2.0 understands (OGC's Filter Encoding), so that a server leaves out what
 * a map does not want before it sends anything. Only what the standard has words for: comparisons of a field with a
 * value, LIKE, IN, BETWEEN and IS NULL, joined by AND, OR and NOT. Anything else throws, and is for the caller to do.
 */
import type { Box, LayerEpsg } from './boxes.js'
import type { WfsVersion } from './records.js'

type Token = { kind: 'number' | 'text' | 'field' | 'name' | 'sign' | 'end'; text: string }

function tokensOf(source: string): Token[] {
  const next =
    /\s*(?:(-?\d+\.?\d*(?:[eE][+-]?\d+)?|-?\.\d+)|('(?:[^']|'')*')|"([^"]+)"|([A-Za-z_][\w.]*)|(<>|!=|<=|>=|[()<>=,]))/y
  const found: Token[] = []
  while (source.slice(next.lastIndex).trim()) {
    const at = next.lastIndex
    const m = next.exec(source)
    if (!m) throw cannot(source.slice(at).trim())
    found.push(
      m[1] !== undefined
        ? { kind: 'number', text: m[1] }
        : m[2] !== undefined
          ? { kind: 'text', text: m[2].slice(1, -1).split("''").join("'") }
          : m[3] !== undefined
            ? { kind: 'field', text: m[3] }
            : m[4] !== undefined
              ? { kind: 'name', text: m[4] }
              : { kind: 'sign', text: m[5] },
    )
  }
  return [...found, { kind: 'end', text: '' }]
}
const cannot = (near: string) => new RangeError(`A WFS cannot be asked for “${near.slice(0, 40)}”.`)

const escaped = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const element = (name: string, inside: string, attributes = '') => `<fes:${name}${attributes}>${inside}</fes:${name}>`
const literal = (value: string) => element('Literal', escaped(value))

const signs: Record<string, string> = {
  '=': 'PropertyIsEqualTo',
  '<>': 'PropertyIsNotEqualTo',
  '!=': 'PropertyIsNotEqualTo',
  '<': 'PropertyIsLessThan',
  '<=': 'PropertyIsLessThanOrEqualTo',
  '>': 'PropertyIsGreaterThan',
  '>=': 'PropertyIsGreaterThanOrEqualTo',
}
const turned: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=' }

/** The clause alone, without the element around it. */
function clauseOf(source: string, fields: readonly string[]): string {
  const list = tokensOf(source)
  const known = new Map(fields.map((name) => [name.toLowerCase(), name]))
  let at = 0
  const is = (word: string) => ['name', 'sign'].includes(list[at].kind) && list[at].text.toLowerCase() === word
  const accept = (word: string) => is(word) && !!++at
  const expect = (word: string) => {
    if (!accept(word)) throw cannot(list[at].text || source)
  }
  const isField = () =>
    (list[at].kind === 'field' || list[at].kind === 'name') && known.has(list[at].text.toLowerCase())
  const field = () => {
    if (!isField()) throw cannot(list[at].text || source)
    return element('ValueReference', escaped(known.get(list[at++].text.toLowerCase())!))
  }
  const isValue = () => ['number', 'text'].includes(list[at].kind) || is('date') || is('timestamp')
  const value = () => {
    // DATE '2024-05-31' and TIMESTAMP '2024-05-31 00:00:00', the second as XML writes it.
    const time = !isField() && (accept('date') || accept('timestamp'))
    if (time ? list[at].kind !== 'text' : !isValue()) throw cannot(list[at].text || source)
    const { text } = list[at++]
    return time ? text.trim().replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d.*)$/, '$1T$2') : text
  }
  const compare = (of: string, sign: string, to: string) => element(signs[sign], of + literal(to))
  const not = (inside: string, really = true) => (really ? element('Not', inside) : inside)

  function test(): string {
    if (!isField()) {
      const first = value()
      const sign = list[at++].text
      if (!(sign in signs)) throw cannot(source)
      return compare(field(), turned[sign] ?? sign, first)
    }
    const of = field()
    if (accept('is')) {
      const no = accept('not')
      expect('null')
      return not(element('PropertyIsNull', of), no)
    }
    const no = accept('not')
    if (accept('like'))
      return not(element('PropertyIsLike', of + literal(value()), ' wildCard="%" singleChar="_" escapeChar="\\"'), no)
    if (accept('in')) {
      expect('(')
      const each = [compare(of, '=', value())]
      while (accept(',')) each.push(compare(of, '=', value()))
      expect(')')
      return not(each.length > 1 ? element('Or', each.join('')) : each[0], no)
    }
    if (accept('between')) {
      const low = element('LowerBoundary', literal(value()))
      expect('and')
      return not(element('PropertyIsBetween', of + low + element('UpperBoundary', literal(value()))), no)
    }
    const sign = list[at++].text
    if (no || !(sign in signs)) throw cannot(source)
    return compare(of, sign, value())
  }
  function clause(): string {
    if (accept('not')) return not(clause())
    if (!accept('(')) return test()
    const inner = any()
    expect(')')
    return inner
  }
  const joined = (next: () => string, word: string, name: string) => () => {
    const all = [next()]
    while (accept(word)) all.push(next())
    return all.length > 1 ? element(name, all.join('')) : all[0]
  }
  const every = joined(clause, 'and', 'And')
  const any = joined(every, 'or', 'Or')
  const whole = any()
  if (list[at].kind !== 'end') throw cannot(list[at].text)
  return whole
}

/** The filter for a clause, and for a box where one is given: a request has room for one of the two alone. */
export function filterOf(
  where: string,
  {
    fields,
    geometry,
    box,
    epsg,
    version = '2.0.0',
  }: { fields: readonly string[]; geometry?: string; box?: Box; epsg?: LayerEpsg; version?: WfsVersion },
): string {
  const clause = clauseOf(where, fields)
  if (version !== '2.0.0') return olderFilter(clause, version, box && geometry ? { geometry, box, epsg } : undefined)
  const corner = (name: string, x: number, y: number) => `<gml:${name}>${x} ${y}</gml:${name}>`
  const within = box
    ? element(
        'BBOX',
        `${geometry ? element('ValueReference', escaped(geometry)) : ''}<gml:Envelope srsName="EPSG:${epsg}">${corner('lowerCorner', box[0], box[1])}${corner('upperCorner', box[2], box[3])}</gml:Envelope>`,
      )
    : ''
  return `<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0" xmlns:gml="http://www.opengis.net/gml/3.2">${within ? element('And', within + clause) : clause}</fes:Filter>`
}

/** The same in the words of the standard before: other names for a few things, and a box written another way. */
function olderFilter(
  clause: string,
  version: WfsVersion,
  within?: { geometry: string; box: Box; epsg?: LayerEpsg },
): string {
  const old = clause
    .replace(/(<\/?)fes:ValueReference>/g, '$1ogc:PropertyName>')
    .replace(/(<\/?)fes:/g, '$1ogc:')
    // The oldest calls the letter for an escape by a shorter name.
    .replace(/ escapeChar=/g, version === '1.0.0' ? ' escape=' : ' escapeChar=')
  if (!within) return `<ogc:Filter ${OLDER}>${old}</ogc:Filter>`
  const [west, south, east, north] = within.box
  const srs = `srsName="EPSG:${within.epsg}"`
  const area =
    version === '1.0.0'
      ? `<gml:Box ${srs}><gml:coordinates>${west},${south} ${east},${north}</gml:coordinates></gml:Box>`
      : `<gml:Envelope ${srs}><gml:lowerCorner>${west} ${south}</gml:lowerCorner><gml:upperCorner>${east} ${north}</gml:upperCorner></gml:Envelope>`
  return `<ogc:Filter ${OLDER}><ogc:And><ogc:BBOX><ogc:PropertyName>${escaped(within.geometry)}</ogc:PropertyName>${area}</ogc:BBOX>${old}</ogc:And></ogc:Filter>`
}
const OLDER = 'xmlns:ogc="http://www.opengis.net/ogc" xmlns:gml="http://www.opengis.net/gml"'
