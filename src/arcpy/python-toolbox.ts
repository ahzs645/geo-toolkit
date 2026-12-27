import { parser } from '@lezer/python'

type SyntaxNode = ReturnType<typeof parser.parse>['topNode']

/**
 * Reads the tools and parameter forms a Python toolbox (.pyt) declares. The source is parsed and
 * followed by a small evaluator that knows assignments, lists, helper functions and arcpy.Parameter.
 * No Python runs. Modules that came with the toolbox are followed the same way; a value from any other import, the
 * network or the machine is `UNKNOWN`, and so is anything computed from one.
 */
export type PythonParameter = {
  name: string
  displayName: string
  datatype: unknown
  parameterType: string
  direction: string
  multiValue: boolean
  value: unknown
  /** `filter.list`: allowed values, or for a numeric range its two ends. */
  choices: unknown[]
  range: boolean
  /** Some allowed values come from outside the file. */
  openChoices: boolean
  category: string
  /** The names of the parameters it goes by, such as the layer whose fields it lists. */
  depends: string[]
}
export type PythonTool = {
  name: string
  label: string
  description: string
  category: string
  /** Absent when the form is put together from something the file alone does not say. */
  params?: PythonParameter[]
  /** Entries in the form that could not be read. */
  missing: number
}
export type PythonToolbox = {
  label: string
  tools: PythonTool[]
  /** Tools it lists whose classes are in none of the files here. */
  unread: number
}

const UNKNOWN = Symbol('unknown')
const STEPS = 400_000
const DEPTH = 60
const ITEMS = 5_000

class Scope {
  readonly names = new Map<string, unknown>()
  constructor(readonly parent?: Scope) {}
  get(name: string): unknown {
    return this.names.has(name) ? this.names.get(name) : this.parent ? this.parent.get(name) : UNKNOWN
  }
}
class Func {
  constructor(
    readonly params: SyntaxNode | null,
    readonly body: SyntaxNode,
    readonly scope: Scope,
    readonly kind: 'function' | 'lambda',
    readonly decorator = '',
    /** The reader of the file it stands in. */
    readonly home?: Reader,
  ) {}
}
class Klass {
  readonly attributes = new Scope()
  constructor(
    readonly name: string,
    readonly bases: unknown[],
  ) {}
  find(name: string, depth = 0): unknown {
    if (this.attributes.names.has(name)) return this.attributes.names.get(name)
    if (depth < 20)
      for (const base of this.bases)
        if (base instanceof Klass) {
          const value = base.find(name, depth + 1)
          if (value !== UNKNOWN) return value
        }
    return UNKNOWN
  }
}
/** An instance, a parameter, or a parameter's filter. Attributes never set read as unknown. */
class Instance {
  readonly attributes = new Map<string, unknown>()
  constructor(readonly type: Klass | 'Parameter' | 'Filter') {}
}
class Bound {
  constructor(
    readonly self: unknown,
    readonly method: Func | string,
  ) {}
}
/** An imported file. */
class Module {
  constructor(
    readonly path: string,
    readonly globals: Scope,
  ) {}
}
class Return {
  constructor(readonly value: unknown) {}
}
class Raised {}
class Exhausted extends Error {}
const LEAVE = Symbol('break')
const NEXT = Symbol('continue')
type Signal = Return | typeof LEAVE | typeof NEXT | undefined

const isText = (v: unknown): v is string => typeof v === 'string'
const nodes = (node: SyntaxNode) => {
  const found: SyntaxNode[] = []
  for (let c = node.firstChild; c; c = c.nextSibling) if (c.name !== 'Comment') found.push(c)
  return found
}
/** Splits a node's children at commas, as in an argument list or an unparenthesised tuple. */
const split = (items: SyntaxNode[]) => {
  const parts: SyntaxNode[][] = [[]]
  for (const item of items)
    if (item.name === ',') parts.push([])
    else parts.slice(-1)[0].push(item)
  return parts.filter((p) => p.length)
}
const inside = (node: SyntaxNode) => nodes(node).filter((c) => !['(', ')', '[', ']', '{', '}'].includes(c.name))

function truth(v: unknown): boolean | typeof UNKNOWN {
  if (v === UNKNOWN) return UNKNOWN
  if (Array.isArray(v)) return v.length > 0
  return v instanceof Map ? v.size > 0 : !!v
}
/** Doubling a list or text in a loop would otherwise use up the browser's memory in a few steps. */
function bounded<T extends unknown[] | string>(v: T): T {
  if (v.length > (isText(v) ? 100_000 : ITEMS)) throw new Exhausted()
  return v
}
function print(v: unknown): string | typeof UNKNOWN {
  if (isText(v)) return v
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return v ? 'True' : 'False'
  return v === null ? 'None' : UNKNOWN
}
function iterate(v: unknown): unknown[] | typeof UNKNOWN {
  if (Array.isArray(v)) return [...v]
  if (isText(v)) return [...v]
  if (v instanceof Map) return [...v.keys()]
  return UNKNOWN
}
function unquote(source: string): string | typeof UNKNOWN {
  const m = /^([a-zA-Z]*)('''|"""|'|")([\s\S]*)\2$/.exec(source)
  if (!m || /b/i.test(m[1])) return UNKNOWN
  if (/r/i.test(m[1])) return m[3]
  return unescape(m[3])
}
function unescape(text: string) {
  const plain: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', '\n': '' }
  return text.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|([\s\S]))/g, (all, x?: string, u?: string, c?: string) =>
    x || u ? String.fromCharCode(parseInt((x ?? u)!, 16)) : (plain[c!] ?? all),
  )
}

// Functions that leave a list handed to them as it was. Those without a case below return an unknown.
const builtins = new Set(
  'str int float bool list tuple set len range zip enumerate dict sorted reversed getattr print repr type isinstance hasattr any all map filter next iter min max sum abs round super open'.split(
    ' ',
  ),
)

/** The files a toolbox came with, by path, and those read so far. */
class Library {
  readonly read = new Map<string, Module>()
  steps = 0
  depth = 0
  exhausted = 0
  constructor(readonly files: Readonly<Record<string, string>>) {}
  /** The file or folder `a.b` names, beside the one that asks for it or below the folder an import starts from. */
  find(name: string, from: string): string | undefined {
    const paths = Object.keys(this.files)
    const parts = from.split('/').slice(0, -1)
    const dots = /^\.*/.exec(name)![0].length
    const rest = name.slice(dots).split('.').filter(Boolean)
    if (dots) parts.splice(parts.length - (dots - 1))
    const at = [...parts, ...rest].join('/')
    const is = (p: string) => p === at + '.py' || p === at + '/__init__.py' || p.startsWith(at + '/')
    if (paths.some(is)) return this.files[at + '.py'] === undefined ? at : at + '.py'
    if (dots || !rest.length) return
    // A folder the toolbox adds to sys.path itself.
    const ends = paths.filter((p) => p.endsWith('/' + rest.join('/') + '.py'))
    return ends.length === 1 ? ends[0] : undefined
  }
  load(path: string): Module {
    const known = this.read.get(path)
    if (known) return known
    const file = path.endsWith('.py') ? path : path + '/__init__.py'
    const reader = new Reader(lines(this.files[file] ?? ''), file, this)
    const made = new Module(path, reader.globals)
    this.read.set(path, made)
    reader.file()
    return made
  }
}
const lines = (source: string) => source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')

class Reader {
  readonly globals = new Scope()
  constructor(
    private readonly source: string,
    private readonly path: string,
    readonly library: Library,
  ) {
    this.globals.names.set('__name__', '__toolbox__')
  }
  /** Reads the whole file. A line that fails, or that this reader does not follow, leaves its names unknown. */
  file() {
    for (const item of nodes(parser.parse(this.source).topNode)) {
      // One endless loop should not cost the rest of the file.
      if (this.library.exhausted < 5) this.library.steps = 0
      this.attempt(() => this.block([item], this.globals))
    }
  }
  attempt<T>(read: () => T): T | undefined {
    try {
      return read()
    } catch (error) {
      if (error instanceof Exhausted) this.library.exhausted++
      return undefined
    }
  }
  /** Gives the names of an import statement what they stand for, where the file is here. */
  private imported(node: SyntaxNode, scope: Scope) {
    const text = this.text(node)
      .replace(/#.*$/gm, '')
      .replace(/[()\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const from = /^from ([\w. ]+?) import (.+)$/.exec(text)
    const module = (name: string) => {
      const path = this.library.find(name.replace(/ /g, ''), this.path)
      return path === undefined ? undefined : this.library.load(path)
    }
    const source = from ? module(from[1]) : undefined
    for (const part of (from ? from[2] : text.replace(/^import /, '')).split(',')) {
      const [name, as] = part.trim().split(' as ')
      if (!from) {
        const whole = module(name)
        scope.names.set(as ?? name.split('.')[0], (as ? whole : whole && module(name.split('.')[0])) ?? UNKNOWN)
      } else if (name !== '*') scope.names.set(as ?? name, this.within(source, name))
      else for (const [key, value] of source?.globals.names ?? []) if (!key.startsWith('_')) scope.names.set(key, value)
    }
  }
  /** A name of an imported file: its own, or a file below its folder. */
  private within(module: Module | undefined, name: string): unknown {
    if (!module) return UNKNOWN
    if (module.globals.names.has(name)) return module.globals.names.get(name)
    const path = module.path.endsWith('.py') ? undefined : this.library.find('.' + name, module.path + '/__init__.py')
    return path === undefined ? UNKNOWN : this.library.load(path)
  }
  private text(node: SyntaxNode) {
    return this.source.slice(node.from, node.to)
  }
  private step() {
    if (++this.library.steps > STEPS) throw new Exhausted()
  }

  block(items: SyntaxNode[], scope: Scope): Signal {
    for (const item of items) {
      const signal = this.statement(item, scope)
      if (signal) return signal
    }
  }
  private body(node: SyntaxNode, scope: Scope) {
    return this.block(
      nodes(node).filter((c) => c.name !== ':'),
      scope,
    )
  }
  private statement(node: SyntaxNode, scope: Scope): Signal {
    this.step()
    const items = nodes(node)
    switch (node.name) {
      case 'StatementGroup':
        return this.block(
          items.filter((c) => c.name !== ';'),
          scope,
        )
      case 'ExpressionStatement':
        for (const item of items) this.value(item, scope)
        return
      case 'AssignStatement': {
        const parts: SyntaxNode[][] = [[]]
        for (const item of items)
          if (item.name === 'AssignOp') parts.push([])
          else if (item.name !== 'TypeDef') parts.slice(-1)[0].push(item)
        if (parts.length < 2) return
        const value = this.list(parts.pop()!, scope)
        for (const target of parts) this.assign(target, value, scope)
        return
      }
      case 'UpdateStatement': {
        const [target, , ...rest] = items
        const op = this.text(items[1]).slice(0, -1)
        const current = this.value(target, scope)
        const value = this.list(rest, scope)
        // A list grows in place, as it does in Python, so every name for it sees the new entries.
        if (op === '+' && Array.isArray(current)) {
          const more = iterate(value)
          if (more === UNKNOWN) current.push(UNKNOWN)
          else current.push(...more)
          bounded(current)
        } else this.assign([target], this.binary(op, current, value), scope)
        return
      }
      case 'ReturnStatement':
        return new Return(items.length > 1 ? this.list(items.slice(1), scope) : null)
      case 'BreakStatement':
        return LEAVE
      case 'ContinueStatement':
        return NEXT
      case 'RaiseStatement':
        throw new Raised()
      case 'IfStatement': {
        for (let i = 0; i < items.length; i++) {
          if (items[i].name === 'else') return this.body(items[i + 1], scope)
          if (items[i].name !== 'if' && items[i].name !== 'elif') continue
          const test = truth(this.value(items[i + 1], scope))
          const branch = items[i + 2]
          // Where the answer depends on the machine, read the branch unless it would leave the function.
          if (test === UNKNOWN) {
            if (nodes(branch).some((c) => ['ReturnStatement', 'RaiseStatement'].includes(c.name))) continue
            return this.body(branch, scope)
          }
          if (test) return this.body(branch, scope)
        }
        return
      }
      case 'TryStatement': {
        const at = (name: string) => items.findIndex((c) => c.name === name)
        let signal: Signal
        try {
          signal = this.body(items[1], scope)
        } catch (error) {
          if (!(error instanceof Raised)) throw error
          const handler = at('except')
          const body = handler < 0 ? undefined : items.slice(handler).find((c) => c.name === 'Body')
          if (body) signal = this.body(body, scope)
        }
        const last = at('finally')
        return (last >= 0 ? this.body(items[last + 1], scope) : undefined) ?? signal
      }
      case 'WithStatement': {
        const as = items.findIndex((c) => c.name === 'as')
        if (as >= 0) this.assign([items[as + 1]], UNKNOWN, scope)
        return this.body(items.slice(-1)[0], scope)
      }
      case 'ForStatement': {
        const start = items.findIndex((c) => c.name === 'for')
        const middle = items.findIndex((c) => c.name === 'in')
        const end = items.findIndex((c) => c.name === 'Body')
        const values = iterate(this.list(items.slice(middle + 1, end), scope))
        if (values === UNKNOWN) return
        for (const value of values) {
          this.step()
          this.assign(items.slice(start + 1, middle), value, scope)
          const signal = this.body(items[end], scope)
          if (signal === LEAVE) break
          if (signal instanceof Return) return signal
        }
        return
      }
      case 'WhileStatement': {
        const body = items.find((c) => c.name === 'Body')!
        while (truth(this.value(items[1], scope)) === true) {
          this.step()
          const signal = this.body(body, scope)
          if (signal === LEAVE) break
          if (signal instanceof Return) return signal
        }
        return
      }
      case 'ImportStatement':
        this.imported(node, scope)
        return
      case 'DecoratedStatement': {
        const decorator = this.text(items[0]).trim().slice(1)
        this.define(items.slice(-1)[0], scope, decorator)
        return
      }
      case 'FunctionDefinition':
      case 'ClassDefinition':
        this.define(node, scope, '')
    }
  }
  private define(node: SyntaxNode, scope: Scope, decorator: string) {
    const items = nodes(node)
    const name = this.text(items.find((c) => c.name === 'VariableName')!)
    const body = items.slice(-1)[0]
    if (node.name === 'FunctionDefinition') {
      scope.names.set(
        name,
        new Func(items.find((c) => c.name === 'ParamList') ?? null, body, scope, 'function', decorator, this),
      )
      return
    }
    const list = items.find((c) => c.name === 'ArgList')
    const klass = new Klass(name, list ? this.args(list, scope).positional : [])
    const local = new Scope(scope)
    this.body(body, local)
    for (const [key, value] of local.names) klass.attributes.names.set(key, value)
    scope.names.set(name, klass)
  }
  private assign(target: SyntaxNode[], value: unknown, scope: Scope): void {
    const parts = split(target)
    if (parts.length > 1 || target.some((c) => c.name === ',')) {
      const values = iterate(value)
      parts.forEach((part, i) => this.assign(part, values === UNKNOWN ? UNKNOWN : (values[i] ?? UNKNOWN), scope))
      return
    }
    const node = target[0]
    if (!node) return
    if (node.name === 'VariableName') scope.names.set(this.text(node), value)
    else if (['TupleExpression', 'ParenthesizedExpression', 'ArrayExpression'].includes(node.name))
      this.assign(inside(node), value, scope)
    else if (node.name === 'MemberExpression') {
      const items = nodes(node)
      const owner = this.value(items[0], scope)
      const last = items.slice(-1)[0]
      if (last.name === 'PropertyName') {
        if (owner instanceof Instance) owner.attributes.set(this.text(last), value)
        else if (owner instanceof Klass) owner.attributes.names.set(this.text(last), value)
      } else {
        const index = this.subscript(last, scope)
        if (owner instanceof Map && index !== UNKNOWN) owner.set(index, value)
        else if (Array.isArray(owner) && typeof index === 'number') {
          const at = index < 0 ? owner.length + index : index
          if (at >= 0 && at < owner.length) owner[at] = value
        }
      }
    }
  }
  /** One expression, or several separated by commas, which make a tuple. */
  private list(items: SyntaxNode[], scope: Scope): unknown {
    if (!items.some((c) => c.name === ',')) return items[0] ? this.value(items[0], scope) : UNKNOWN
    return this.entries(items, scope)
  }
  private entries(items: SyntaxNode[], scope: Scope): unknown[] {
    return split(items).flatMap((part) => {
      if (part[0].name !== '*') return [this.value(part[0], scope)]
      const values = iterate(this.value(part[1], scope))
      return values === UNKNOWN ? [UNKNOWN] : values
    })
  }
  private subscript(node: SyntaxNode, scope: Scope): unknown {
    const items = inside(node)
    return items.length === 1 && items[0].name !== 'Slice' ? this.value(items[0], scope) : UNKNOWN
  }
  /** `for` clauses of a comprehension: every combination of names, or null where a source is unknown. */
  private clauses(items: SyntaxNode[], scope: Scope, visit: (scope: Scope) => void): boolean {
    this.step()
    if (!items.length) {
      visit(scope)
      return true
    }
    if (items[0].name === 'if') {
      const test = truth(this.value(items[1], scope))
      if (test === UNKNOWN) return false
      return test ? this.clauses(items.slice(2), scope, visit) : true
    }
    const start = items[0].name === 'async' ? 1 : 0
    const middle = items.findIndex((c) => c.name === 'in')
    const values = iterate(this.value(items[middle + 1], scope))
    if (values === UNKNOWN) return false
    for (const value of values) {
      const local = new Scope(scope)
      this.assign(items.slice(start + 1, middle), value, local)
      if (!this.clauses(items.slice(middle + 2), local, visit)) return false
    }
    return true
  }
  private comprehension(items: SyntaxNode[], scope: Scope): unknown {
    const at = items.findIndex((c) => c.name === 'for')
    const found: unknown[] = []
    return this.clauses(items.slice(at), scope, (local) => found.push(this.value(items[0], local))) ? found : UNKNOWN
  }
  private args(node: SyntaxNode, scope: Scope) {
    const positional: unknown[] = []
    const named = new Map<string, unknown>()
    const items = inside(node)
    if (items.some((c) => c.name === 'for')) return { positional: [this.comprehension(items, scope)], named }
    for (const part of split(items)) {
      if (part[0].name === '**') {
        const more = this.value(part[1], scope)
        if (more instanceof Map) for (const [k, v] of more) if (isText(k)) named.set(k, v)
      } else if (part[1]?.name === 'AssignOp') named.set(this.text(part[0]), this.value(part[2], scope))
      else positional.push(...this.entries(part, scope))
    }
    return { positional, named }
  }

  private value(node: SyntaxNode | undefined, scope: Scope): unknown {
    this.step()
    if (!node) return UNKNOWN
    const items = nodes(node)
    switch (node.name) {
      case 'Number': {
        const n = Number(this.text(node).replace(/_/g, ''))
        return Number.isNaN(n) ? UNKNOWN : n
      }
      case 'Boolean':
        return this.text(node) === 'True'
      case 'None':
        return null
      case 'String':
        return unquote(this.text(node))
      case 'ContinuedString': {
        const parts = items.map((c) => this.value(c, scope))
        return parts.every(isText) ? parts.join('') : UNKNOWN
      }
      case 'FormatString':
        return this.format(node, scope)
      case 'VariableName': {
        const name = this.text(node)
        const value = scope.get(name)
        return value === UNKNOWN && builtins.has(name) && !this.globals.names.has(name) ? new Bound(null, name) : value
      }
      case 'ParenthesizedExpression': {
        const inner = inside(node)
        return inner.some((c) => c.name === 'for') ? this.comprehension(inner, scope) : this.value(inner[0], scope)
      }
      case 'ArrayExpression':
      case 'TupleExpression':
      case 'SetExpression':
        return this.entries(inside(node), scope)
      case 'ArrayComprehensionExpression':
      case 'ComprehensionExpression':
      case 'SetComprehensionExpression':
        return this.comprehension(inside(node), scope)
      case 'DictionaryExpression': {
        const map = new Map<unknown, unknown>()
        for (const part of split(inside(node)))
          if (part[0].name === '**') {
            const more = this.value(part[1], scope)
            if (!(more instanceof Map)) return UNKNOWN
            for (const [k, v] of more) map.set(k, v)
          } else map.set(this.value(part[0], scope), this.value(part[2], scope))
        return map
      }
      case 'DictionaryComprehensionExpression': {
        const inner = inside(node)
        const map = new Map<unknown, unknown>()
        const at = inner.findIndex((c) => c.name === 'for')
        const known = this.clauses(inner.slice(at), scope, (local) =>
          map.set(this.value(inner[0], local), this.value(inner[2], local)),
        )
        return known ? map : UNKNOWN
      }
      case 'LambdaExpression':
        return new Func(
          items.find((c) => c.name === 'ParamList') ?? null,
          items.slice(-1)[0],
          scope,
          'lambda',
          '',
          this,
        )
      case 'ConditionalExpression': {
        const test = truth(this.value(items[2], scope))
        return test === UNKNOWN ? UNKNOWN : this.value(items[test ? 0 : 4], scope)
      }
      case 'UnaryExpression': {
        const v = this.value(items[1], scope)
        if (items[0].name === 'not') {
          const test = truth(v)
          return test === UNKNOWN ? UNKNOWN : !test
        }
        return typeof v === 'number' ? (this.text(items[0]) === '-' ? -v : v) : UNKNOWN
      }
      case 'BinaryExpression': {
        const op = items
          .slice(1, -1)
          .map((c) => this.text(c))
          .join(' ')
        const left = this.value(items[0], scope)
        if (op === 'and' || op === 'or') {
          const test = truth(left)
          if (test === UNKNOWN) return UNKNOWN
          return test === (op === 'and') ? this.value(items.slice(-1)[0], scope) : left
        }
        return this.binary(op, left, this.value(items.slice(-1)[0], scope))
      }
      case 'MemberExpression': {
        const last = items.slice(-1)[0]
        const owner = this.value(items[0], scope)
        return last.name === 'PropertyName' ? this.member(owner, this.text(last)) : this.item(owner, last, scope)
      }
      case 'CallExpression': {
        const list = items.slice(-1)[0]
        // arcpy is an import, so only its name says what is being made.
        if (/(^|\.)Parameter$/.test(this.text(items[0])) && this.value(items[0], scope) === UNKNOWN)
          return this.parameter(this.args(list, scope))
        const callee = this.value(items[0], scope)
        const { positional, named } = this.args(list, scope)
        return this.call(callee, positional, named)
      }
      default:
        return UNKNOWN
    }
  }
  private format(node: SyntaxNode, scope: Scope): unknown {
    const source = this.text(node)
    const open = /^([a-zA-Z]*)('''|"""|'|")/.exec(source)
    if (!open) return UNKNOWN
    const raw = /r/i.test(open[1])
    let at = node.from + open[0].length
    let out = ''
    const literal = (to: number) => {
      const text = this.source.slice(at, to).replace(/\{\{/g, '{').replace(/\}\}/g, '}')
      out += raw ? text : unescape(text)
    }
    for (const part of nodes(node).filter((c) => c.name === 'FormatReplacement')) {
      literal(part.from)
      at = part.to
      const inner = inside(part)
      if (inner.some((c) => c.name === 'FormatSpec' || c.name === 'FormatConversion')) return UNKNOWN
      const text = print(this.value(inner[0], scope))
      if (text === UNKNOWN) return UNKNOWN
      out += text
    }
    literal(node.to - open[2].length)
    return out
  }
  private binary(op: string, a: unknown, b: unknown): unknown {
    if (op === 'is' || op === 'is not') {
      if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN
      return (a === b) === (op === 'is')
    }
    if (op === '+' && (Array.isArray(a) || Array.isArray(b))) {
      // One unreadable half still leaves the other half's entries.
      const left = iterate(a),
        right = iterate(b)
      return bounded([...(left === UNKNOWN ? [UNKNOWN] : left), ...(right === UNKNOWN ? [UNKNOWN] : right)])
    }
    if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN
    if (op === 'in' || op === 'not in') {
      const found = isText(b)
        ? isText(a) && b.includes(a)
        : b instanceof Map
          ? b.has(a)
          : Array.isArray(b)
            ? b.includes(a)
            : UNKNOWN
      return found === UNKNOWN ? UNKNOWN : found === (op === 'in')
    }
    if (op === '==' || op === '!=') {
      if ([a, b].some((v) => typeof v === 'object' && v !== null)) return UNKNOWN
      return (a === b) === (op === '==')
    }
    if (op === '+' && isText(a) && isText(b)) return bounded(a + b)
    if (op === '%' && isText(a)) {
      const values = Array.isArray(b) ? b.map(print) : [print(b)]
      return values.every(isText) && !/%(?![sd%])/.test(a)
        ? a.replace(/%([sd%])/g, (_, c) => (c === '%' ? '%' : (values.shift() ?? '')))
        : UNKNOWN
    }
    if (op === '*' && Array.isArray(a) && typeof b === 'number')
      return a.length * b > ITEMS ? UNKNOWN : Array.from({ length: Math.max(0, b) }, () => a).flat()
    if (typeof a === 'number' && typeof b === 'number')
      switch (op) {
        case '+':
          return a + b
        case '-':
          return a - b
        case '*':
          return a * b
        case '/':
          return b ? a / b : UNKNOWN
        case '//':
          return b ? Math.floor(a / b) : UNKNOWN
        case '**':
          return a ** b
        case '<':
          return a < b
        case '>':
          return a > b
        case '<=':
          return a <= b
        case '>=':
          return a >= b
      }
    return UNKNOWN
  }
  private item(owner: unknown, node: SyntaxNode, scope: Scope): unknown {
    const slice = inside(node)[0]
    if (slice?.name === 'Slice' && (Array.isArray(owner) || isText(owner))) {
      const bounds: (number | undefined)[] = [undefined]
      for (const c of nodes(slice))
        if (c.name === ':') bounds.push(undefined)
        else {
          const v = this.value(c, scope)
          if (typeof v !== 'number') return UNKNOWN
          bounds[bounds.length - 1] = v
        }
      return bounds.length > 2 ? UNKNOWN : owner.slice(bounds[0], bounds[1])
    }
    const index = this.subscript(node, scope)
    if (owner instanceof Map) return owner.has(index) ? owner.get(index) : UNKNOWN
    return (Array.isArray(owner) || isText(owner)) && typeof index === 'number'
      ? (owner[index < 0 ? index + owner.length : index] ?? UNKNOWN)
      : UNKNOWN
  }
  private member(owner: unknown, name: string): unknown {
    if (owner instanceof Module) return this.within(owner, name)
    if (owner instanceof Instance) {
      if (owner.attributes.has(name)) return owner.attributes.get(name)
      if (owner.type === 'Parameter' && name === 'filter') {
        const filter = new Instance('Filter')
        owner.attributes.set('filter', filter)
        return filter
      }
      if (!(owner.type instanceof Klass)) return UNKNOWN
      const found = owner.type.find(name)
      if (!(found instanceof Func)) return found
      if (found.decorator === 'property') return this.call(new Bound(owner, found), [], new Map())
      return found.decorator === 'staticmethod'
        ? found
        : new Bound(found.decorator === 'classmethod' ? owner.type : owner, found)
    }
    if (owner instanceof Klass) {
      const found = owner.find(name)
      return found instanceof Func && found.decorator === 'classmethod'
        ? new Bound(owner, found)
        : name === '__name__'
          ? owner.name
          : found
    }
    if (isText(owner) || Array.isArray(owner) || owner instanceof Map) return new Bound(owner, name)
    return UNKNOWN
  }
  private parameter({ positional, named }: { positional: unknown[]; named: Map<string, unknown> }) {
    const p = new Instance('Parameter')
    ;[
      'name',
      'displayName',
      'direction',
      'datatype',
      'parameterType',
      'enabled',
      'category',
      'symbology',
      'multiValue',
    ].forEach((key, i) => {
      if (i < positional.length) p.attributes.set(key, positional[i])
    })
    for (const [key, value] of named) p.attributes.set(key, value)
    return p
  }
  call(callee: unknown, positional: unknown[], named = new Map<string, unknown>()): unknown {
    this.step()
    if (callee instanceof Klass) {
      const made = new Instance(callee)
      const init = callee.find('__init__')
      if (init instanceof Func) this.call(new Bound(made, init), positional, named)
      return made
    }
    if (callee instanceof Bound) {
      if (callee.method instanceof Func) return this.call(callee.method, [callee.self, ...positional], named)
      return callee.self === null
        ? this.builtin(callee.method, positional)
        : this.method(callee.self, callee.method, positional)
    }
    if (!(callee instanceof Func)) {
      // Something this file does not define may still change a list handed to it.
      for (const value of positional) if (Array.isArray(value)) value.push(UNKNOWN)
      return UNKNOWN
    }
    // Its text is in the file it stands in.
    if (callee.home && callee.home !== this) return callee.home.call(callee, positional, named)
    if (this.library.depth >= DEPTH) throw new Exhausted()
    const scope = new Scope(callee.scope)
    this.bind(callee, scope, [...positional], new Map(named))
    this.library.depth++
    try {
      if (callee.kind === 'lambda') return this.value(callee.body, scope)
      const signal = this.body(callee.body, scope)
      return signal instanceof Return ? signal.value : null
    } finally {
      this.library.depth--
    }
  }
  private bind(callee: Func, scope: Scope, positional: unknown[], named: Map<string, unknown>) {
    let keywordOnly = false
    for (const part of callee.params ? split(inside(callee.params)) : []) {
      if (part[0].name === '*' || part[0].name === '**') {
        if (part[1]) {
          scope.names.set(this.text(part[1]), part[0].name === '*' ? positional.splice(0) : new Map(named))
        }
        keywordOnly = true
        continue
      }
      if (part[0].name !== 'VariableName') continue
      const name = this.text(part[0])
      const at = part.findIndex((c) => c.name === 'AssignOp')
      if (!keywordOnly && positional.length) scope.names.set(name, positional.shift())
      else if (named.has(name)) {
        scope.names.set(name, named.get(name))
        named.delete(name)
      } else scope.names.set(name, at < 0 ? UNKNOWN : this.value(part[at + 1], callee.scope))
    }
  }
  private builtin(name: string, [a, b, c]: unknown[]): unknown {
    const values = iterate(a)
    switch (name) {
      case 'str':
        return a === undefined ? '' : print(a)
      case 'int':
      case 'float': {
        const n = typeof a === 'number' ? a : isText(a) && a.trim() ? Number(a) : NaN
        return Number.isNaN(n) ? UNKNOWN : name === 'int' ? Math.trunc(n) : n
      }
      case 'bool':
        return truth(a)
      case 'list':
      case 'tuple':
      case 'reversed':
      case 'sorted': {
        if (a === undefined) return []
        if (values === UNKNOWN) return UNKNOWN
        if (name === 'reversed') return values.reverse()
        if (name !== 'sorted') return values
        return values.every(isText)
          ? values.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
          : values.every((v) => typeof v === 'number')
            ? (values as number[]).sort((x, y) => x - y)
            : UNKNOWN
      }
      case 'set':
        return a === undefined ? [] : values === UNKNOWN ? UNKNOWN : [...new Set(values)]
      case 'dict':
        return a === undefined ? new Map() : a instanceof Map ? new Map(a) : UNKNOWN
      case 'len':
        return values === UNKNOWN ? UNKNOWN : values.length
      case 'range': {
        if ([a, b, c].some((v) => v !== undefined && typeof v !== 'number')) return UNKNOWN
        const [from, to, by] = (b === undefined ? [0, a, 1] : [a, b, c ?? 1]) as number[]
        const size = by ? Math.max(0, Math.ceil((to - from) / by)) : 0
        return size > ITEMS ? UNKNOWN : Array.from({ length: size }, (_, i) => from + i * by)
      }
      case 'enumerate':
        return values === UNKNOWN ? UNKNOWN : values.map((v, i) => [i + (typeof b === 'number' ? b : 0), v])
      case 'zip': {
        const lists = [a, b, c].filter((v) => v !== undefined).map(iterate)
        if (!lists.length || lists.some((v) => v === UNKNOWN)) return UNKNOWN
        const known = lists as unknown[][]
        return Array.from({ length: Math.min(...known.map((v) => v.length)) }, (_, i) => known.map((v) => v[i]))
      }
      case 'getattr': {
        const found = isText(b) ? this.member(a, b) : UNKNOWN
        return found === UNKNOWN && c !== undefined ? c : found
      }
      default:
        return UNKNOWN
    }
  }
  private method(self: unknown, name: string, args: unknown[]): unknown {
    const [a, b] = args
    if (Array.isArray(self))
      switch (name) {
        case 'append':
          self.push(a)
          return null
        case 'extend': {
          const more = iterate(a)
          self.push(...(more === UNKNOWN ? [UNKNOWN] : more))
          bounded(self)
          return null
        }
        case 'insert':
          if (typeof a === 'number') self.splice(a, 0, b)
          else self.push(UNKNOWN)
          return null
        case 'pop':
          return (typeof a === 'number' ? self.splice(a, 1)[0] : self.pop()) ?? UNKNOWN
        case 'copy':
          return [...self]
        default:
          return UNKNOWN
      }
    if (self instanceof Map)
      switch (name) {
        case 'get':
          return self.has(a) ? self.get(a) : (b ?? null)
        case 'keys':
          return [...self.keys()]
        case 'values':
          return [...self.values()]
        case 'items':
          return [...self.entries()]
        case 'update':
          if (a instanceof Map) for (const [k, v] of a) self.set(k, v)
          return null
        default:
          return UNKNOWN
      }
    if (!isText(self) || args.some((v) => v === UNKNOWN)) return UNKNOWN
    switch (name) {
      case 'lower':
        return self.toLowerCase()
      case 'upper':
        return self.toUpperCase()
      case 'title':
        return self.toLowerCase().replace(/(^|[^a-z])([a-z])/g, (all) => all.toUpperCase())
      case 'strip': {
        if (!isText(a)) return self.trim()
        let from = 0,
          to = self.length
        while (from < to && a.includes(self[from])) from++
        while (to > from && a.includes(self[to - 1])) to--
        return self.slice(from, to)
      }
      case 'replace':
        return isText(a) && a && isText(b) ? self.split(a).join(b) : UNKNOWN
      case 'split':
        return isText(a) && a ? self.split(a) : self.trim().split(/\s+/).filter(Boolean)
      case 'startswith':
        return isText(a) ? self.startsWith(a) : UNKNOWN
      case 'endswith':
        return isText(a) ? self.endsWith(a) : UNKNOWN
      case 'isalnum':
        return /^[\p{L}\p{N}]+$/u.test(self)
      case 'isdigit':
        return /^\d+$/.test(self)
      case 'join': {
        const values = iterate(a)
        return values !== UNKNOWN && values.every(isText) ? values.join(self) : UNKNOWN
      }
      case 'format': {
        let next = 0
        const values = args.map(print)
        const known = [...self.matchAll(/\{([^{}]*)\}/g)].every((m) => /^\d*$/.test(m[1]))
        return known && values.every(isText)
          ? self.replace(/\{(\d*)\}/g, (_, i: string) => values[i ? Number(i) : next++] ?? '')
          : UNKNOWN
      }
      default:
        return UNKNOWN
    }
  }
}

const known = (v: unknown) => (v === UNKNOWN || v === undefined || v === null ? undefined : v)
function toParameter(p: Instance): PythonParameter | undefined {
  const get = (key: string) => known(p.attributes.get(key))
  const word = (key: string, fallback = '') => {
    const v = get(key)
    return isText(v) ? v : fallback
  }
  const name = word('name')
  if (!name) return
  const filter = get('filter')
  const depends = get('parameterDependencies')
  const list = filter instanceof Instance ? filter.attributes.get('list') : undefined
  return {
    name,
    displayName: word('displayName', name),
    datatype: get('datatype'),
    parameterType: word('parameterType'),
    direction: word('direction'),
    multiValue: truth(p.attributes.get('multiValue')) === true,
    // `p.values = ["a", "b"]` is how several are set at once.
    value: p.attributes.has('values') ? get('values') : get('value'),
    openChoices: list === UNKNOWN || (Array.isArray(list) && list.includes(UNKNOWN)),
    range: filter instanceof Instance && filter.attributes.get('type') === 'Range',
    choices: Array.isArray(list) ? list.filter((v) => v !== UNKNOWN) : [],
    category: word('category'),
    depends: Array.isArray(depends) ? depends.map(known).filter(isText) : [],
  }
}

/** `files` are the Python files that came with the toolbox, by path: its tools can be in those. */
export function readPythonToolbox(
  source: string,
  path: string,
  files: Readonly<Record<string, string>> = {},
): PythonToolbox {
  const library = new Library(files)
  const reader = new Reader(lines(source), path, library)
  reader.file()
  const attempt = <T>(read: () => T) => reader.attempt(read)
  const make = (klass: Klass) => attempt(() => reader.call(klass, []) as Instance) ?? new Instance(klass)
  const attribute = (item: Instance, name: string) => {
    const v = item.attributes.get(name) ?? (item.type as Klass).find(name)
    return isText(v) ? v.trim() : ''
  }
  const toolbox = reader.globals.names.get('Toolbox')
  if (!(toolbox instanceof Klass))
    throw Error(
      library.exhausted ? path + ' takes too many steps to read.' : 'No Toolbox class was found in ' + path + '.',
    )
  const box = make(toolbox)
  const listed = box.attributes.get('tools') ?? toolbox.find('tools')
  const named = Array.isArray(listed) ? listed.filter((v): v is Klass => v instanceof Klass) : []
  const classes = named.length
    ? named
    : [...reader.globals.names.values()].filter(
        (v): v is Klass => v instanceof Klass && v !== toolbox && v.attributes.names.has('getParameterInfo'),
      )
  const tools = classes.map((klass): PythonTool => {
    library.steps = 0
    const tool = make(klass)
    const build = klass.find('getParameterInfo')
    const self = build instanceof Func && build.decorator === 'staticmethod' ? build : new Bound(tool, build as Func)
    const form = build instanceof Func ? attempt(() => reader.call(self, [])) : []
    // Returning nothing is how a tool says it has no parameters.
    const entries = form === null ? [] : Array.isArray(form) ? form : undefined
    const params = entries?.map((p) => (p instanceof Instance && p.type === 'Parameter' ? toParameter(p) : undefined))
    return {
      name: klass.name,
      label: attribute(tool, 'label') || klass.name,
      description: attribute(tool, 'description').replace(/\s+/g, ' '),
      category: attribute(tool, 'category'),
      params: params?.filter((p): p is PythonParameter => !!p),
      missing: params?.filter((p) => !p).length ?? 0,
    }
  })
  const unread = Array.isArray(listed) ? listed.filter((v) => v === UNKNOWN).length : 0
  return { label: attribute(box, 'label'), tools, unread }
}
