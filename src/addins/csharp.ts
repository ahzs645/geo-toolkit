/**
 * A reader for the part of C# that add-in code uses: classes with their fields, properties and methods, and the
 * statements and expressions in them. It only reads: nothing is compiled or run. What it does not know becomes an
 * `other` node, and a body it cannot make out throws when that body is asked for, not before.
 */
export type Expr =
  | { t: 'value'; value: string | number | boolean | null }
  | { t: 'text'; parts: (string | Expr)[] }
  | { t: 'name'; name: string }
  | { t: 'member'; on: Expr; name: string }
  | { t: 'call'; fn: Expr; args: Expr[] }
  | { t: 'index'; on: Expr; at: Expr[] }
  | { t: 'new'; type: string; args: Expr[]; set: [string, Expr][]; items: Expr[] }
  | { t: 'lambda'; params: string[]; body: Expr | Stmt[] }
  | { t: 'op'; op: string; args: Expr[] }
  | { t: 'is'; on: Expr; not: boolean; none: boolean; as?: string }
  | { t: 'choice'; test: Expr; yes: Expr; no: Expr }
  | { t: 'assign'; op: string; to: Expr; from: Expr }
  | { t: 'other'; text: string }
export type Stmt =
  | { t: 'expr'; expr: Expr }
  | { t: 'let'; name: string; init?: Expr }
  | { t: 'block'; body: Stmt[] }
  | { t: 'if'; test: Expr; yes: Stmt[]; no: Stmt[] }
  | { t: 'try'; body: Stmt[]; last: Stmt[] }
  | { t: 'for'; start: Stmt[]; test?: Expr; step: Expr[]; body: Stmt[] }
  | { t: 'each'; name: string; over: Expr; body: Stmt[] }
  | { t: 'return'; value?: Expr }
  | { t: 'leave' }
  | { t: 'other'; text: string; body: Stmt[] }
export type Method = { name: string; params: string[]; body: () => Stmt[] }
export type CodeClass = {
  name: string
  base: string[]
  methods: Method[]
  /** Fields and properties with what they start as or return. */
  members: Map<string, () => Expr | Stmt[] | undefined>
}
type Token = { k: 'id' | 'num' | 'str' | 'op' | 'end'; v: string; parts?: (string | Token[])[] }

const operators =
  '??= <<= => ?? ?. == != <= >= && || ++ -- += -= *= /= %= |= &= ^= :: -> + - * / % = < > ! ? : ; , . ( ) [ ] { } & | ^ ~ @ $'.split(
    ' ',
  )
const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', '0': '\0', a: '', b: '', f: '', v: '' }

function lex(code: string): Token[] {
  const out: Token[] = []
  let i = 0
  const at = (text: string) => code.startsWith(text, i)
  /** The text of a string that starts at its first character inside the quotes, with the holes of an interpolated one. */
  function string(verbatim: boolean, holes: boolean, close: string): Token {
    const parts: (string | Token[])[] = []
    let text = ''
    while (i < code.length) {
      if (verbatim && close === '"' && at('""')) {
        text += '"'
        i += 2
      } else if (at(close)) {
        i += close.length
        parts.push(text)
        return { k: 'str', v: holes ? '' : text, ...(holes ? { parts } : {}) }
      } else if (!verbatim && code[i] === '\\') {
        const c = code[i + 1]
        const hex = c === 'u' ? 4 : c === 'x' ? (/^[0-9a-f]{1,4}/i.exec(code.slice(i + 2, i + 6))?.[0].length ?? 0) : 0
        text += hex ? String.fromCharCode(parseInt(code.slice(i + 2, i + 2 + hex), 16)) : (escapes[c] ?? c)
        i += 2 + hex
      } else if (holes && (at('{{') || at('}}'))) {
        text += code[i]
        i += 2
      } else if (holes && code[i] === '{') {
        const from = ++i
        for (let depth = 0, quoted = false; i < code.length; i++) {
          if (code[i] === '"') quoted = !quoted
          else if (quoted) continue
          else if ('([{'.includes(code[i])) depth++
          else if (code[i] === '}' && !depth) break
          else if (')]}'.includes(code[i])) depth--
        }
        // The format after a colon is left out: it changes how a number looks, not which it is.
        const inside = code.slice(from, i++)
        const format = /^([^"?()]*?):[^:"]*$/.exec(inside)
        parts.push(text, lex(format ? format[1] : inside))
        text = ''
      } else text += code[i++]
    }
    throw Error('A string has no end.')
  }
  while (i < code.length) {
    const c = code[i]
    if (/\s/.test(c)) i++
    else if (at('//')) i = code.indexOf('\n', i) < 0 ? code.length : code.indexOf('\n', i)
    else if (at('/*')) i = code.indexOf('*/', i) < 0 ? code.length : code.indexOf('*/', i) + 2
    else if (c === '#' && !/\S/.test(code.slice(code.lastIndexOf('\n', i - 1) + 1, i)))
      i = code.indexOf('\n', i) < 0 ? code.length : code.indexOf('\n', i)
    else if (/[$@"]/.test(c) && /^(\$+@?|@\$?)?"/.test(code.slice(i, i + 4))) {
      const prefix = /^[$@]*/.exec(code.slice(i))![0]
      i += prefix.length
      const raw = /^"{3,}/.exec(code.slice(i, i + 9))?.[0]
      i += raw?.length ?? 1
      out.push(string(!!raw || prefix.includes('@'), prefix.includes('$'), raw ?? '"'))
    } else if (c === "'") {
      const end = code.indexOf("'", i + (code[i + 1] === '\\' ? 3 : 2))
      const inner = code.slice(i + 1, end)
      out.push({ k: 'str', v: inner[0] === '\\' ? (escapes[inner[1]] ?? inner[1]) : inner })
      i = end + 1
    } else if (/[A-Za-z_\u00aa-\uffff]/.test(c) || (c === '@' && /[A-Za-z_]/.test(code[i + 1]))) {
      if (c === '@') i++
      const word = /^[\w\u00aa-\uffff]+/.exec(code.slice(i, i + 200))![0]
      out.push({ k: 'id', v: word })
      i += word.length
    } else if (/\d/.test(c)) {
      const number = /^(0x[\da-f_]+|[\d_]+(\.\d[\d_]*)?(e[+-]?\d+)?)[fdmlu]*/i.exec(code.slice(i, i + 60))![0]
      const plain = number.replace(/_/g, '')
      out.push({ k: 'num', v: String(Number(/^0x/i.test(plain) ? plain : plain.replace(/[fdmlu]+$/i, ''))) })
      i += number.length
    } else {
      const op = operators.find((o) => at(o))
      if (!op) i++
      else {
        out.push({ k: 'op', v: op })
        i += op.length
      }
    }
  }
  return out
}

const words = new Set(
  'if else for foreach while do switch case return throw try catch finally using lock break continue goto yield var new await is as in out ref null true false this base typeof default nameof async delegate checked unchecked fixed unsafe const static stackalloc when where select from'.split(
    ' ',
  ),
)
const binary: string[][] = [
  ['??'],
  ['||'],
  ['&&'],
  ['|'],
  ['^'],
  ['&'],
  ['==', '!='],
  ['<', '>', '<=', '>='],
  ['+', '-'],
  ['*', '/', '%'],
]
const end: Token = { k: 'end', v: '' }

class Reader {
  constructor(
    readonly tokens: Token[],
    public i = 0,
  ) {}
  peek(n = 0) {
    return this.tokens[this.i + n] ?? end
  }
  is(v: string, n = 0) {
    const token = this.peek(n)
    return token.v === v && (token.k === 'op' || token.k === 'id')
  }
  take(v: string) {
    if (!this.is(v)) return false
    this.i++
    return true
  }
  need(v: string) {
    if (!this.take(v)) throw Error(`Expected ${v} before ${this.peek().v || 'the end'}.`)
  }
  /** Where the bracket that opens here closes. */
  match(from = this.i): number {
    let depth = 0
    for (let i = from; i < this.tokens.length; i++) {
      const { k, v } = this.tokens[i]
      if (k !== 'op') continue
      if (v === '(' || v === '[' || v === '{') depth++
      else if ((v === ')' || v === ']' || v === '}') && !--depth) return i
    }
    throw Error('A bracket has no end.')
  }
  /** Where a type that starts here ends, or -1. */
  type(from = this.i): number {
    let i = from
    if (this.tokens[i]?.v === '(' && this.tokens[i].k === 'op') {
      // A tuple.
      const close = this.match(i)
      if (!this.tokens.slice(i, close).some((t) => t.v === ',')) return -1
      return this.tail(close + 1)
    }
    for (;;) {
      const token = this.tokens[i]
      if (token?.k !== 'id' || (words.has(token.v) && token.v !== 'var')) return -1
      i++
      if (this.tokens[i]?.v === '<' && this.tokens[i].k === 'op') {
        i = this.generics(i)
        if (i < 0) return -1
      }
      const next = this.tokens[i]
      if (next?.k === 'op' && (next.v === '.' || next.v === '::')) i++
      else return this.tail(i)
    }
  }
  private tail(i: number) {
    for (;;) {
      const token = this.tokens[i]
      if (token?.k === 'op' && token.v === '?') i++
      else if (token?.k === 'op' && token.v === '[' && [']', ','].includes(this.tokens[i + 1]?.v)) {
        i++
        while (this.tokens[i]?.v === ',') i++
        if (this.tokens[i]?.v !== ']') return -1
        i++
      } else return i
    }
  }
  /** Past the <...> that opens here, or -1 when it is a comparison. */
  generics(from: number): number {
    let i = from + 1
    if (this.tokens[i]?.v === '>') return i + 1
    for (;;) {
      i = this.type(i)
      if (i < 0) return -1
      const { v, k } = this.tokens[i] ?? end
      if (k !== 'op') return -1
      if (v === ',') i++
      else if (v === '>') return i + 1
      else return -1
    }
  }

  expression(): Expr {
    const left = this.choice()
    const { k, v } = this.peek()
    if (k === 'op' && ['=', '+=', '-=', '*=', '/=', '??=', '|=', '&='].includes(v)) {
      this.i++
      return { t: 'assign', op: v, to: left, from: this.expression() }
    }
    return left
  }
  private choice(): Expr {
    const test = this.binary(0)
    if (!this.take('?')) return test
    const yes = this.expression()
    this.need(':')
    return { t: 'choice', test, yes, no: this.expression() }
  }
  private binary(level: number): Expr {
    if (level === binary.length) return this.unary()
    let left = this.binary(level + 1)
    for (;;) {
      const { k, v } = this.peek()
      if (level === 7 && k === 'id' && v === 'is') {
        this.i++
        left = this.pattern(left)
      } else if (level === 7 && k === 'id' && v === 'as') {
        this.i++
        const to = this.type()
        if (to < 0) throw Error('Expected a type.')
        this.i = this.tokens[to - 1].v === '?' ? to - 1 : to
      } else if (k === 'op' && binary[level].includes(v)) {
        this.i++
        left = { t: 'op', op: v, args: [left, this.binary(level + 1)] }
      } else return left
    }
  }
  private pattern(on: Expr): Expr {
    const not = this.take('not')
    if (this.take('null')) return { t: 'is', on, not, none: true }
    const to = this.type()
    if (to >= 0) this.i = this.tokens[to - 1].v === '?' ? to - 1 : to
    if (this.is('{')) this.i = this.match() + 1
    else if (to < 0) {
      this.unary()
      return { t: 'other', text: 'is' }
    }
    const next = this.peek()
    const as = next.k === 'id' && !words.has(next.v) && next.v !== 'and' && next.v !== 'or' ? next.v : undefined
    if (as) this.i++
    if (this.is('and') || this.is('or')) {
      this.i++
      this.pattern(on)
      return { t: 'other', text: 'is' }
    }
    return { t: 'is', on, not, none: false, as }
  }
  private unary(): Expr {
    const { k, v } = this.peek()
    if (k === 'op' && ['!', '-', '+', '~', '++', '--'].includes(v)) {
      this.i++
      return { t: 'op', op: v, args: [this.unary()] }
    }
    if (this.is('await') || this.is('ref') || this.is('out') || this.is('in')) {
      this.i++
      if (this.peek().k === 'id' && this.peek(1).k === 'id') {
        // out Type name
        const to = this.type()
        if (to >= 0 && this.tokens[to]?.k === 'id') this.i = to
      }
      return this.unary()
    }
    if (this.is('(')) {
      const close = this.match()
      const after = this.tokens[close + 1] ?? end
      const value =
        after.k === 'str' ||
        after.k === 'num' ||
        (after.k === 'id' && !['is', 'as', 'in', 'when'].includes(after.v)) ||
        (after.k === 'op' && after.v === '(')
      if (value && this.type(this.i + 1) === close) {
        this.i = close + 1
        return this.unary()
      }
    }
    return this.postfix(this.primary())
  }
  private arguments(close: string): Expr[] {
    const args: Expr[] = []
    while (!this.is(close)) {
      // A named argument keeps its place, which is where they nearly always are.
      if (this.peek().k === 'id' && this.is(':', 1)) this.i += 2
      args.push(this.expression())
      if (!this.take(',')) break
    }
    this.need(close)
    return args
  }
  private postfix(e: Expr): Expr {
    for (;;) {
      if (this.take('.') || this.take('?.') || this.take('::')) {
        if (this.take('[')) {
          e = { t: 'index', on: e, at: this.arguments(']') }
          continue
        }
        const name = this.peek()
        if (name.k !== 'id') throw Error('Expected a name.')
        this.i++
        e = { t: 'member', on: e, name: name.v }
        this.typeArguments()
      } else if (this.is('?') && this.is('[', 1)) {
        this.i += 2
        e = { t: 'index', on: e, at: this.arguments(']') }
      } else if (this.take('(')) e = { t: 'call', fn: e, args: this.arguments(')') }
      else if (this.take('[')) e = { t: 'index', on: e, at: this.arguments(']') }
      else if (this.is('!') && !this.is('=', 1)) this.i++
      else if (this.is('++') || this.is('--')) {
        const op = this.peek().v[0]
        this.i++
        e = { t: 'assign', op: op + '=', to: e, from: { t: 'value', value: 1 } }
      } else if (this.is('switch') && this.is('{', 1)) {
        this.i = this.match(this.i + 1) + 1
        e = { t: 'other', text: 'switch' }
      } else return e
    }
  }
  private typeArguments() {
    if (!this.is('<')) return
    const to = this.generics(this.i)
    const next = this.tokens[to] ?? end
    if (to > 0 && (next.k === 'end' || (next.k === 'op' && '( ) ] } : ; , . ?. == !='.split(' ').includes(next.v))))
      this.i = to
  }
  private lambda(params: string[]): Expr {
    this.need('=>')
    return { t: 'lambda', params, body: this.is('{') ? this.block() : this.expression() }
  }
  private primary(): Expr {
    const token = this.peek()
    const { k, v } = token
    if (k === 'end') throw Error('Expected a value.')
    this.i++
    if (k === 'num') return { t: 'value', value: Number(v) }
    if (k === 'str')
      return token.parts
        ? { t: 'text', parts: token.parts.map((p) => (typeof p === 'string' ? p : new Reader(p).expression())) }
        : { t: 'value', value: v }
    if (k === 'op') {
      if (v === '(') {
        const close = this.match(this.i - 1)
        if (this.tokens[close + 1]?.v === '=>') {
          // Only the names matter, each the last word of its part.
          const params = this.names(this.i, close)
          this.i = close + 1
          return this.lambda(params)
        }
        const items = this.arguments(')')
        return items.length === 1 ? items[0] : { t: 'new', type: '', args: [], set: [], items }
      }
      if (v === '[') return { t: 'new', type: '', args: [], set: [], items: this.arguments(']') }
      throw Error('Unexpected ' + v + '.')
    }
    if (v === 'null' || v === 'default') {
      if (v === 'default' && this.is('(')) this.i = this.match() + 1
      return { t: 'value', value: null }
    }
    if (v === 'true' || v === 'false') return { t: 'value', value: v === 'true' }
    if (v === 'nameof' && this.is('(')) {
      const close = this.match()
      const name = this.tokens[close - 1].v
      this.i = close + 1
      return { t: 'value', value: name }
    }
    if (v === 'typeof' && this.is('(')) {
      this.i = this.match() + 1
      return { t: 'other', text: v }
    }
    if (v === 'async' && !this.is('.')) return this.primary()
    if (v === 'delegate') {
      const params = this.is('(') ? this.names(this.i + 1, this.match()) : []
      if (params.length || this.is('(')) this.i = this.match() + 1
      return { t: 'lambda', params, body: this.block() }
    }
    if (v === 'from' && this.peek().k === 'id') {
      // A query. Nothing here follows one.
      for (let depth = 0; this.peek().k !== 'end'; this.i++) {
        const next = this.peek()
        if (next.k !== 'op') continue
        if ('([{'.includes(next.v)) depth++
        else if (')]}'.includes(next.v) && !depth--) break
        else if ((next.v === ';' || next.v === ',') && !depth) break
      }
      return { t: 'other', text: 'query' }
    }
    if (v === 'throw') return { t: 'call', fn: { t: 'name', name: 'throw' }, args: [this.expression()] }
    if (v === 'new') return this.creation()
    if (this.is('=>')) return this.lambda([v])
    this.typeArguments()
    return { t: 'name', name: v }
  }
  names(from: number, to: number): string[] {
    const names: string[] = []
    let depth = 0
    for (let i = from; i <= to; i++) {
      const { k, v } = this.tokens[i]
      if (i === to || (v === ',' && k === 'op' && !depth)) {
        if (this.tokens[i - 1]?.k === 'id' && i > from) names.push(this.tokens[i - 1].v)
      } else if (k === 'op' && '(<['.includes(v)) depth++
      else if (k === 'op' && ')>]'.includes(v)) depth--
    }
    return names
  }
  private creation(): Expr {
    let type = ''
    if (this.is('[')) this.i = this.match() + 1
    else if (this.peek().k === 'id') {
      // Arrays with a size are read as their type and then the brackets.
      let to = this.type()
      if (to < 0) throw Error('Expected a type.')
      const names = this.tokens.slice(this.i, to)
      const generic = names.findIndex((t) => t.v === '<')
      type = (generic < 0 ? names : names.slice(0, generic)).filter((t) => t.k === 'id').at(-1)!.v
      if (this.tokens[to]?.v === '[') to = this.match(to) + 1
      this.i = to
    }
    const args = this.take('(') ? this.arguments(')') : []
    const set: [string, Expr][] = []
    const items: Expr[] = []
    if (this.take('{')) {
      while (!this.is('}')) {
        if (this.peek().k === 'id' && this.is('=', 1)) {
          const name = this.peek().v
          this.i += 2
          set.push([name, this.is('{') ? this.collection() : this.expression()])
        } else items.push(this.is('{') ? this.collection() : this.expression())
        if (!this.take(',')) break
      }
      this.need('}')
    }
    return { t: 'new', type, args, set, items }
  }
  private collection(): Expr {
    this.need('{')
    return { t: 'new', type: '', args: [], set: [], items: this.arguments('}') }
  }

  block(): Stmt[] {
    this.need('{')
    const body: Stmt[] = []
    while (!this.is('}')) {
      if (this.peek().k === 'end') throw Error('A block has no end.')
      body.push(this.statement())
    }
    this.i++
    return body
  }
  private body(): Stmt[] {
    return this.is('{') ? this.block() : [this.statement()]
  }
  private declaration(): Stmt | undefined {
    if (this.is('const')) this.i++
    if (this.is('var') && this.is('(', 1)) {
      this.i = this.match(this.i + 1) + 1
      this.need('=')
      this.expression()
      this.need(';')
      return { t: 'block', body: [] }
    }
    const to = this.type()
    const name = this.tokens[to]
    const after = this.tokens[to + 1]
    if (to < 0 || name?.k !== 'id' || words.has(name.v) || after?.k !== 'op' || !'= ; ,'.split(' ').includes(after.v))
      return
    const body: Stmt[] = []
    this.i = to
    do {
      const name = this.peek().v
      this.i++
      body.push({
        t: 'let',
        name,
        init: this.take('=') ? (this.is('{') ? this.collection() : this.expression()) : undefined,
      })
    } while (this.take(','))
    return body.length === 1 ? body[0] : { t: 'other', text: ',', body }
  }
  private simple(): Stmt {
    return this.declaration() ?? { t: 'expr', expr: this.expression() }
  }
  statement(): Stmt {
    const { k, v } = this.peek()
    if (k === 'op' && v === '{') return { t: 'block', body: this.block() }
    if (this.take(';')) return { t: 'block', body: [] }
    if (k === 'id')
      switch (v) {
        case 'if': {
          this.i++
          this.need('(')
          const test = this.expression()
          this.need(')')
          const yes = this.body()
          return { t: 'if', test, yes, no: this.take('else') ? this.body() : [] }
        }
        case 'try': {
          this.i++
          const body = this.block()
          let last: Stmt[] = []
          while (this.is('catch') || this.is('finally')) {
            const final = this.peek().v === 'finally'
            this.i++
            if (this.is('(')) this.i = this.match() + 1
            if (this.take('when')) this.i = this.match() + 1
            const block = this.block()
            if (final) last = block
          }
          return { t: 'try', body, last }
        }
        case 'using':
        case 'lock':
        case 'fixed': {
          this.i++
          if (!this.take('(')) return this.statement()
          const first = this.simple()
          this.need(')')
          return { t: 'block', body: [first, ...this.body()] }
        }
        case 'foreach': {
          this.i++
          this.need('(')
          const to = this.type()
          if (this.tokens[to]?.k === 'id' && this.tokens[to + 1]?.v === 'in') {
            this.i = to + 2
            const over = this.expression()
            this.need(')')
            return { t: 'each', name: this.tokens[to].v, over, body: this.body() }
          }
          this.i = this.match(this.i - 1) + 1
          return { t: 'other', text: v, body: this.body() }
        }
        case 'for': {
          this.i++
          this.need('(')
          const start = this.is(';') ? [] : [this.simple()]
          if (!start.length || this.is(';')) this.need(';')
          const test = this.is(';') ? undefined : this.expression()
          this.need(';')
          const step = this.arguments(')')
          return { t: 'for', start, test, step, body: this.body() }
        }
        case 'while': {
          this.i++
          this.i = this.match() + 1
          return { t: 'other', text: v, body: this.body() }
        }
        case 'do': {
          this.i++
          const body = this.body()
          this.need('while')
          this.i = this.match() + 1
          this.need(';')
          return { t: 'other', text: v, body }
        }
        case 'switch': {
          this.i = this.match(this.i + 1) + 1
          const close = this.match()
          const body: Stmt[] = []
          this.i++
          while (this.i < close) {
            if (this.is('case') || (this.is('default') && this.is(':', 1))) {
              while (!this.is(':')) this.i++
              this.i++
            } else body.push(this.statement())
          }
          this.i = close + 1
          return { t: 'other', text: v, body }
        }
        case 'return':
        case 'yield': {
          this.i++
          if (v === 'yield') this.i++
          const value = this.is(';') ? undefined : this.expression()
          this.need(';')
          return { t: 'return', value }
        }
        case 'throw':
          this.i++
          if (!this.is(';')) this.expression()
          this.need(';')
          return { t: 'return' }
        case 'break':
        case 'continue':
          this.i++
          this.need(';')
          return { t: 'leave' }
      }
    // A function inside a function, or a label: its body counts where it is called, which nothing here follows.
    const to = this.type(this.is('static') || this.is('async') ? this.i + 1 : this.i)
    if (to > 0 && this.tokens[to]?.k === 'id' && !words.has(this.tokens[to].v) && this.tokens[to + 1]?.v === '(') {
      const close = this.match(to + 1)
      const params = this.names(to + 2, close)
      if (['{', '=>'].includes(this.tokens[close + 1]?.v)) {
        this.i = close + 1
        const lambda = this.is('{') ? ({ t: 'lambda', params, body: this.block() } as Expr) : this.lambda(params)
        this.take(';')
        return { t: 'let', name: this.tokens[to].v, init: lambda }
      }
    }
    const statement = this.simple()
    this.need(';')
    return statement
  }
}

const kinds = new Set(['class', 'struct', 'record', 'interface', 'enum'])
const modifiers = new Set(
  'public private protected internal static readonly const virtual override sealed abstract async new partial extern unsafe volatile required file event'.split(
    ' ',
  ),
)
function readMembers(r: Reader, close: number, name: string, base: string[], into: CodeClass[]) {
  const found: CodeClass = { name, base, methods: [], members: new Map() }
  into.push(found)
  while (r.i < close) {
    if (r.is('[')) {
      r.i = r.match() + 1
      continue
    }
    const from = r.i
    while (modifiers.has(r.peek().v)) r.i++
    if (kinds.has(r.peek().v) && r.peek(1).k === 'id') {
      readClass(r, into)
      continue
    }
    // The name is the last word before the first of these outside a type's brackets.
    let to = r.type()
    if (r.tokens[to]?.k !== 'id') {
      // A constructor has no type; an indexer or operator is of no use here.
      if (r.peek().k === 'id' && r.is('(', 1)) to = r.i
      else {
        while (r.i < close && !r.is('{') && !r.is(';') && !r.is('=>')) r.i++
        if (r.is('{')) r.i = r.match() + 1
        else skip(r, close)
        continue
      }
    }
    // Explicit interface members: Type IOne.Name
    while (r.tokens[to + 1]?.v === '.') to += 2
    const member = r.tokens[to].v
    r.i = to + 1
    if (r.is('<')) r.i = Math.max(r.i, r.generics(r.i))
    if (r.is('(')) {
      const end = r.match()
      const params = r.names(r.i + 1, end)
      r.i = end + 1
      // base(...) and where ... come before the body.
      while (r.i < close && !r.is('{') && !r.is(';') && !r.is('=>')) r.i = r.is('(') ? r.match() + 1 : r.i + 1
      const start = r.i
      if (r.is('{')) {
        r.i = r.match() + 1
        found.methods.push({ name: member, params, body: once(() => new Reader(r.tokens, start).block()) })
      } else if (r.is('=>')) {
        found.methods.push({
          name: member,
          params,
          body: once(() => [{ t: 'return', value: new Reader(r.tokens, start + 1).expression() }] as Stmt[]),
        })
        skip(r, close)
      } else r.i++
    } else if (r.is('{')) {
      const end = r.match()
      let get = r.i + 1
      while (get < end && !(r.tokens[get].v === 'get' && r.tokens[get].k === 'id')) get++
      const body = r.tokens[get + 1]?.v
      r.i = end + 1
      if (body === '{' && get < end)
        found.members.set(
          member,
          once(() => new Reader(r.tokens, get + 1).block()),
        )
      else if (body === '=>' && get < end)
        found.members.set(
          member,
          once(() => new Reader(r.tokens, get + 2).expression()),
        )
      else if (r.is('=')) {
        const start = r.i + 1
        found.members.set(
          member,
          once(() => new Reader(r.tokens, start).expression()),
        )
        skip(r, close)
      } else found.members.set(member, () => undefined)
    } else if (r.is('=') || r.is('=>')) {
      const start = r.i + 1
      found.members.set(
        member,
        once(() => new Reader(r.tokens, start).expression()),
      )
      skip(r, close)
    } else {
      found.members.set(member, () => undefined)
      if (r.i === from) r.i++
      skip(r, close)
    }
  }
}
const once = <T>(read: () => T) => {
  let kept: { value: T } | undefined
  return () => (kept ??= { value: read() }).value
}
/** Past the semicolon that ends a member. */
function skip(r: Reader, close: number) {
  while (r.i < close && !r.is(';')) r.i = r.is('{') || r.is('(') || r.is('[') ? r.match() + 1 : r.i + 1
  r.i++
}
function readClass(r: Reader, into: CodeClass[]) {
  const kind = r.peek().v
  r.i++
  if (kind === 'record' && (r.is('class') || r.is('struct'))) r.i++
  const name = r.peek().v
  r.i++
  const base: string[] = []
  while (r.peek().k !== 'end' && !r.is('{') && !r.is(';')) {
    if (r.is('(')) r.i = r.match()
    else if (r.peek().k === 'id' && !r.is('.', 1)) base.push(r.peek().v)
    r.i++
  }
  if (!r.is('{')) return void r.i++
  const close = r.match()
  r.i++
  if (kind === 'enum') into.push({ name, base, methods: [], members: new Map() })
  else readMembers(r, close, name, base, into)
  r.i = close + 1
}
/** Every class of a file, with those inside others. Throws where the brackets of the file do not match. */
export function readClasses(code: string): CodeClass[] {
  const r = new Reader(lex(code.replace(/^\uFEFF/, '')))
  const found: CodeClass[] = []
  while (r.peek().k !== 'end') {
    if (r.is('[')) r.i = r.match() + 1
    else if (r.peek().k === 'id' && kinds.has(r.peek().v) && r.peek(1).k === 'id') readClass(r, found)
    else r.i++
  }
  return found
}
