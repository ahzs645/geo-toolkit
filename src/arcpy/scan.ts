import { parser } from '@lezer/python'
import type { Sources, ToolCode } from './code.js'
import { packages, standard } from './modules.js'
import type { Supported } from './supported.js'

type SyntaxNode = ReturnType<typeof parser.parse>['topNode']
/** Something a tool asks of ArcGIS. */
export type Use = {
  name: string
  ok: boolean
  /** A geoprocessing tool or a cursor, rather than one of arcpy's small helpers. */
  tool: boolean
  /**
   * Why the tool can still run without it: a run leaves it out ("skipped"), it only concerns the map ("map"), or the
   * tool comes to it in some cases only, or inside a `try` ("branch").
   */
  spare?: 'skipped' | 'map' | 'branch'
  /** Where the script has it, as "12, 40". Lines of a helper module carry its name. */
  lines: string[]
  /** The step's own name, in a model. */
  label?: string
}
export type Scan = {
  uses: Use[]
  problems: string[]
  /** Fields the script reads by name from a parameter's layer, by the parameter's place in the order. */
  fields: { param: number; name: string }[]
  /** Whether it works on rasters. */
  rasters: boolean
}

const boxes = new Set(
  'analysis management conversion cartography edit ddd sa lr stats mp mapping metadata ia'.split(' '),
)
const builtins = new Set(
  (
    'abs all any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr dict dir divmod enumerate eval exec exit filter float format frozenset getattr globals hasattr hash help hex id input ' +
    'int isinstance issubclass iter len list locals map max memoryview min next object oct open ord pow print property quit range repr reversed round set setattr slice sorted staticmethod str sum super tuple type vars zip __import__ ' +
    'ArithmeticError AssertionError AttributeError BaseException Exception FileExistsError FileNotFoundError ImportError IndexError IOError KeyboardInterrupt KeyError LookupError MemoryError ModuleNotFoundError NameError ' +
    'NotImplementedError OSError OverflowError PermissionError RuntimeError StopIteration SyntaxError SystemExit TimeoutError TypeError UnicodeDecodeError UnicodeEncodeError UnicodeError UserWarning ValueError Warning ZeroDivisionError'
  ).split(' '),
)
const old = new Set(
  '_winreg ConfigParser cPickle cStringIO HTMLParser httplib Queue StringIO Tkinter tkFileDialog tkMessageBox urllib2 urlparse'.split(
    ' ',
  ),
)

/** Modules a browser cannot have or a person can bring, in plain words. */
const needs = (name: string, app: string) =>
  /^(tkinter|Tkinter|tkMessageBox|tkFileDialog|easygui|PyQt\d|PySide\d|wx)$/.test(name)
    ? 'It opens windows of its own with ' +
      name +
      ', which a script cannot do in a browser. It runs in ArcGIS Pro; here its questions would have to be parameters of the tool.'
    : /^(win32\w*|pythoncom|pywintypes|comtypes|_winreg|winreg)$/.test(name)
      ? 'It works other programs on a Windows computer with ' + name + ', which a browser cannot reach.'
      : old.has(name)
        ? 'It is written for Python 2 (it imports ' + name + ').'
        : 'It needs the Python module ' +
          name +
          ', which ' +
          app +
          ' does not have. If ' +
          name +
          '.py is a script of its author’s office, import the folder or ZIP that holds it too.'
/** Whether a block ends the script or the function it stands in. */
const leaves = (text: string) => /^[ \t]*(raise\b|return\b|(sys\.|os\._)?(exit|quit)\s*\()/m.test(text)

const children = (node: SyntaxNode) => {
  const found: SyntaxNode[] = []
  for (let c = node.firstChild; c; c = c.nextSibling) found.push(c)
  return found
}
type Definition = { file: File; node: SyntaxNode }
class File {
  readonly root: SyntaxNode
  /** Local name to a path under arcpy: `import arcpy.da as da` is da to ['da']. */
  readonly aliases = new Map<string, string[]>()
  /** Toolboxes whose names are all imported: `from arcpy.sa import *`. '' is arcpy itself. */
  readonly stars: string[] = []
  readonly bound = new Set<string>()
  /** `import helper as h`: h to helper. */
  readonly modules = new Map<string, string>()
  /** Every place a name is given a value. */
  readonly assigned = new Map<string, SyntaxNode[]>()
  /** Names of functions' own parameters. */
  readonly parameters = new Set<string>()
  private readonly starts: number[] = [0]
  constructor(
    readonly path: string,
    readonly source: string,
    definitions: Map<string, Definition[]>,
  ) {
    this.root = parser.parse(source).topNode
    for (let i = source.indexOf('\n'); i >= 0; i = source.indexOf('\n', i + 1)) this.starts.push(i + 1)
    const look = (node: SyntaxNode) => {
      if (node.name === 'FunctionDefinition' || node.name === 'ClassDefinition') {
        const name = this.text(children(node).find((c) => c.name === 'VariableName') ?? node)
        definitions.set(name, [...(definitions.get(name) ?? []), { file: this, node }])
        this.bound.add(name)
      }
      if (node.name === 'ImportStatement') this.imported(node)
      // How scripts for ArcGIS 9 begin: `gp = arcgisscripting.create(9.3)`.
      const [, old] =
        (node.name === 'AssignStatement' && /^(\w+)\s*=\s*arcgisscripting\.create\s*\(/i.exec(this.text(node))) || []
      if (old) this.aliases.set(old, ['gp'])
      if (
        [
          'AssignStatement',
          'ForStatement',
          'WithStatement',
          'ParamList',
          'NamedExpression',
          'TryStatement',
          'ForExpression',
          'ComprehensionExpression',
          'ArrayComprehensionExpression',
        ].includes(node.name)
      )
        for (const c of children(node))
          if (c.name === 'VariableName') {
            const name = this.text(c)
            this.bound.add(name)
            if (node.name === 'ParamList') this.parameters.add(name)
            else if (
              node.name !== 'AssignStatement' ||
              c.nextSibling?.name === 'AssignOp' ||
              c.nextSibling?.name === ','
            )
              this.assigned.set(name, [...(this.assigned.get(name) ?? []), node])
          }
      if (node.name === 'UpdateStatement' && node.firstChild?.name === 'VariableName')
        this.assigned.set(this.text(node.firstChild), [node, node])
      for (const c of children(node)) look(c)
    }
    look(this.root)
  }
  text(node: SyntaxNode) {
    return this.source.slice(node.from, node.to)
  }
  line(at: number) {
    let low = 0
    for (let high = this.starts.length; high - low > 1; ) {
      const middle = (low + high) >> 1
      if (this.starts[middle] <= at) low = middle
      else high = middle
    }
    return low + 1
  }
  /** The modules a statement imports, noting the names it gives to parts of arcpy. */
  imported(node: SyntaxNode): string[] {
    const words = this.text(node)
      .replace(/#.*$/gm, '')
      .replace(/[()\\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const from = /^from ([\w.]+) import (.+)$/.exec(words)
    const names = (from ? from[2] : words.replace(/^import /, '')).split(',').map((part) =>
      part
        .trim()
        .split(' as ')
        .map((v) => v.trim()),
    )
    if (from) {
      const [root, ...path] = from[1].split('.')
      for (const [name, as = name] of names) {
        if (root === 'arcpy') {
          if (name === '*') {
            this.stars.push(path.join('.'))
            // Its star import brings arcpy itself too (arcpy/__init__.py).
            if (/^(sa|ia)$/.test(path.join('.')) && !this.aliases.has('arcpy')) this.aliases.set('arcpy', [])
          } else this.aliases.set(as, [...path, name])
        } else if (name !== '*') this.bound.add(as)
      }
      return root ? [root] : []
    }
    return names.map(([name, as]) => {
      const [root, ...path] = name.split('.')
      if (root === 'arcpy') this.aliases.set(as ?? 'arcpy', as ? path : [])
      else {
        this.bound.add(as ?? root)
        if (as) this.modules.set(as, name.split('.').slice(-1)[0])
      }
      return root
    })
  }
}

/**
 * What a tool's script calls in arcpy, in the order it comes to them, without running it. It starts where the tool
 * does and follows the functions named on the way, also into helper modules. The options given to a call are looked at
 * when it runs.
 */
export function scan(code: ToolCode, sources: Sources, has: Supported, app = 'this app'): Scan {
  const problems = (code.missing ?? []).map((why) => 'Missing: ' + why + '.')
  if (code.wanted)
    problems.push(
      code.wanted.choices
        ? 'The import has several scripts named ' + code.wanted.name + '. Choose the one this tool runs.'
        : 'Its script, ' +
            code.wanted.name +
            ', was not in the import. Choose it, or import the folder or ZIP that holds the toolbox and its scripts.',
    )
  if (code.model) {
    const inside = code.model.steps.map((step) => (step.tool ? scan(step.tool, sources, has, app) : undefined))
    return {
      problems: [...problems, ...code.model.steps.flatMap((step, i) => inside[i]?.problems.map((p) => step.label + ': ' + p) ?? [])],
      fields: [],
      rasters: code.model.steps.some((step, i) => inside[i]?.rasters ?? has.rasters.has(step.call.toLowerCase())),
      uses: code.model.steps.flatMap((step, i) => {
        const own = inside[i]
        if (own) return own.uses
        const call = step.call.toLowerCase()
        // ModelBuilder's own tools are not in arcpy.
        return [{
          name: step.own ? step.call : call.startsWith('mb.') ? 'ModelBuilder ' + step.call.slice(3) : 'arcpy.' + step.call,
          label: step.label,
          ok: has.tools.has(call),
          tool: true,
          lines: [],
          ...(has.skipped.has(call) ? { spare: 'skipped' as const } : {}),
        }]
      }),
    } // prettier-ignore
  }
  const uses = new Map<string, Use>()
  let rasters = false
  if (!code.main || sources[code.main] === undefined)
    return {
      uses: [],
      fields: [],
      rasters: false,
      problems: problems.length ? problems : ['Its script is not in this add-in.'],
    }
  const definitions = new Map<string, Definition[]>()
  const open = new Map<string, File>()
  const file = (path: string) => {
    if (!open.has(path)) open.set(path, new File(path, sources[path], definitions))
    return open.get(path)!
  }
  const main = file(code.main)
  /** The file the tool's class stands in: a toolbox can import it. */
  let home = main
  const paths = Object.keys(sources)
  const helper = (name: string) =>
    paths.filter(
      (p) =>
        p !== code.main &&
        (p.endsWith('/' + name + '.py') ||
          p === name + '.py' ||
          p.includes('/' + name + '/') ||
          p.startsWith(name + '/')),
    )
  /** What was read, and whether only where the script may not come (true). Read again when it turns out to be sure to. */
  const seen = new Map<string, boolean>()
  const again = (id: string, loose: boolean) => {
    if (seen.get(id) === false || seen.get(id) === loose) return false
    seen.set(id, loose)
    return true
  }
  function keep(name: string, line: string, more: Omit<Use, 'name' | 'lines'>, loose: boolean) {
    const spare = more.spare ?? (!more.ok && loose ? 'branch' : undefined)
    const use = uses.get(name)
    if (!use) return uses.set(name, { name, ...more, lines: [line], ...(spare ? { spare } : {}) })
    if (!use.lines.includes(line)) use.lines.push(line)
    if (!spare) delete use.spare
  }
  const lineOf = (at: File, node: SyntaxNode) =>
    (at === main ? '' : at.path.split('/').pop() + ' ') + at.line(node.from)

  function note(at: File, node: SyntaxNode, path: string[], loose: boolean) {
    const known = judge(path, has)
    if (!known) return
    if (has.rasters.has((known.found ?? known.path.join('.')).toLowerCase())) rasters = true
    if (known.path[0] === 'mapping' && !loose)
      problems.push(
        'It makes maps with arcpy.mapping, which only ArcMap has. ArcGIS Pro does not have it either: its author would have to rewrite it for arcpy.mp.',
      )
    keep(
      'arcpy.' + known.path.join('.'),
      lineOf(at, node),
      { ok: known.ok, tool: known.tool, ...(known.spare ? { spare: known.spare } : {}) },
      loose,
    )
  }
  /** A script that opens a window only to ask for a folder gets the folder of the run (legacy.py). */
  const asksFolder = (at: File) =>
    /\baskdirectory\s*\(/.test(at.source) &&
    !/\b(?:ask(?!directory)\w+|(?:tkinter|tk|Tkinter)\.(?!Tk\b|filedialog\b)[A-Za-z]\w*)\s*\(/.test(at.source)
  const lacks = (name: string) => !(helper(name).length || name === 'arcpy' || standard.has(name) || packages.has(name))
  /** Notes modules that are not here, and reads those of the add-in. */
  function modules(at: File, node: SyntaxNode, loose: boolean, stop = !loose) {
    for (const name of at.imported(node)) {
      for (const path of helper(name)) {
        const f = file(path)
        if (again(path, loose)) visit(f, f.root, loose)
      }
      if (!lacks(name) || (name === 'tkinter' && asksFolder(at))) continue
      if (stop) problems.push(needs(name, app))
      else keep('import ' + name, lineOf(at, node), { ok: false, tool: true }, true)
    }
  }
  /** An import inside a `try` can fail and the script go on: with another module, without it, or only to end there. */
  function attempt(at: File, node: SyntaxNode, loose: boolean) {
    let word = ''
    const statements = (after: string) =>
      children(node).flatMap((c) => {
        if (/^(try|except|else|finally)$/.test(c.name)) word = c.name
        return c.name === 'Body' && word === after ? children(c).slice(1) : []
      })
    const [own, caught] = [statements('try'), statements('except')]
    const isImport = (c: SyntaxNode) => c.name === 'ImportStatement'
    const failing = own.filter((c) => isImport(c) && at.imported(c).some(lacks))
    const instead = failing.length > 0 && caught.some(isImport)
    const ends = caught.some((c) => leaves(at.text(c)))
    own.forEach((c, i) => {
      if (!isImport(c)) visit(at, c, true)
      else if (!instead || !failing.includes(c)) modules(at, c, true, !loose && ends && own.slice(0, i).every(isImport))
    })
    for (const c of caught)
      if (isImport(c)) modules(at, c, instead ? loose : true)
      else visit(at, c, true)
    for (const c of statements('else')) visit(at, c, true)
    for (const c of statements('finally')) visit(at, c, loose)
  }
  const read: { param: number; name: string }[] = []
  /** Fields a script makes itself, or may do without. */
  const made = new Set<string>()
  /** Whether a method belongs to another tool of the toolbox: they all have an `execute`, and nothing here makes one. */
  function ofAnotherTool(at: File, node: SyntaxNode) {
    let owner = node.parent
    while (owner && owner.name !== 'ClassDefinition') owner = owner.parent
    if (!code.tool || !owner || seen.has(at.path + ':' + owner.from)) return false
    return methods(at, owner, ['getParameterInfo']).length > 0
  }
  function enter(name: string, method: boolean, loose: boolean, from: File) {
    const all = definitions.get(name) ?? []
    // A function of the same file goes before those of others.
    const near = method ? [] : all.filter((d) => d.file === from)
    for (const { file: at, node } of near.length ? near : all) {
      const own =
        node.parent?.parent?.name === 'ClassDefinition' || node.parent?.parent?.parent?.name === 'ClassDefinition'
      if (node.name === 'FunctionDefinition' && own !== method) continue
      if (method && ofAnotherTool(at, node)) continue
      visitDefinition(at, node, loose)
    }
  }
  function visitDefinition(at: File, node: SyntaxNode, loose = false) {
    if (!again(at.path + ':' + node.from, loose)) return
    // A class: what stands in it outright, then how it starts. Its other methods come when something names them.
    for (const c of children(node).filter((c) => c.name !== 'VariableName')) visit(at, c, loose)
    if (node.name === 'ClassDefinition') for (const m of methods(at, node, ['__init__'])) visitDefinition(at, m, loose)
  }
  function methods(at: File, node: SyntaxNode, wanted: string[]) {
    const body = children(node).find((c) => c.name === 'Body')
    const found = (body ? children(body) : [])
      .map((c) => (c.name === 'DecoratedStatement' ? c.lastChild! : c))
      .filter((c) => c.name === 'FunctionDefinition')
    return wanted.flatMap(
      (name) => found.find((f) => at.text(children(f).find((c) => c.name === 'VariableName')!) === name) ?? [],
    )
  }
  /** The names of `a.b.c`, or null when it starts from anything else. */
  function dotted(at: File, node: SyntaxNode): string[] | null {
    if (node.name === 'VariableName') return [at.text(node)]
    if (node.name !== 'MemberExpression' || node.lastChild?.name !== 'PropertyName') return null
    const head = dotted(at, node.firstChild!)
    return head && [...head, at.text(node.lastChild)]
  }
  /** `loose`: where the script may not come, or can fail and go on. */
  function visit(at: File, node: SyntaxNode, loose = false) {
    switch (node.name) {
      case 'CallExpression':
        if (at === main || at === home) fieldsIn(at, node, read, made, !!code.tool)
        break
      case 'FunctionDefinition':
      case 'ClassDefinition':
      case 'Comment':
        return
      // The run rewrites the tool's own script for Python 3, but not the modules beside it.
      case 'PrintStatement': {
        if (at === main && !code.tool) break
        const why =
          'It is written for Python 2 (line ' +
          at.line(node.from) +
          ' of ' +
          at.path.split('/').pop() +
          ' prints without brackets).'
        if (!problems.some((p) => p.startsWith('It is written for Python 2'))) problems.push(why)
        break
      }
      case 'TryStatement':
        return attempt(at, node, loose)
      case 'IfStatement': {
        // The first question is always asked. `if __name__ == "__main__":` holds in a run, for the script itself.
        const alone = /^if\s*\(?\s*__name__\b/.test(at.text(node))
        const holds = alone && at === main && !code.tool
        if (alone && !holds) {
          for (const c of children(node).slice(3)) visit(at, c, loose)
          return
        }
        children(node).forEach((c, i) => visit(at, c, i === 1 || (holds && i === 2) ? loose : true))
        return
      }
      case 'ConditionalExpression':
        children(node).forEach((c, i) => visit(at, c, i === 2 ? loose : true))
        return
      case 'ImportStatement':
        return modules(at, node, loose)
      case 'MemberExpression': {
        const path = dotted(at, node)
        const alias = path && at.aliases.get(path[0])
        // `arcpy.overwriteOutput = True`, meant for arcpy.env: it gives the module a name of its own and asks for nothing.
        if (alias && !alias.length && path.length === 2 && isGiven(node)) return
        if (alias && !(path.length === 1 && !alias.length)) return note(at, node, [...alias, ...path.slice(1)], loose)
        if (node.lastChild?.name === 'PropertyName') {
          visit(at, node.firstChild!, loose)
          return enter(at.text(node.lastChild), !path || !helper(at.modules.get(path[0]) ?? path[0]).length, loose, at)
        }
        break
      }
      case 'VariableName': {
        const name = at.text(node)
        const alias = at.aliases.get(name)
        if (alias) return alias.length ? note(at, node, alias, loose) : undefined
        if (definitions.has(name)) return enter(name, false, loose, at)
        if (
          !at.stars.length ||
          at.bound.has(name) ||
          builtins.has(name) ||
          !/^[A-Z]/.test(name) ||
          node.parent?.name !== 'CallExpression'
        )
          return
        // A name from `import *`: the toolbox that has it, else the last one it can come from.
        const from = at.stars.map((star) => [...(star ? [star] : []), name])
        return note(at, node, from.find((path) => judge(path, has)?.ok) ?? from.slice(-1)[0], loose)
      }
      case 'ArgList': {
        // `f(name=value)`: the name before "=" is not a variable.
        const items = children(node)
        items.forEach((c, i) => items[i + 1]?.name === 'AssignOp' || visit(at, c, loose))
        return
      }
    }
    for (const c of children(node)) visit(at, c, loose)
  }
  visit(main, main.root)
  if (code.tool) {
    const named = definitions.get(code.tool)?.filter((d) => d.node.name === 'ClassDefinition') ?? []
    const found = named.find((d) => d.file === main) ?? named[0]
    if (found) {
      home = found.file
      visitDefinition(home, found.node)
      for (const m of methods(home, found.node, ['getParameterInfo', 'execute'])) visitDefinition(home, m)
    } else problems.push('The class ' + code.tool + ' is not in its script.')
  }
  const fields = read.filter(({ param, name }, i) => {
    const again = read.findIndex((r) => r.param === param && r.name.toLowerCase() === name.toLowerCase()) < i
    return !again && !made.has(name.toLowerCase())
  })
  return { uses: [...uses.values()], problems: [...new Set(problems)], fields, rasters }
}

/** Whether a value is given to it, as in `a.b = 1`. */
const isGiven = (node: SyntaxNode) => node.parent?.name === 'AssignStatement' && node.nextSibling?.name === 'AssignOp'
const plainText = (source: string) => /^[ru]?(['"])([^'"\\]*)\1$/i.exec(source)?.[2]
/** A call's arguments without names, up to the first that has one. */
function positional(call: SyntaxNode) {
  const list = call.lastChild
  if (list?.name !== 'ArgList') return []
  const found: SyntaxNode[] = []
  const items = children(list).filter((c) => !['(', ')', ',', 'Comment'].includes(c.name))
  for (const [i, c] of items.entries()) {
    if (items[i + 1]?.name === 'AssignOp' || c.name.startsWith('*')) break
    found.push(c)
  }
  return found
}
/** The place of the parameter an expression gives as it is, such as `arcpy.GetParameterAsText(0)` or `parameters[0].valueAsText`. */
function parameterOf(at: File, node: SyntaxNode, toolbox: boolean, depth = 0): number | undefined {
  const text = at.text(node).replace(/\s+/g, '')
  const [, place] =
    (toolbox
      ? /^(?:parameters|params)\[(\d+)\](?:\.valueAsText|\.value)$/
      : /^(?:arcpy|gp)\.GetParameter(?:AsText)?\((\d+)\)$/i
    ).exec(text) ?? []
  if (place !== undefined) return Number(place)
  const [, argument] = (toolbox ? null : /^sys\.argv\[([1-9]\d*)\]$/.exec(text)) ?? []
  if (argument !== undefined) return Number(argument) - 1
  if (node.name !== 'VariableName' || depth > 3) return
  // A variable, when it is given a value in one place only, in this function or for the whole file.
  const scope = (n: SyntaxNode | null): SyntaxNode | null =>
    !n || n.name === 'FunctionDefinition' ? n : scope(n.parent)
  const set = at.assigned.get(text) ?? []
  if (set.length !== 1 || at.parameters.has(text)) return
  const [home, here] = [scope(set[0]), scope(node)]
  if (home && home.from !== here?.from) return
  const [name, sign, value, more] = children(set[0])
  if (name?.name === 'VariableName' && sign?.name === 'AssignOp' && value && !more)
    return parameterOf(at, value, toolbox, depth + 1)
}
/** Notes the field names a cursor on a parameter's layer is given outright, and those the script adds. */
function fieldsIn(
  at: File,
  call: SyntaxNode,
  read: { param: number; name: string }[],
  made: Set<string>,
  toolbox: boolean,
) {
  const called = at.text(call.firstChild!)
  const args = positional(call)
  if (/(?:Add|Join|Calculate|Alter|Rename)\w*Fields?\w*$|CopyFeatures|JoinField/i.test(called))
    for (const [, name] of at.text(call).matchAll(/['"]([A-Za-z_]\w*)['"]/g)) made.add(name.toLowerCase())
  if (!/(?:^|\.)(?:Search|Update|Insert)Cursor$/.test(called) || args.length < 2) return
  for (let up = call.parent; up; up = up.parent)
    if (up.name === 'IfStatement' && !/^if\s*\(?\s*__name__/.test(at.text(up))) return
  const param = parameterOf(at, args[0], toolbox)
  if (param === undefined) return
  const list = ['ArrayExpression', 'TupleExpression'].includes(args[1].name) ? children(args[1]) : [args[1]]
  for (const item of list) {
    const name = item.name === 'String' ? plainText(at.text(item)) : undefined
    if (name && /^[A-Za-z_]\w*$/.test(name) && !/^(OBJECTID|FID|OID|Shape(_Length|_Area)?)$/i.test(name))
      read.push({ param, name })
  }
}

const inGp = new Set('createobject addtoolbox setproduct'.split(' '))
/** A name under arcpy, cut to the part that says what it is, and whether it is here. `found` is its registered name, where that is another. */
function judge(
  path: string[],
  has: Supported,
): { path: string[]; ok: boolean; tool: boolean; found?: string; spare?: Use['spare'] } | null {
  const known = look(path, has)
  if (!known) return null
  if (has.skipped.has((known.found ?? known.path.join('.')).toLowerCase())) return { ...known, spare: 'skipped' }
  return !known.ok && has.maps.has(known.path[0].toLowerCase()) ? { ...known, spare: 'map' } : known
}
function look(path: string[], has: Supported): { path: string[]; ok: boolean; tool: boolean; found?: string } | null {
  let [first, second] = path
  if (!first) return null
  if (first === 'env')
    return !second || has.settings.has(second.toLowerCase()) ? null : { path: [first, second], ok: false, tool: false }
  if (first === 'da') return second ? { path: [first, second], ok: has.data.has(second), tool: true } : null
  if (first === 'gp') {
    if (!second) return null
    path = path.slice(1)
    ;[first, second] = path
    // The old geoprocessor takes names in any case, its settings among them.
    const low = first.toLowerCase()
    if (inGp.has(low) || has.settings.has(low)) return null
    const own = [...has.names].find((name) => name.toLowerCase() === low)
    if (own) return { path: [own], ok: true, tool: false }
    if (has.tools.has('sa.' + low)) return { path: [first], ok: true, tool: true, found: 'sa.' + low }
    // It finds a tool without its toolbox too, while only one has it: `gp.Merge`.
    const same = [...has.tools].filter((tool) => !tool.startsWith('gp.') && tool.endsWith('.' + low))
    if (same.length === 1) return { path: [first], ok: true, tool: true, found: same[0] }
  }
  if (boxes.has(first))
    return second
      ? { path: [first, second], ok: has.tools.has((first + '.' + second).toLowerCase()), tool: true }
      : null
  if (has.names.has(first)) return { path: [first], ok: true, tool: false }
  const [, name, box] = /^(\w+)_(\w+)$/.exec(first) ?? []
  const suffix = box?.toLowerCase() === '3d' ? 'ddd' : box?.toLowerCase()
  if (name && (boxes.has(suffix) || suffix === 'server'))
    return {
      path: [first],
      ok: has.tools.has((suffix + '.' + name).toLowerCase()),
      tool: true,
      found: suffix + '.' + name,
    }
  return { path: [first], ok: false, tool: false }
}

/** Schema names of Python and arcpy themselves that look like a database's in capitals. */
const notSchemas = /^(SHAPE|OID|GP[A-Z]+|DE[A-Z]*)$/
/**
 * The database tables a script names as SCHEMA.TABLE, in the order it names them. A script that reads a database says
 * so with a connection file or one of BC's schemas; in any other, nothing is taken for a table. Some of what is found
 * can be a feature dataset, so ask the database which of them it has.
 */
export function databaseTables(code: string): string[] {
  const text = code.replace(/^[ \t]*#.*$/gm, '')
  if (!/\.sde\b|DatabaseConnection/i.test(text) && !/\b(WHSE_[A-Z_]+|FORESTVIEW|FOREST|BCTS_SPATIAL)\.[A-Z]/.test(text))
    return []
  const found = new Set<string>()
  for (const [, schema, table] of text.matchAll(/(?<![\w.])([A-Z][A-Z0-9_]{2,})\.([A-Z][A-Z0-9_$]{2,})(?![\w$])/g))
    if (!notSchemas.test(schema)) found.add(schema + '.' + table)
  return [...found]
}
