import type { ReportField, ReportRow } from './types.js'

type Value = ReportRow[string]
type Kind = ReportField['type']
type Expression = { kind: Kind; read: (row: ReportRow) => Value }
type QueryFunction = {
  name: string
  args: readonly (Kind | 'any' | 'number or string')[]
  optionalLast?: boolean
  result: Kind
  hint: string
  run: (value: Value, other: Value, last?: Value) => Value
}

// The compiler and completion menu both use this list. No user-provided function is invoked.
export const queryFunctions: QueryFunction[] = [
  { name: 'abs', args: ['number'], result: 'number', hint: 'Absolute value', run: (a) => Math.abs(a as number) },
  { name: 'round', args: ['number'], result: 'number', hint: 'Nearest integer', run: (a) => Math.round(a as number) },
  {
    name: 'int',
    args: ['number or string'],
    result: 'number',
    hint: 'Truncate decimals in a number or numeric text',
    run: (a) => {
      if (typeof a === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(a.trim())) return null
      const n = Math.trunc(Number(a))
      return Number.isSafeInteger(n) ? n : null
    },
  },
  {
    name: 'substring',
    args: ['string', 'number', 'number'],
    optionalLast: true,
    result: 'string',
    hint: 'Text from index 0 or later up to an optional end index, exclusive',
    run: (s, start, end) => {
      if (
        typeof s !== 'string' ||
        typeof start !== 'number' ||
        !Number.isInteger(start) ||
        start < 0 ||
        start > s.length
      )
        return null
      if (end === undefined) return s.slice(start)
      return typeof end === 'number' && Number.isInteger(end) && end >= start && end <= s.length
        ? s.slice(start, end)
        : null
    },
  },
  {
    name: 'lower',
    args: ['string'],
    result: 'string',
    hint: 'Convert to lowercase',
    run: (a) => (a as string).toLowerCase(),
  },
  {
    name: 'upper',
    args: ['string'],
    result: 'string',
    hint: 'Convert to uppercase',
    run: (a) => (a as string).toUpperCase(),
  },
  {
    name: 'contains',
    args: ['string', 'string'],
    result: 'boolean',
    hint: 'Text includes the second value',
    run: (a, b) => (a as string).includes(b as string),
  },
  {
    name: 'startsWith',
    args: ['string', 'string'],
    result: 'boolean',
    hint: 'Text starts with the second value',
    run: (a, b) => (a as string).startsWith(b as string),
  },
  { name: 'isNull', args: ['any'], result: 'boolean', hint: 'Test for missing data', run: (a) => a === null },
]

export const queryKeywords = ['AND', 'OR', 'NOT', 'IS', 'NULL', 'TRUE', 'FALSE']
export const queryLimit = 4096
export type QueryToken = {
  kind: 'field' | 'word' | 'string' | 'number' | 'symbol' | 'comment' | 'space' | 'error' | 'end'
  start: number
  text: string
}

/** Offsets are zero-based UTF-16 indices, the same positions a textarea uses. */
export class ReportQueryError extends Error {
  readonly offset: number
  constructor(source: string, token: QueryToken, message: string) {
    const before = source.slice(0, token.start)
    super(`${message} (line ${before.split('\n').length}, column ${token.start - before.lastIndexOf('\n')})`)
    this.name = 'ReportQueryError'
    this.offset = token.start
  }
}

/** Preserve whitespace and unfinished tokens so the editor can colour partially written queries. */
export function queryTokens(source: string): QueryToken[] {
  const tokens: QueryToken[] = []
  for (let i = 0; i < source.length; ) {
    const start = i
    const char = source[i]
    let kind: QueryToken['kind']
    if (char === '"' || char === "'" || char === '[') {
      const close = char === '[' ? ']' : char
      i++
      kind = 'error'
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
        if (source[i++] !== close) continue
        if (source[i] === close) {
          i++
          continue
        }
        kind = char === '[' ? 'field' : 'string'
        break
      }
    } else if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2)
      kind = end < 0 ? 'error' : 'comment'
      i = end < 0 ? source.length : end + 2
    } else {
      const rest = source.slice(i)
      const part =
        /^(?:\s+|\/\/[^\r\n]*|[A-Za-z_][\w.]*|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|<=|>=|==|!=|<>|[=<>(),])/.exec(
          rest,
        )?.[0]
      if (!part) kind = 'error'
      else if (/\s/.test(char)) kind = 'space'
      else if (char === '/') kind = 'comment'
      else if (/[a-z_]/i.test(char)) kind = 'word'
      else if (/[+\-.\d]/.test(char)) kind = 'number'
      else kind = 'symbol'
      i += part?.length ?? 1
    }
    tokens.push({ kind, start, text: source.slice(start, i) })
  }
  tokens.push({ kind: 'end', start: source.length, text: '' })
  return tokens
}

export function fieldReference(key: string) {
  return /^[A-Za-z_][\w.]*$/.test(key) && !queryKeywords.includes(key.toUpperCase())
    ? key
    : '[' + key.replace(/\]/g, ']]') + ']'
}

function relation(op: string, a: Value, b: Value): boolean | null {
  if (a === null || b === null) return null
  switch (op) {
    case '=':
    case '==':
      return a === b
    case '!=':
    case '<>':
      return a !== b
    case '<':
      return a < b
    case '<=':
      return a <= b
    case '>':
      return a > b
    case '>=':
      return a >= b
    default:
      throw Error('Invalid comparison')
  }
}

/**
 * Compile a filter once per query/schema. The grammar uses NOT, AND, OR in order of
 * precedence, grouping, typed comparisons, IS [NOT] NULL and the functions above.
 * Text values use single or double quotes. Double the closing quote to escape it.
 * Only true matches. Unknown comparisons stay unknown even under NOT.
 */
export function compileReportQuery(source: string, fields: readonly ReportField[]): (row: ReportRow) => boolean {
  if (source.length > queryLimit)
    throw new ReportQueryError(
      source,
      { kind: 'error', start: queryLimit, text: '' },
      `Use at most ${queryLimit} characters`,
    )
  const tokens = queryTokens(source).filter((t) => t.kind !== 'comment' && t.kind !== 'space')
  if (tokens.length === 1) return () => true
  let index = 0
  const current = () => tokens[index]
  const fail = (token: QueryToken, message: string): never => {
    throw new ReportQueryError(source, token, message)
  }
  const match = (text: string) => {
    if (current().text.toUpperCase() !== text) return false
    index++
    return true
  }
  const expect = (text: string) => {
    if (!match(text)) fail(current(), `Expected “${text}”`)
  }
  const requireBoolean = (e: Expression, t: QueryToken) => {
    if (e.kind !== 'boolean') fail(t, `Compare the ${e.kind} with a value to make a condition`)
  }

  function primary(depth: number): Expression {
    const t = current()
    if (depth > 32) return fail(t, 'Reduce nested conditions or function calls')
    if (match('(')) {
      const e = logic(depth + 1, 'OR')
      expect(')')
      return e
    }
    if (t.kind === 'error') {
      if (t.text.startsWith('/*')) return fail(t, 'Close the comment with */')
      if (t.text.startsWith('[')) return fail(t, 'Close the field name with ]')
      if (/^['"]/.test(t.text)) return fail(t, 'Close the quoted text')
      return fail(t, `Unexpected character “${t.text}”`)
    }
    if (t.kind === 'end' || t.kind === 'symbol') return fail(t, 'Expected a field, value or function')
    index++
    if (t.kind === 'number') {
      const n = Number(t.text)
      if (!Number.isFinite(n)) return fail(t, 'Use a finite number')
      return { kind: 'number', read: () => n }
    }
    if (t.kind === 'string') {
      const s = t.text.slice(1, -1).split(t.text[0].repeat(2)).join(t.text[0])
      return { kind: 'string', read: () => s }
    }
    const word = t.text.toLowerCase()
    if (word === 'true' || word === 'false') return { kind: 'boolean', read: () => word === 'true' }
    if (word === 'null') return fail(t, 'Test missing values with IS NULL or IS NOT NULL')
    if (t.kind === 'word' && match('(')) {
      const fn = queryFunctions.find((f) => f.name.toLowerCase() === word)
      if (!fn) return fail(t, `Unknown function “${t.text}”`)
      const args: Expression[] = []
      for (const type of fn.args) {
        if (fn.optionalLast && args.length === fn.args.length - 1 && current().text === ')') break
        if (args.length) expect(',')
        const start = current()
        const arg = logic(depth + 1, 'OR')
        if (type !== 'any' && (type === 'number or string' ? arg.kind === 'boolean' : arg.kind !== type))
          fail(start, `${fn.name} expects a ${type} for argument ${args.length + 1}, received a ${arg.kind}`)
        args.push(arg)
      }
      expect(')')
      return {
        kind: fn.result,
        read: (row) => {
          const a = args[0].read(row)
          const b = args[1]?.read(row) ?? null
          const last = args[2]?.read(row)
          if (fn.args[0] !== 'any' && (a === null || (args.length >= 2 && b === null) || last === null)) return null
          return fn.run(a, b, last)
        },
      }
    }
    if (queryKeywords.includes(t.text.toUpperCase())) return fail(t, 'Expected a field, value or function')
    const key = t.kind === 'field' ? t.text.slice(1, -1).replace(/\]\]/g, ']') : t.text
    let field = fields.find((f) => f.key === key)
    if (!field && t.kind === 'word') {
      const similar = fields.filter((f) => f.key.toLowerCase() === word)
      if (similar.length === 1) field = similar[0]
    }
    if (!field) return fail(t, `Unknown field “${key}”. Quote text values`)
    const { key: name, type: kind } = field
    return {
      kind,
      read: (row) => {
        if (!Object.prototype.hasOwnProperty.call(row, name)) return null
        const value = row[name]
        return typeof value === kind && (kind !== 'number' || Number.isFinite(value)) ? value : null
      },
    }
  }

  function compare(depth: number): Expression {
    const start = current()
    if (match('NOT')) {
      if (depth > 32) return fail(start, 'Reduce nested conditions')
      const e = compare(depth + 1)
      requireBoolean(e, start)
      return {
        kind: 'boolean',
        read: (row) => {
          const v = e.read(row)
          return v === null ? null : !v
        },
      }
    }
    const left = primary(depth)
    if (match('IS')) {
      const negate = match('NOT')
      expect('NULL')
      return { kind: 'boolean', read: (row) => (left.read(row) === null) !== negate }
    }
    const op = current()
    if (!['=', '==', '!=', '<>', '<', '>', '<=', '>='].includes(op.text)) return left
    index++
    const rhs = current()
    const right = primary(depth)
    if (left.kind !== right.kind) fail(rhs, `Expected a ${left.kind}, received a ${right.kind}`)
    if (left.kind === 'boolean' && !['=', '==', '!=', '<>'].includes(op.text)) fail(op, 'Use = or != for booleans')
    return { kind: 'boolean', read: (row) => relation(op.text, left.read(row), right.read(row)) }
  }

  function logic(depth: number, op: 'AND' | 'OR'): Expression {
    const next = () => (op === 'OR' ? logic(depth, 'AND') : compare(depth))
    let start = current()
    const first = next()
    const terms = [first]
    while (match(op)) {
      requireBoolean(terms[terms.length - 1], start)
      start = current()
      terms.push(next())
    }
    if (terms.length === 1) return first
    requireBoolean(terms[terms.length - 1], start)
    const decisive = op === 'OR'
    return {
      kind: 'boolean',
      read: (row) => {
        let result: boolean | null = !decisive
        for (const term of terms) {
          const value = term.read(row)
          if (value === decisive) return decisive
          if (value === null) result = null
        }
        return result
      },
    }
  }
  const result = logic(0, 'OR')
  if (current().kind !== 'end') fail(current(), `Unexpected “${current().text}”. Join conditions with AND or OR`)
  requireBoolean(result, tokens[0])
  return (row) => result.read(row) === true
}
