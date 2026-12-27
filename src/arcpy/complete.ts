import type { SystemTool } from './system-tools/index.js'

/** A function of arcpy, by the name that comes after `arcpy.`: "analysis.Buffer", "da.SearchCursor", "Describe". */
export type PythonCall = { name: string; params: string[]; about?: string }
export type Completion = { text: string; about?: string }
export type Completions = {
  /** Where the word starts that a choice takes the place of. */
  from: number
  options: Completion[]
  /** The function whose brackets the caret is in, and which of its parameters comes there. */
  call?: PythonCall & { at: number }
}

/** The parameters of a `def`, as they are written, without those that only the stand-in has. */
function signature(source: string, at: number) {
  const start = source.indexOf('(', at)
  let depth = 0
  let part = ''
  const parts: string[] = []
  for (let i = start; i < source.length; i++) {
    const c = source[i]
    if ('([{'.includes(c) && ++depth === 1) continue
    if (')]}'.includes(c) && --depth === 0) break
    if (c === ',' && depth === 1) {
      parts.push(part)
      part = ''
    } else part += c
  }
  return [...parts, part]
    .map((p) => p.trim().replace(/\s+/g, ' '))
    .filter((p) => p && !/^(self|\*|\/|_\w*(=.*)?)$/.test(p))
}
/** Every function the stand-in has, with the parameters of its tools as ArcGIS names them. */
export function pythonCalls(python: Record<string, string>, tools: readonly SystemTool[]): PythonCall[] {
  const calls = new Map<string, PythonCall>()
  const add = (call: PythonCall) => {
    if (!calls.has(call.name.toLowerCase())) calls.set(call.name.toLowerCase(), call)
  }
  for (const { call, params, about } of tools)
    add({ name: call, about, params: params.map((p) => (p.optional ? p.name + '=None' : p.name)) })
  for (const source of Object.values(python))
    for (const found of source.matchAll(/^@tool\(\s*((?:"[\w.]+"\s*,?\s*)+)[^\n]*\n(?:@[^\n]*\n)*(?=def )/gm))
      for (const [, name] of found[1].matchAll(/"([\w.]+)"/g))
        // ModelBuilder's own tools are not in arcpy.
        if (!name.startsWith('mb.')) add({ name, params: signature(source, found.index + found[0].length) })
  const main = python['arcpy/__init__.py'] ?? ''
  const words = (text = '') => text.split(/\s+/).filter((word) => word && !word.startsWith('_'))
  const own = (name: string, prefix: string) => {
    for (const source of Object.values(python)) {
      const at = new RegExp(`^(?:def ${name}\\(|class ${name}\\b)`, 'm').exec(source)
      if (!at) continue
      const start = at[0].startsWith('def') ? at.index : source.indexOf('def __init__(', at.index)
      const next = source.slice(at.index + 1).search(/^\S/m)
      const inside = start >= 0 && (at[0].startsWith('def') || next < 0 || start < at.index + 1 + next)
      return add({ name: prefix + name, params: inside ? signature(source, start) : [] })
    }
    add({ name: prefix + name, params: [] })
  }
  for (const name of words(/^__all__ = """([\s\S]*?)"""/m.exec(main)?.[1])) own(name, '')
  for (const name of words(/^_DA = "([^"]*)"/m.exec(main)?.[1])) own(name, 'da.')
  return [...calls.values()].sort((a, b) => a.name.localeCompare(b.name))
}

const python =
  'False None True and as assert break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield abs all any bool dict enumerate float format int isinstance len list max min open print range round set sorted str sum tuple type zip'.split(
    ' ',
  )
/** The last quote that is still open before the caret, and the brackets that are. */
function openAt(before: string): { comment?: true; text?: number; brackets: { at: number; commas: number }[] } {
  const brackets: { at: number; commas: number }[] = []
  let quote = ''
  let start = 0
  for (let i = 0; i < before.length; i++) {
    const c = before[i]
    if (quote) {
      if (c === '\\') i++
      else if (before.startsWith(quote, i)) {
        i += quote.length - 1
        quote = ''
      } else if (c === '\n' && quote.length === 1) quote = ''
    } else if (c === '#') {
      const end = before.indexOf('\n', i)
      if (end < 0) return { comment: true, brackets }
      i = end
    } else if (c === '"' || c === "'") {
      quote = before.startsWith(c.repeat(3), i) ? c.repeat(3) : c
      i += quote.length - 1
      start = i + 1
    } else if ('([{'.includes(c)) brackets.push({ at: i, commas: 0 })
    else if (')]}'.includes(c)) brackets.pop()
    else if (c === ',' && brackets.length) brackets.at(-1)!.commas++
  }
  return { ...(quote ? { text: start } : {}), brackets }
}
/**
 * What can follow at the caret in a piece of Python: the modules, tools and functions of arcpy, names used before, and in
 * quotes the names of layers. `text` ends at the caret.
 */
export function complete(
  text: string,
  calls: readonly PythonCall[],
  { layers = [], settings = [] }: { layers?: readonly string[]; settings?: readonly string[] } = {},
): Completions {
  const { comment, text: quoted, brackets } = openAt(text)
  const from = text.length - /\w*$/.exec(text)![0].length
  if (comment) return { from, options: [] }
  const bracket = brackets.at(-1)
  const called = bracket && /(?:^|[^\w.])arcpy\.([\w.]+)\s*$/.exec(text.slice(0, bracket.at))?.[1]
  const plain = (name: string) => name.toLowerCase()
  // Tools also go by arcpy.Buffer_analysis.
  const [, tool, box] = /^(\w+)_(\w+)$/.exec(called || '') ?? []
  const call = called
    ? calls.find((c) => plain(c.name) === plain(called) || (tool && plain(c.name) === plain(box + '.' + tool)))
    : undefined
  const said = call ? { call: { ...call, at: bracket!.commas } } : {}
  const like = (word: string, all: Iterable<Completion>) => {
    const seen = new Set<string>()
    return [...all].filter(
      ({ text: t }) => plain(t).startsWith(plain(word)) && t !== word && !seen.has(t) && seen.add(t),
    )
  }
  if (quoted !== undefined) {
    const word = text.slice(quoted)
    return {
      from: quoted,
      options: /[\n]/.test(word)
        ? []
        : like(
            word,
            layers.map((name) => ({ text: name })),
          ),
      ...said,
    }
  }
  const path = /(?:^|[^\w.])arcpy((?:\.\w*)+)$/.exec(text)?.[1].slice(1).split('.')
  if (path) {
    const word = path.at(-1)!
    const inside = path.slice(0, -1).map(plain).join('.')
    if (inside === 'env')
      return {
        from,
        options: like(
          word,
          settings.map((name) => ({ text: name })),
        ),
        ...said,
      }
    const members: Completion[] = calls
      .filter((c) => plain(c.name).split('.').slice(0, -1).join('.') === inside)
      .map((c) => ({ text: c.name.split('.').at(-1)!, about: `(${c.params.join(', ')})` }))
    const modules = inside
      ? []
      : [...new Set(calls.flatMap((c) => (c.name.includes('.') ? [c.name.split('.')[0]] : []))), 'env']
    return {
      from,
      options: like(word, [...modules.sort().map((name) => ({ text: name, about: 'module' })), ...members]),
      ...said,
    }
  }
  const word = text.slice(from)
  if (!word || /\d/.test(word[0]) || text[from - 1] === '.') return { from, options: [], ...said }
  const named = [...text.slice(0, from).matchAll(/[A-Za-z_]\w+/g)].map(([name]) => ({ text: name }))
  const parameters = call
    ? call.params.map((p) => ({ text: p.replace(/[=:].*$/, '') + '=' })).filter((p) => !p.text.startsWith('*'))
    : []
  return {
    from,
    options: like(word, [
      ...parameters,
      { text: 'arcpy' },
      ...named.reverse(),
      ...python.map((name) => ({ text: name })),
    ]),
    ...said,
  }
}
