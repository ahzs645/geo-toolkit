import { readClasses, type CodeClass, type Expr, type Stmt } from './csharp.js'
import { operationOf, operationWith } from './formula.js'

/** Which layer: by its name, the ones chosen in Contents, or the map's first. */
export type LayerChoice = { name: string } | { pick: 'selected' | 'first' }
/**
 * One thing that a command of an add-in does, in ArcGIS Pro's own terms. `command` holds the id of one of Pro's
 * commands or tools; what the SDK does without one but Pro has a command for (undo, save edits, zoom to the selection)
 * is given as that command too. Text and addresses may hold {lat} and {lng}, the clicked place in degrees, {value}, what
 * was chosen or typed, {viewLat} and {viewLng}, the middle of the view, {scale}, and sums of these: `fillAddInText`.
 */
export type AddInStep =
  | { do: 'command'; id: string }
  | { do: 'tool'; tool: string; values: (string | null)[]; run: boolean }
  | { do: 'message'; text: string; title?: string }
  | { do: 'web'; url: string }
  | { do: 'zoom'; layer?: LayerChoice; bookmark?: string }
  | { do: 'select'; layer: LayerChoice; how: 'new' | 'add' | 'subtract' | 'and' | 'xor' | 'clear'; where: string }
  | { do: 'query'; layer: LayerChoice; where: string }
  | { do: 'show'; layer: LayerChoice; on: boolean }
  | { do: 'table'; layer: LayerChoice }
  | { do: 'pane'; id: string }
  | { do: 'window'; name: string }
  | { do: 'options'; page: string }
  | { do: 'basemap'; name: string }
  | { do: 'state'; id: string; on: boolean | 'toggle' }
export type CommandReading = {
  steps: AddInStep[]
  /** What else it does, by the names in its code. With any of these the steps are not all of it. */
  unread: string[]
  /** For a map tool that takes a drawn shape: which, by its name in the SDK, such as Point or Rectangle. */
  sketch?: string
}
/** What a combo box or gallery is filled with. */
export type ListReading = {
  items: string[]
  /** Filled from the map instead. */
  from?: 'layers' | 'bookmarks' | 'maps'
  /** Commands of ArcGIS Pro or the add-in that a dynamic menu lists. */
  refs: string[]
}

type Value =
  | { k: 'text'; v: string }
  | { k: 'number'; v: number }
  | { k: 'yes'; v: boolean }
  | { k: 'null' }
  | { k: 'layer'; layer: LayerChoice }
  | { k: 'layers'; layer: LayerChoice }
  | { k: 'bookmarks' | 'bookmark'; name?: string }
  | { k: 'each'; from: NonNullable<ListReading['from']> }
  | { k: 'command' | 'pane'; id: string }
  | { k: 'made'; type: string; set: Map<string, Value>; args: Value[]; items: Value[] }
  | { k: 'lambda'; params: string[]; body: Expr | Stmt[]; env: Env }
  | { k: 'class'; of: CodeClass }
  | { k: 'path'; name: string }
  | { k: 'point'; degrees: boolean; view?: boolean }
  /** A sum with what is known only when the command is used. */
  | { k: 'formula'; of: string }
  | { k: 'holds'; state: string; not: boolean }
  | { k: 'unknown' }
/** The names that a block knows, with those of the blocks around it. */
class Env {
  readonly own = new Map<string, Value>()
  constructor(readonly outer?: Env) {}
  get(name: string): Value | undefined {
    return this.own.get(name) ?? this.outer?.get(name)
  }
  set(name: string, value: Value) {
    this.own.set(name, value)
    return this
  }
  /** Gives a name that is known already its next value. */
  change(name: string, value: Value): boolean {
    if (this.own.has(name)) this.own.set(name, value)
    else return this.outer?.change(name, value) ?? false
    return true
  }
}

const unknown: Value = { k: 'unknown' }
const text = (v: string): Value => ({ k: 'text', v })
const yes = (v: boolean): Value => ({ k: 'yes', v })
const path = (name: string): Value => ({ k: 'path', name })
/** ArcGIS Pro's command for a call of its SDK, by the end of the call's path. */
const calls: [RegExp, string][] = [
  [/^view\.ZoomToSelected(Async)?$/, 'esri_mapping_zoomToSelectionButton'],
  [/^view\.ZoomToFullExtent(Async)?$/, 'esri_mapping_zoomFullButton'],
  [/^view\.ZoomInFixed(Async)?$/, 'esri_mapping_fixedZoomInButton'],
  [/^view\.ZoomOutFixed(Async)?$/, 'esri_mapping_fixedZoomOutButton'],
  [/^view\.PreviousCamera(Async)?$/, 'esri_mapping_prevExtentButton'],
  [/^view\.NextCamera(Async)?$/, 'esri_mapping_nextExtentButton'],
  [/^map\.ClearSelection$/, 'esri_mapping_clearSelectionButton'],
  [/^undo\.Undo(Async)?$/, 'esri_core_undoButton'],
  [/^undo\.Redo(Async)?$/, 'esri_core_redoButton'],
  [/^project\.SaveEdits(Async)?$/, 'esri_editing_SaveEditsBtn'],
  [/^project\.DiscardEdits(Async)?$/, 'esri_editing_DiscardEditsBtn'],
  [/^project\.Save(Async)?$/, 'esri_core_saveProjectButton'],
  [/^app\.(Shutdown(Async)?|Close)$/, 'esri_core_exitApplicationButton'],
]
/** Shorter names for the parts of the SDK that the reader knows. */
const known: Record<string, string> = {
  'MapView.Active': 'view',
  'view.Map': 'map',
  'map.OperationManager': 'undo',
  'Project.Current': 'project',
  'FrameworkApplication.Current': 'app',
  'FrameworkApplication.DockPaneManager': 'docks',
  'FrameworkApplication.Panes': 'panes',
  'ProApp.Panes': 'panes',
  'FrameworkApplication.State': 'state',
  'FrameworkApplication.Current.Dispatcher': 'thread',
  'app.Dispatcher': 'thread',
  'Application.Current': 'app',
  'ProApp.Current': 'app',
  'GeometryEngine.Instance': 'geometry',
  'ArcGISPortalManager.Current': 'portals',
}
const quiet =
  /^(Debug|Trace|Console|Log|Logger|System\.Diagnostics\.(Debug|Trace)|GC|EventLog|Mouse|CommandManager|Keyboard|cps|Geoprocessing\.ShowMessageBox|Thread\.Sleep)\b|\.(Dispose|Close|ConfigureAwait|Wait|Focus|BringIntoView|BeginInit|EndInit|SetResourceReference|Add_\w+)$|^(Notify\w*|SetProperty|OnPropertyChanged|RaisePropertyChanged)$/
/** Calls that only look something up or work something out, so that leaving them out loses nothing by itself. */
const looks =
  /(^|\.)(Get\w*|Find\w*|Is\w*|Has\w*|Can\w*|To[A-Z]\w*|As[A-Z]\w*|Of[A-Z]\w*|Where|Select|SelectMany|First\w*|Last\w*|Single\w*|Any|All|Count|Contains\w*|Distinct|OrderBy\w*|ThenBy\w*|GroupBy|Take|Skip|Cast|Concat|Format|Join|Split|Substring|Trim\w*|Replace|StartsWith|EndsWith|Equals|Compare\w*|IndexOf|Parse|TryParse|TryGetValue|Combine|Exists|Create(Point|Envelope|Polygon|Polyline|SpatialReference|Builder)\w*|Project|Extent|Query\w*|Max|Min|Abs|Round|Clone|Reverse|Append|Delay|FromResult|Empty|Union|Except|Intersect|Zip|Sum|Average|From[A-Z]\w*|Make[A-Z]\w*|CheckAccess|FromArgb|CreateRGBColor|MapToScreen|ClientToMap|ScreenToMap|MapToClient)$/

export type AddInCodeOptions = {
  /** Dock panes and panes by the class that Config.daml names for them. */
  panes?: ReadonlyMap<string, string>
}
/** What a control is called with, for the methods that take it. */
type Control = { className: string; caption?: string }

/**
 * Reads what the commands of an ArcGIS Pro add-in do, from their C# source. Nothing is run. It knows the simple, common
 * things and follows calls to the add-in's own methods to find them; what it does not know it names.
 */
export function addInCode(sources: Iterable<string>, { panes = new Map() }: AddInCodeOptions = {}) {
  const classes = new Map<string, CodeClass>()
  /** Files whose brackets did not add up. */
  let failed = 0
  for (const source of sources)
    try {
      for (const found of readClasses(source)) {
        const other = classes.get(found.name)
        // Partial classes, and views beside view models of another file.
        if (other) {
          other.base.push(...found.base)
          other.methods.push(...found.methods)
          found.members.forEach((v, k) => other.members.set(k, v))
        } else classes.set(found.name, found)
      }
    } catch {
      failed++
    }
  const last = (name: string) => name.split(/[.:]/).at(-1)!

  /** With `filled`, fields that start as null are taken to have been given something by then. */
  function reading(control: Control, filled = true) {
    const steps: AddInStep[] = []
    const unread = new Set<string>()
    const items: string[] = []
    const refs: string[] = []
    let from: ListReading['from']
    let budget = 6000
    /** What the add-in's objects were given on the way. There is taken to be one of each class. */
    const fields = new Map<CodeClass, Map<string, Value>>()
    /** A field that may have been changed by a part that was not followed. */
    const keep = (of: CodeClass, name: string, value: Value) => {
      if (!fields.has(of)) fields.set(of, new Map())
      fields.get(of)!.set(name, value)
    }
    let depth = 0
    /** While a list is read rather than a command. */
    let filling = false
    const left = (what: string) => void (what && unread.add(what.length > 60 ? what.slice(0, 57) + '…' : what))
    const did = () => steps.length + unread.size

    const say = (e: Expr): string =>
      e.t === 'name'
        ? e.name
        : e.t === 'member'
          ? [say(e.on), e.name].filter(Boolean).join('.')
          : e.t === 'call'
            ? say(e.fn)
            : e.t === 'index'
              ? say(e.on)
              : e.t === 'new'
                ? 'new ' + e.type
                : ''
    const plain = (v: Value): string | undefined =>
      v.k === 'text'
        ? v.v
        : v.k === 'number'
          ? String(v.v)
          : v.k === 'yes'
            ? v.v
              ? 'True'
              : 'False'
            : v.k === 'null'
              ? ''
              : v.k === 'formula'
                ? /^\w+$/.test(v.of)
                  ? `{${v.of}}`
                  : `{=${v.of}}`
                : undefined
    const truth = (v: Value) => (v.k === 'yes' ? v.v : undefined)
    /** The layer that a test in Where or First asks for, undefined when it asks for something else. */
    function named(test: Value | undefined): string | undefined {
      if (test?.k !== 'lambda' || Array.isArray(test.body)) return
      const p = test.params[0]
      const isName = (e: Expr) => e.t === 'member' && e.name === 'Name' && e.on.t === 'name' && e.on.name === p
      const compare = (e: Expr): string | undefined => {
        if (e.t === 'op' && e.op === '==') {
          const [a, b] = e.args
          const other = isName(a) ? b : isName(b) ? a : undefined
          return other && plain(evaluate(other, test.env))
        }
        if (e.t === 'call' && e.fn.t === 'member' && e.fn.name === 'Equals' && isName(e.fn.on))
          return plain(evaluate(e.args[0], test.env))
        if (e.t === 'op' && e.op === '&&') {
          // A type beside the name narrows nothing further.
          const rest = e.args.filter((each) => each.t !== 'is')
          return rest.length === 1 ? compare(rest[0]) : undefined
        }
      }
      return compare(test.body)
    }

    function own(of: CodeClass, name: string, count?: number) {
      const all = of.methods.filter((m) => m.name === name)
      return all.find((m) => m.params.length === count) ?? all.find((m) => m.params.length >= (count ?? 0)) ?? all[0]
    }
    /** Runs through one of the add-in's own methods, unless it goes round in a circle. */
    function enter(of: CodeClass, name: string, args: Value[]): Value | undefined {
      const method = own(of, name, args.length)
      if (!method) return
      if (depth > 12) {
        left(name)
        return unknown
      }
      let body: Stmt[]
      try {
        body = method.body()
      } catch {
        left(name)
        return unknown
      }
      const env = new Env().set('this', { k: 'class', of })
      method.params.forEach((p, i) => env.set(p, args[i] ?? unknown))
      depth++
      const result = run(body, env)
      depth--
      return result?.value ?? unknown
    }
    function member(of: CodeClass, name: string): Value | undefined {
      const held = fields.get(of)?.get(name)
      if (held) return held
      const read = of.members.get(name)
      if (!read) return
      if (depth > 12) return unknown
      const env = new Env().set('this', { k: 'class', of })
      depth++
      try {
        const body = read()
        if (!body) return unknown
        if (!Array.isArray(body)) {
          // What starts empty has been filled by the time that the command is of use.
          const value = evaluate(body, env)
          return filled && value.k === 'null' ? unknown : value
        }
        // A property that makes its object when first asked for: what it does then is not a step.
        const before = [steps.length, unread.size] as const
        const result = run(body, env)?.value ?? unknown
        steps.length = before[0]
        if (unread.size > before[1]) for (const each of [...unread].slice(before[1])) unread.delete(each)
        return result
      } catch {
        return unknown
      } finally {
        depth--
      }
    }

    function get(on: Value, name: string): Value {
      switch (on.k) {
        case 'class': {
          const found = member(on.of, name)
          if (found) return found
          if (name === 'Current') return on
          if (name === 'Caption' && last(control.className) === on.of.name)
            return control.caption === undefined ? unknown : text(control.caption)
          return own(on.of, name) ? { k: 'path', name: on.of.name + '.' + name } : unknown
        }
        case 'path': {
          const full = on.name + '.' + name
          if (known[full]) return path(known[full])
          if (full === 'Environment.NewLine') return text('\n')
          if (full === 'string.Empty' || full === 'String.Empty') return text('')
          if (/^undo\.Can(Undo|Redo)$|^project\.HasEdits$/.test(full)) return yes(true)
          if (full === 'view.Extent.Center') return { k: 'point', degrees: false, view: true }
          if (full === 'view.Camera.Scale') return { k: 'formula', of: 'scale' }
          if (full === 'map.SelectionCount') return { k: 'number', v: 1 }
          if (full === 'map.Layers') return { k: 'layers', layer: { pick: 'first' } }
          if (/^(System|ArcGIS)(\.[A-Z]\w*)*\.[A-Z]\w*$/.test(full) && classes.size) return path(short(full))
          return path(full)
        }
        case 'layers':
          return name === 'Count' || name === 'Length' ? { k: 'number', v: 1 } : unknown
        case 'pane':
          return name === 'IsVisible' ? yes(false) : unknown
        case 'each':
          return ['Name', 'Title', 'Alias'].includes(name) ? on : unknown
        case 'layer':
          return name === 'Name' && 'name' in on.layer ? text(on.layer.name) : unknown
        case 'point':
          if (!on.degrees || (name !== 'X' && name !== 'Y')) return unknown
          return { k: 'formula', of: on.view ? (name === 'X' ? 'viewLng' : 'viewLat') : name === 'X' ? 'lng' : 'lat' }
        case 'text':
          return name === 'Length' ? { k: 'number', v: on.v.length } : unknown
        case 'made':
          return (
            on.set.get(name) ??
            (name === 'Text' ? on.args[0] : name === 'Count' ? { k: 'number', v: on.items.length } : undefined) ??
            unknown
          )
        default:
          return unknown
      }
    }
    /** ArcGIS.Desktop.Framework.FrameworkApplication is FrameworkApplication. */
    const short = (full: string) => {
      const word = last(full)
      return /^(System|ArcGIS|Desktop|Core|Framework|Mapping|Dialogs|Threading|Tasks|Diagnostics|Windows|Geometry|Data|Internal|Contracts|Catalog|Editing|GeoProcessing|Layouts|Controls)$/.test(
        word,
      )
        ? full
        : word
    }

    function perform(lambda: Value | undefined, args: Value[] = []): Value {
      if (lambda?.k === 'path') {
        // A method given by its name.
        const [type, name] = [lambda.name.split('.')[0], last(lambda.name)]
        const of = classes.get(type)
        return (of && enter(of, name, args)) ?? unknown
      }
      if (lambda?.k !== 'lambda') return unknown
      const env = new Env(lambda.env)
      lambda.params.forEach((p, i) => env.set(p, args[i] ?? unknown))
      const { body } = lambda
      return Array.isArray(body) ? (run(body, env)?.value ?? unknown) : evaluate(body, env)
    }
    function format(pattern: string, args: Value[]): Value {
      let whole = true
      const v = pattern.replace(/\{(\d+)[^}]*\}|\{\{|\}\}/g, (match, at) => {
        if (match === '{{' || match === '}}') return match[0]
        const value = args[Number(at)] && plain(args[Number(at)])
        if (value === undefined) whole = false
        return value ?? ''
      })
      return whole ? text(v) : unknown
    }
    function layerOf(v: Value | undefined): LayerChoice | undefined {
      return v?.k === 'layer' || v?.k === 'layers' ? v.layer : undefined
    }
    const ways: Record<string, 'new' | 'add' | 'subtract' | 'and' | 'xor'> = { New: 'new', Add: 'add', Subtract: 'subtract', And: 'and', XOR: 'xor' } // prettier-ignore

    function invoke(on: Value, name: string, args: Value[], e: Expr, env: Env): Value {
      const first = args[0]
      const said = first && plain(first)
      switch (on.k) {
        case 'class': {
          const done = enter(on.of, name, args)
          if (done) return done
          if (on.of.name === last(control.className) && (name === 'Add' || name === 'AddReference')) {
            // ComboBox, Gallery and DynamicMenu are filled so.
            const label = first?.k === 'made' ? first.args.map(plain).find((v) => v !== undefined) : said
            const each =
              first?.k === 'each' ? first : first?.k === 'made' ? first.args.find((v) => v.k === 'each') : undefined
            if (name === 'AddReference' && said) refs.push(said)
            else if (each?.k === 'each') from = each.from
            else if (label !== undefined) items.push(label)
            else left(name)
            return unknown
          }
          const pane = panes.get(on.of.name)
          if (pane && (name === 'Show' || name === 'Create' || name === 'Activate'))
            return step({ do: 'pane', id: pane })
          if (name === 'Clear' || name === 'Initialize' || quiet.test(name) || looks.test(name)) return unknown
          left(name)
          return unknown
        }
        case 'command':
          if (name === 'Execute' || name === 'ExecuteAsync') return step({ do: 'command', id: on.id })
          return name === 'CanExecute' ? yes(true) : unknown
        case 'pane':
          if (name === 'Activate' || name === 'Show') return step({ do: 'pane', id: on.id })
          if (name !== 'Hide' && !quiet.test(name)) left(name)
          return unknown
        case 'made': {
          const of = classes.get(on.type)
          const isWindow = of?.base.some((b) => /Window$/.test(b))
          if (name === 'Show' || name === 'ShowDialog') {
            if (of && !isWindow && own(of, name)) return enter(of, name, args)!
            if (/Progress(Dialog|or)/.test(on.type)) return unknown
            if (of || /(Window|Dialog|View)$/.test(on.type)) {
              if (of) return step({ do: 'window', name: on.type })
              left('new ' + on.type)
              return unknown
            }
          }
          if (of) return invoke({ k: 'class', of }, name, args, e, env)
          if (name === 'Add') {
            on.items.push(first ?? unknown)
            return unknown
          }
          if (/^(List|ObservableCollection|)$/.test(on.type) && looks.test(name)) return on
          if (!quiet.test(on.type) && !quiet.test('.' + name) && !looks.test(name)) left(on.type + '.' + name)
          return unknown
        }
        case 'layers':
        case 'layer': {
          const { layer } = on
          switch (name) {
            case 'SetDefinitionQuery':
              if (said !== undefined) return step({ do: 'query', layer, where: said })
              break
            case 'RemoveDefinitionQueries':
              return step({ do: 'query', layer, where: '' })
            case 'SetVisibility':
              if (first?.k === 'yes') return step({ do: 'show', layer, on: first.v })
              break
            case 'ClearSelection':
              return step({ do: 'select', layer, how: 'clear', where: '' })
            case 'Select':
              if (on.k === 'layer') {
                const where =
                  first?.k === 'made'
                    ? first.set.size
                      ? first.set.get('WhereClause')
                      : text('')
                    : first?.k === 'null' || !first
                      ? text('')
                      : undefined
                const only =
                  first?.k !== 'made' ||
                  [...first.set.keys()].every((key) => key === 'WhereClause' || key === 'SubFields')
                const how = args[1] === undefined ? 'new' : args[1].k === 'path' ? ways[last(args[1].name)] : undefined
                const asked = where && plain(where)
                if (asked !== undefined && how && only) return step({ do: 'select', layer, how, where: asked })
                left('Select')
                return unknown
              }
              return on
            case 'OfType':
            case 'ToList':
            case 'ToArray':
            case 'AsEnumerable':
            case 'Cast':
            case 'OrderBy':
              return on
            case 'Any':
              return yes(true)
            case 'Count':
              return { k: 'number', v: 1 }
            case 'Where':
            case 'First':
            case 'FirstOrDefault':
            case 'Single':
            case 'SingleOrDefault':
            case 'Find': {
              const one = name !== 'Where'
              if (!args.length) return { k: 'layer', layer }
              const wanted = named(first)
              return wanted === undefined ? unknown : { k: one ? 'layer' : 'layers', layer: { name: wanted } }
            }
          }
          if (!looks.test(name) && !quiet.test('.' + name)) left('Layer.' + name)
          return unknown
        }
        case 'bookmarks':
          if (['First', 'FirstOrDefault', 'Where', 'Single', 'SingleOrDefault'].includes(name) && args.length) {
            const wanted = named(first)
            return wanted === undefined ? unknown : { k: name === 'Where' ? 'bookmarks' : 'bookmark', name: wanted }
          }
          return on.name !== undefined && !args.length && name !== 'ToList' ? { k: 'bookmark', name: on.name } : on
        case 'text':
          if (name === 'Replace' && args.length === 2) {
            const [a, b] = args.map(plain)
            return a && b !== undefined ? text(on.v.split(a).join(b)) : unknown
          }
          if (name === 'Trim') return text(on.v.trim())
          if (name === 'ToString' || name === 'ToLower' || name === 'ToUpper')
            return on.v.includes('{') || name === 'ToString'
              ? on
              : text(name === 'ToLower' ? on.v.toLowerCase() : on.v.toUpperCase())
          if (name === 'Equals' && said !== undefined && !on.v.includes('{')) return yes(on.v === said)
          return unknown
        case 'number':
        case 'yes':
        case 'formula':
          return name === 'ToString' ? text(plain(on)!) : unknown
        case 'path':
          return outside(on.name + '.' + name, args, e)
        case 'each':
        case 'point':
        case 'null':
          return looks.test(name) || name === 'ToString' ? on : unknown
        default: {
          const call = say(e)
          // Tasks are followed through what they wrap.
          if (/^(ContinueWith)$/.test(name)) return perform(first)
          if (!looks.test(name) && !quiet.test('.' + name) && !quiet.test(call)) left(call)
          return unknown
        }
      }
    }
    /** A call of the SDK or of .NET. */
    function outside(full: string, args: Value[], e: Expr): Value {
      const first = args[0]
      const said = first && plain(first)
      const command = calls.find(([call]) => call.test(full))
      if (command) return step({ do: 'command', id: command[1] })
      const [type, ...rest] = full.split('.')
      const name = rest.at(-1) ?? type
      const of = classes.get(type)
      if (of && rest.length === 1) return invoke({ k: 'class', of }, name, args, e, new Env())
      switch (full) {
        case 'FrameworkApplication.GetPlugInWrapper':
          return said ? { k: 'command', id: said } : unknown
        case 'FrameworkApplication.ExecuteCommand':
        case 'FrameworkApplication.SetCurrentToolAsync':
          if (said) return step({ do: 'command', id: said })
          break
        case 'FrameworkApplication.OpenBackstage':
          if (said) return step({ do: 'command', id: said })
          break
        case 'docks.Find':
          return said ? { k: 'pane', id: said } : unknown
        case 'panes.Create':
          if (said) return step({ do: 'pane', id: said })
          break
        case 'panes.OpenTablePane':
        case 'panes.CreateTablePane': {
          const layer = layerOf(first)
          if (layer) return step({ do: 'table', layer })
          break
        }
        case 'state.Activate':
        case 'state.Deactivate':
          if (said) return step({ do: 'state', id: said, on: name === 'Activate' })
          break
        case 'PropertySheet.ShowDialog':
          if (said) return step({ do: 'options', page: (args[1] && plain(args[1])) || said })
          break
        case 'view.GetSelectedLayers':
          return { k: 'layers', layer: { pick: 'selected' } }
        case 'map.GetLayersAsFlattenedList':
          return { k: 'layers', layer: { pick: 'first' } }
        case 'map.FindLayers':
          return said ? { k: 'layers', layer: { name: said } } : unknown
        case 'map.GetBookmarks':
        case 'QueuedTask.Bookmarks':
          return { k: 'bookmarks' }
        case 'map.SetSelection':
          if (first?.k === 'null') return step({ do: 'command', id: 'esri_mapping_clearSelectionButton' })
          break
        case 'map.SetBasemapLayers':
          if (first?.k === 'path') return step({ do: 'basemap', name: last(first.name) })
          break
        case 'view.ZoomTo':
        case 'view.ZoomToAsync': {
          if (first?.k === 'bookmark' && first.name !== undefined) return step({ do: 'zoom', bookmark: first.name })
          const layer = layerOf(first)
          if (layer) {
            // The second argument asks for the selected features only.
            if (args[1] && truth(args[1])) return step({ do: 'command', id: 'esri_mapping_zoomToSelectionButton' })
            return step({ do: 'zoom', layer })
          }
          break
        }
        case 'view.ClientToMap':
        case 'view.ScreenToMap':
          return { k: 'point', degrees: false }
        case 'geometry.Project':
          return first?.k === 'point' && args[1]?.k === 'path' && /WGS84$/.test(args[1].name)
            ? { ...first, degrees: true }
            : unknown
        case 'Path.Combine': {
          // Where an add-in is installed is not known, but which of its own files it means is.
          const known = args.map(plain)
          const at = known.lastIndexOf(undefined)
          return at === args.length - 1 ? unknown : text(known.slice(at + 1).join('\\'))
        }
        case 'Geoprocessing.MakeValueArray':
          return { k: 'made', type: 'values', set: new Map(), args, items: [] }
        case 'Geoprocessing.ExecuteToolAsync':
        case 'Geoprocessing.OpenToolDialog':
        case 'Geoprocessing.OpenToolDialogAsync': {
          const list = args[1]
          const values = list?.k === 'made' ? (list.type === 'values' ? list.args : list.items) : []
          if (said)
            return step({ do: 'tool', tool: said, values: values.map((v) => plain(v) ?? ('layer' in v && 'name' in v.layer ? v.layer.name : null)), run: name === 'ExecuteToolAsync' }) // prettier-ignore
          break
        }
        case 'MessageBox.Show': {
          // Before the text, WPF's own takes the window that it belongs to.
          const [body, title, buttons] =
            said === undefined && args.length > 1 && (first.k === 'path' || first.k === 'class') ? args.slice(1) : args
          const shown = body && plain(body)
          if (shown === undefined) {
            left('MessageBox.Show')
            return unknown
          }
          const heading = title && plain(title)
          step({ do: 'message', text: shown, ...(heading && { title: heading }) })
          if (buttons && !(buttons.k === 'path' && /\.OK$/.test(buttons.name))) left('the answer to ' + shown)
          return unknown
        }
        case 'FrameworkApplication.AddNotification': {
          const shown = first?.k === 'made' && first.set.get('Message')
          const body = shown && plain(shown)
          const title = first?.k === 'made' && first.set.get('Title')
          if (body) return step({ do: 'message', text: body, ...(title && plain(title) && { title: plain(title) }) })
          break
        }
        case 'Process.Start': {
          const info = first?.k === 'made' ? (first.set.get('FileName') ?? first.args[0]) : first
          const url = info && plain(info)
          if (url && /^https?:\/\//i.test(url)) return step({ do: 'web', url })
          break
        }
        case 'string.Format':
        case 'String.Format':
          return said === undefined ? unknown : format(said, args.slice(1))
        case 'string.Concat':
        case 'String.Concat':
          return args.reduce<Value>((a, b) => join(a, b), text(''))
        case 'string.IsNullOrEmpty':
        case 'String.IsNullOrEmpty':
        case 'string.IsNullOrWhiteSpace':
        case 'String.IsNullOrWhiteSpace':
          return yes(said === '')
        case 'HttpUtility.UrlEncode':
        case 'Uri.EscapeDataString':
        case 'WebUtility.UrlEncode':
          return first?.k === 'text' ? (first.v.includes('{') ? first : text(encodeURIComponent(first.v))) : unknown
        case 'QueuedTask.Run':
        case 'Task.Run':
        case 'BackgroundTask.Run':
        case 'thread.Invoke':
        case 'thread.InvokeAsync':
        case 'thread.BeginInvoke':
          return perform(args.find((v) => v.k === 'lambda' || (v.k === 'path' && classes.has(v.name.split('.')[0]))))
      }
      if (type === 'Math' && operationOf(name)) {
        const taken = args.filter((v) => v.k !== 'path').map(sum)
        if (taken.length && taken.every((v) => v !== undefined))
          return summed(operationWith(operationOf(name)!, taken as (number | string)[]))
      }
      if (full === 'state.Contains' && said) return { k: 'holds', state: said, not: false }
      if (filling && /Event\.Subscribe$/.test(full)) {
        // A list that is filled again whenever the map changes.
        const view: [string, Value][] = ['IncomingView', 'MapView'].map((each) => [each, path('view')])
        return perform(first, [{ k: 'made', type: 'args', args: [], set: new Map(view), items: [] }])
      }
      if (!looks.test(full) && !quiet.test(full)) left(full)
      return unknown
    }
    function step(found: AddInStep): Value {
      steps.push(found)
      return unknown
    }
    /** A value that sums can work with. */
    const sum = (v: Value) => (v.k === 'number' ? v.v : v.k === 'formula' ? v.of : undefined)
    const summed = (of: number | string): Value =>
      typeof of === 'number' ? { k: 'number', v: of } : { k: 'formula', of }
    function join(a: Value, b: Value): Value {
      const [x, y] = [plain(a), plain(b)]
      return x === undefined || y === undefined ? unknown : text(x + y)
    }

    function evaluate(e: Expr, env: Env): Value {
      if (--budget < 0) throw Error('Too long to follow.')
      switch (e.t) {
        case 'value':
          return e.value === null
            ? { k: 'null' }
            : typeof e.value === 'string'
              ? text(e.value)
              : typeof e.value === 'number'
                ? { k: 'number', v: e.value }
                : yes(e.value)
        case 'text':
          return e.parts.reduce<Value>((all, part) => join(all, typeof part === 'string' ? text(part) : evaluate(part, env)), text('')) // prettier-ignore
        case 'name': {
          const { name } = e
          const held = env.get(name)
          if (held) return held
          const self = env.get('this')
          if (name === 'this' || name === 'base') return self ?? unknown
          if (name === 'ActiveMapView') return path('view')
          if (self?.k === 'class') {
            const found = member(self.of, name)
            if (found) return found
            if (own(self.of, name)) return path(self.of.name + '.' + name)
            if (name === 'Caption' || name === 'Text') return get(self, name)
          }
          const of = classes.get(name)
          return of ? { k: 'class', of } : path(name)
        }
        case 'member':
          return get(evaluate(e.on, env), e.name)
        case 'index': {
          const on = evaluate(e.on, env)
          e.at.forEach((at) => evaluate(at, env))
          return on.k === 'layers' ? { k: 'layer', layer: on.layer } : unknown
        }
        case 'lambda':
          return { k: 'lambda', params: e.params, body: e.body, env }
        case 'new': {
          const args = e.args.map((a) => evaluate(a, env))
          const set = new Map(e.set.map(([name, v]) => [name, evaluate(v, env)] as const))
          const items = e.items.map((v) => evaluate(v, env))
          if (e.type === 'Uri') return args[0] ?? unknown
          if (e.type === 'StringBuilder') return unknown
          return { k: 'made', type: e.type, args, set, items }
        }
        case 'choice': {
          const test = truth(evaluate(e.test, env))
          if (test !== undefined) return evaluate(test ? e.yes : e.no, env)
          evaluate(e.yes, env)
          evaluate(e.no, env)
          return unknown
        }
        case 'is': {
          const on = evaluate(e.on, env)
          if (e.as) env.set(e.as, on)
          // What is looked up is taken to be there: the command is read for when it works.
          if (on.k === 'null') return yes(e.none !== e.not)
          return yes(e.none === e.not)
        }
        case 'assign':
          return assign(e, env)
        case 'op':
          return operate(e.op, e.args, env)
        case 'call': {
          if (e.fn.t === 'name') {
            const { name } = e.fn
            const args = e.args.map((a) => evaluate(a, env))
            const held = env.get(name)
            if (held?.k === 'lambda') return perform(held, args)
            const self = env.get('this')
            if (name === 'throw') return unknown
            return self ? invoke(self, name, args, e.fn, env) : unknown
          }
          if (e.fn.t === 'member') {
            const on = evaluate(e.fn.on, env)
            const args = e.args.map((a) => evaluate(a, env))
            if (e.fn.on.t === 'name' && e.fn.on.name === 'base') return unknown
            if (e.fn.name === 'Invoke' && on.k === 'lambda') return perform(on, args)
            return invoke(on, e.fn.name, args, e.fn, env)
          }
          evaluate(e.fn, env)
          return unknown
        }
        default:
          return unknown
      }
    }
    function assign({ op, to, from }: Extract<Expr, { t: 'assign' }>, env: Env): Value {
      const before = op === '=' ? undefined : evaluate(to, env)
      const given = evaluate(from, env)
      const value =
        op === '=' || op === '??='
          ? given
          : op === '+='
            ? before?.k === 'number' && given.k === 'number'
              ? ({ k: 'number', v: before.v + given.v } as Value)
              : before!.k === 'text'
                ? join(before!, given)
                : unknown
            : op === '-=' && before?.k === 'number' && given.k === 'number'
              ? ({ k: 'number', v: before.v - given.v } as Value)
              : unknown
      if (to.t === 'name') {
        const self = env.get('this')
        if (!env.change(to.name, value)) {
          // A name that was not declared here is a field, of the class or of the SDK's that it comes from.
          if (self?.k === 'class') keep(self.of, to.name, value)
          else env.set(to.name, value)
        }
      } else if (to.t === 'member') {
        const on = evaluate(to.on, env)
        if (on.k === 'made') on.set.set(to.name, value)
        else if (on.k === 'path' && on.name === 'FrameworkApplication' && to.name === 'CurrentTool') {
          const id = plain(value)
          if (id) step({ do: 'command', id })
          else left('FrameworkApplication.CurrentTool')
        } else if (on.k === 'class' && (to.on.t !== 'name' || to.on.name === 'this') && on === env.get('this'))
          keep(on.of, to.name, value)
        // Handlers of events and the look of its own window or button are not what the command is for.
        else if (
          op !== '+=' &&
          op !== '-=' &&
          to.name !== 'Handled' &&
          !(on.k === 'path' && /^(app|Mouse|Cursor)/.test(on.name))
        )
          left(say(to))
      }
      return value
    }
    function operate(op: string, args: Expr[], env: Env): Value {
      const a = evaluate(args[0], env)
      if (args.length === 1) {
        if (op === '!') return a.k === 'yes' ? yes(!a.v) : a.k === 'holds' ? { ...a, not: !a.not } : unknown
        const only = sum(a)
        return only === undefined ? unknown : op === '-' ? summed(operationWith('-', [0, only])) : a
      }
      const known = truth(a)
      if (op === '&&' && known === false) return a
      if (op === '||' && known === true) return a
      if (op === '??' && a.k !== 'null' && a.k !== 'unknown') return a
      const b = evaluate(args[1], env)
      if (op === '??') return b
      if (op === '&&' || op === '||') {
        const other = truth(b)
        if (known === undefined) return other === (op === '||') ? b : unknown
        return b
      }
      if (op === '==' || op === '!=') {
        const same = (v: boolean) => yes(v === (op === '=='))
        if (a.k === 'null' || b.k === 'null') return same(a.k === b.k)
        const [x, y] = [plain(a), plain(b)]
        if (x !== undefined && y !== undefined && !(x + y).includes('{')) return same(x === y)
        // The button that was pressed.
        return unknown
      }
      if (op === '+' && (a.k === 'text' || b.k === 'text')) return join(a, b)
      if (a.k === 'number' && b.k === 'number') {
        const number = (v: number): Value => ({ k: 'number', v })
        switch (op) {
          case '+':
            return number(a.v + b.v)
          case '-':
            return number(a.v - b.v)
          case '*':
            return number(a.v * b.v)
          case '/':
            return number(a.v / b.v)
          case '%':
            return number(a.v % b.v)
          case '<':
            return yes(a.v < b.v)
          case '>':
            return yes(a.v > b.v)
          case '<=':
            return yes(a.v <= b.v)
          case '>=':
            return yes(a.v >= b.v)
        }
      }
      const [x, y] = [sum(a), sum(b)]
      if (x !== undefined && y !== undefined && /^[-+*/%]$/.test(op)) return summed(operationWith(op, [x, y]))
      return unknown
    }

    /** The names that a block gives a value. */
    function assigned(body: unknown, into = new Set<string>()): Set<string> {
      if (Array.isArray(body)) body.forEach((each) => assigned(each, into))
      else if (body && typeof body === 'object') {
        const node = body as { t?: string; to?: Expr; fn?: Expr }
        if (node.t === 'assign') {
          const to = node.to!
          if (to.t === 'name') into.add(to.name)
        }
        // list.Add(...)
        if (node.t === 'call' && node.fn?.t === 'member' && node.fn.on.t === 'name') into.add(node.fn.on.name)
        Object.values(body).forEach((each) => typeof each === 'object' && assigned(each, into))
      }
      return into
    }
    type Result = { value?: Value } | undefined
    /** Whether a block ends in a return, with nothing on the way but a message. */
    const leaves = (body: Stmt[]): boolean => {
      const end = body.at(-1)
      return !!end && (end.t === 'return' || end.t === 'leave' || (end.t === 'block' && leaves(end.body)))
    }
    function run(body: Stmt[], env: Env): Result {
      for (const s of body) {
        const result = statement(s, env)
        if (result) return result
      }
    }
    /** Follows a part that may not be reached or may run many times: whatever it does counts as not understood. */
    function maybe(body: Stmt[], env: Env, what: string) {
      const before = did()
      const kept = steps.length
      const apart = new Env(env)
      const names = assigned(body)
      const self = env.get('this')
      run(body, apart)
      // Nobody knows what these are after it.
      for (const name of names)
        if (!env.change(name, unknown) && self?.k === 'class' && fields.get(self.of)?.has(name))
          keep(self.of, name, unknown)
      if (did() === before) return
      steps.length = kept
      left(what)
    }
    function statement(s: Stmt, env: Env): Result {
      switch (s.t) {
        case 'expr':
          evaluate(s.expr, env)
          return
        case 'let':
          env.set(s.name, s.init ? evaluate(s.init, env) : unknown)
          return
        case 'block':
          return run(s.body, env)
        case 'return':
          return { value: s.value && evaluate(s.value, env) }
        case 'leave':
          return {}
        case 'try': {
          const result = run(s.body, env)
          run(s.last, env)
          return result
        }
        case 'if': {
          const asked = evaluate(s.test, env)
          const test = truth(asked)
          if (test !== undefined) return run(test ? s.yes : s.no, env)
          if (asked.k === 'holds') {
            // On when it is off and off when it is on.
            const before = [steps.length, unread.size]
            run(s.yes, new Env(env))
            run(s.no, new Env(env))
            const [a, b, more] = steps.slice(before[0])
            if (
              unread.size === before[1] &&
              a?.do === 'state' &&
              b?.do === 'state' &&
              !more &&
              a.id === asked.state &&
              b.id === a.id &&
              a.on === asked.not &&
              b.on === !asked.not
            ) {
              steps.length = before[0]
              step({ do: 'state', id: a.id, on: 'toggle' })
              return
            }
            steps.length = before[0]
          }
          // A test that Arcer cannot answer, before a message and a return, asks whether the command can work at all.
          if (!s.no.length && leaves(s.yes)) {
            const before = [steps.length, unread.size]
            run(s.yes, new Env(env))
            const guard = unread.size === before[1] && steps.slice(before[0]).every((each) => each.do === 'message')
            steps.length = before[0]
            if (!guard) left('if')
            return
          }
          maybe([...s.yes, ...s.no], env, 'if')
          return
        }
        case 'for': {
          run(s.start, env)
          for (let n = 0; s.test && n < 200; n++) {
            const on = truth(evaluate(s.test, env))
            if (on === undefined) break
            if (!on) return
            const result = run(s.body, env)
            if (result?.value) return result
            s.step.forEach((each) => evaluate(each, env))
          }
          maybe(s.body, env, 'for')
          return
        }
        case 'each': {
          const over = evaluate(s.over, env)
          if (over.k === 'made' && (over.items.length || over.type === '')) {
            for (const item of over.items.slice(0, 500)) {
              env.set(s.name, item)
              const result = run(s.body, env)
              if (result?.value) return result
            }
            return
          }
          const each = over.k === 'layers' ? 'layers' : over.k === 'bookmarks' ? 'bookmarks' : undefined
          if (over.k === 'layers' && ('name' in over.layer || over.layer.pick === 'selected')) {
            // The same for each chosen layer is what a step on the chosen layers means.
            env.set(s.name, { k: 'layer', layer: over.layer })
            return run(s.body, env)
          }
          if (each) {
            env.set(s.name, { k: 'each', from: each })
            const before = steps.length
            run(s.body, env)
            if (steps.length > before) {
              steps.length = before
              left('foreach')
            }
            return
          }
          maybe(s.body, env, 'foreach')
          return
        }
        case 'other':
          if (s.text === ',') return run(s.body, env)
          maybe(s.body, env, s.text)
          return
      }
    }
    return {
      /** Goes through the first of these methods that the control's class has. */
      enter(names: string[], args: (name: string) => Value[] = () => []) {
        // Module:Method is a command without a class of its own.
        const [module, method] = control.className.split(':')
        const ends = method && [...classes.values()].filter((c) => own(c, method))
        const of = ends
          ? (ends.find((c) => c.name === last(module)) ?? (ends.length === 1 ? ends[0] : undefined))
          : classes.get(last(control.className))
        if (!of) return false
        const name = ends ? method : names.find((n) => own(of, n))
        if (!name) return false
        try {
          enter(of, name, args(name))
        } catch {
          left(name)
        }
        return true
      },
      /** Goes through what fills a combo box, gallery or dynamic menu. */
      fill() {
        filling = true
        const found = [
          [last(control.className)],
          ['OnDropDownOpened', 'OnDropDownOpening', 'OnPopup'],
          ['OnUpdate'],
        ].map((names) => this.enter(names))
        filling = false
        // What it does on the way is not what the control is for.
        steps.length = 0
        unread.clear()
        return found.some(Boolean)
      },
      command: (): CommandReading => ({ steps, unread: [...unread] }),
      list: (): ListReading => ({ items: [...new Set(items)].filter(Boolean), ...(from && { from }), refs }),
      sketch() {
        const of = classes.get(last(control.className))
        const type = of && fields.get(of)?.get('SketchType')
        return type?.k === 'path' ? last(type.name) : undefined
      },
    }
  }

  /**
   * A field that starts as null is a window that is not open yet, or something that another command has to choose first.
   * So a command is read both ways, and the way that gets past its messages counts.
   */
  function either(read: (filled: boolean) => CommandReading | undefined) {
    const [fresh, filled] = [read(false), read(true)]
    if (!fresh || !filled) return fresh ?? filled
    const acts = (r: CommandReading) => r.steps.some((each) => each.do !== 'message')
    if (acts(fresh)) return fresh
    return acts(filled) || filled.unread.length || filled.steps.length ? filled : fresh
  }
  return {
    failed,
    /** Whether the class is in the source at all. */
    has: (className: string) => classes.has(last(className)),
    /** What a button does when it is pressed. Undefined without its source. */
    button(control: Control): CommandReading | undefined {
      return either((filled) => {
        const code = reading(control, filled)
        return code.enter(['OnClick']) ? code.command() : undefined
      })
    },
    /** What a map tool does with a click or a shape drawn on the map. */
    tool(control: Control): CommandReading | undefined {
      const code = reading(control)
      code.fill()
      const sketch = code.sketch()
      const point: Value = { k: 'point', degrees: false }
      if (code.enter(['OnSketchCompleteAsync'], () => [sketch === 'Point' ? point : unknown]))
        return { ...code.command(), sketch: sketch ?? 'Unknown' }
      // Without a sketch it is the press on the map that counts.
      if (!code.enter(['HandleMouseDownAsync', 'OnToolMouseDown', 'HandleMouseUpAsync', 'OnToolMouseUp'])) return
      return { ...code.command(), sketch: 'Point' }
    },
    /** What choosing an item, or pressing Enter in a box, does. */
    choice(control: Control): CommandReading | undefined {
      const code = reading(control)
      code.fill()
      const chosen: Value = text('{value}')
      const item: Value = { k: 'made', type: 'ComboBoxItem', args: [chosen], set: new Map([['Text', chosen], ['Name', chosen]]), items: [] } // prettier-ignore
      return code.enter(['OnSelectionChange', 'OnEnter', 'OnTextChange', 'OnClick'], () => [item])
        ? code.command()
        : undefined
    },
    /** What a combo box, gallery or dynamic menu is filled with. */
    list(control: Control): ListReading | undefined {
      const code = reading(control)
      return code.fill() ? code.list() : undefined
    },
    /** A constant that a class holds or a property starts as, for text that a view binds to. */
    constant(className: string, name: string): string | undefined {
      const of = classes.get(last(className))
      const read = of && (of.members.get(name) ?? of.members.get('_' + name[0].toLowerCase() + name.slice(1)))
      if (!read) return
      const find = (body: Expr | Stmt[] | undefined): string | undefined => {
        if (!body) return
        if (!Array.isArray(body)) {
          if (body.t === 'value') return typeof body.value === 'string' ? body.value : undefined
          const field = body.t === 'name' ? body.name : body.t === 'member' ? body.name : ''
          return field && field !== name ? find(quietly(of.members.get(field))) : undefined
        }
        const only = body.length === 1 ? body[0] : undefined
        return only?.t === 'return' ? find(only.value) : undefined
      }
      return find(quietly(read)) || undefined
    },
  }
}
function quietly<T>(read: (() => T) | undefined) {
  try {
    return read?.()
  } catch {
    return
  }
}
