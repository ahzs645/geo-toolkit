import type { ToolModel } from './code.js'

type Json = Record<string, unknown>
const object = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
const isData = (type: string) => /^DE|Layer$|TableView$/.test(type)
const isTrue = (v: unknown) => v === true || v === 'true'

// Everything ArcGIS Pro was seen to write. What is not here may change what a step does, so the model is not run.
const variableKeys = new Set(
  'id title connection_type param_name datatype value value_json value_xml intermediate derived marked altered current addtodisplay'.split(
    ' ',
  ),
)
const processKeys = new Set(
  'id title tool_type path system_tool params precondition_id current marked altered updated'.split(' '),
)
const portKeys = new Set(['altered', 'direction', 'element_id', 'value'])
/** Names between percent signs that ArcGIS fills in itself; any other is another variable of the model. */
const places = /^(scratchgdb|scratchfolder|scratchworkspace|workspace|n)$/i
const inline = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(inline)
    : [...text(value).matchAll(/%([^%\s][^%]*)%/g)].map((m) => m[1]).filter((name) => !places.test(name))

/** "Buffer_analysis" and "analysis.Buffer" name the same tool. */
export function dotted(tool: string) {
  const [, name, box] = /^(\w+)_([a-z0-9]+)$/i.exec(tool) ?? []
  return name ? (/^3d$/i.test(box) ? 'ddd' : box.toLowerCase()) + '.' + name : tool
}
type Port = ToolModel['steps'][number]['ports'][number]
export type Process = {
  id?: string
  label: string
  call: string
  ports: Port[]
  /** The variable that has to be there first: the step's precondition. */
  after?: string[]
  settings?: Record<string, string>
}
/** A variable as a toolbox keeps it. */
export type Kept = ToolModel['variables'][number] & {
  /** It holds data, not a value such as a number or an expression. */
  data?: boolean
  /** Marked for the map. */
  display?: boolean
  /** Its value is there in a form that is not read. */
  unread?: boolean
}
export type ReadModel = {
  model: ToolModel
  problems: string[]
  /** Data the model reads from its author's computer. The person chooses a layer of theirs in its place. */
  asks: {
    name: string
    label: string
    type: string
    help: string
    /** What it is called there, where the model names a layer or data of its project and no folder. */
    value?: string
  }[]
}

/**
 * Values without the folders of their author's computer: "C:\\Users\\x\\work.gdb\\plots" as "work.gdb/plots". The stand-in only
 * tells data apart by such names, so two paths that would come out the same get a number.
 */
function shortener() {
  const taken = new Map<string, string>()
  const one = (path: string) => {
    const segments = path.split(/[\\/]+/).filter(Boolean)
    const box = segments.findIndex((name) => /\.(gdb|mdb|sde)$/i.test(name))
    const short = segments.slice(box < 0 ? -1 : box).join('/')
    const full = segments.join('/').toLowerCase()
    for (let n = 1; ; n++) {
      const name = n > 1 ? n + '/' + short : short
      const by = taken.get(name.toLowerCase()) ?? full
      taken.set(name.toLowerCase(), by)
      if (by === full) return name
    }
  }
  const all = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(all)
      : typeof value === 'string'
        ? value.replace(/(?:(?<![A-Za-z])[A-Za-z]:[\\/]|(?<![\\\w:])\\\\(?=\w))[^;,'"\n]*/g, one)
        : value
  return all
}
/** Puts the steps in the order their data flows. What cannot be known for certain is added to `problems`. */
export function arrange(
  variables: Kept[],
  processes: Process[],
  outputs: ReadonlySet<string>,
  problems: Set<string>,
): ReadModel {
  const short = shortener()
  // A name without a folder is that of a layer or of data in the project.
  const bare = new Set(variables.filter((v) => !/[\\/;%]/.test(text(v.value))).map((v) => v.id))
  for (const v of variables) if (v.value !== undefined) v.value = short(v.value)
  for (const port of processes.flatMap((p) => p.ports)) if (port.value !== undefined) port.value = short(port.value)
  const byId = new Map(variables.map((v) => [v.id, v]))
  const byName = new Map(
    variables.flatMap((v) => [v.label, v.param].flatMap((name) => (name ? [[name.toLowerCase(), v] as const] : []))),
  )
  const maker = new Map<string, number>()
  processes.forEach((p, i) =>
    p.ports.forEach((port) => {
      if (!port.out) return
      for (const id of port.ids ?? []) {
        if (maker.has(id)) problems.add('two steps that make ' + (byId.get(id)?.label ?? id))
        maker.set(id, i)
      }
    }),
  )
  /** The variables a value needs: those between its percent signs, and those in theirs. */
  function named(value: unknown, where: string, seen: Set<string>) {
    for (const name of inline(value)) {
      const v = byName.get(name.toLowerCase())
      if (!v) problems.add('%' + name + '% inside ' + where + ', which is not a variable of the model')
      else if (!seen.has(v.id)) {
        seen.add(v.id)
        if (!maker.has(v.id)) named(v.value, v.label, seen)
      }
    }
    return seen
  }
  /** What a step takes in. One that is only waited for is still a result of its own. */
  const read = new Set<string>()
  const needs = processes.map((p) => {
    const found = new Set<string>()
    for (const port of p.ports) {
      named(port.value, port.name + ' of the step ' + p.label, found)
      for (const id of port.ids ?? []) {
        if (!port.out) found.add(id)
        if (port.out || !maker.has(id)) named(byId.get(id)?.value, byId.get(id)?.label ?? id, found)
      }
    }
    for (const id of found) read.add(id)
    // A step waits for its preconditions. The run looks at their values: it leaves the step out when one is false.
    for (const id of p.after ?? []) {
      const v = byId.get(id)
      if (v && (maker.has(id) || !v.unread || v.value !== undefined)) found.add(id)
      else problems.add('the precondition of the step ' + p.label)
      if (!maker.has(id)) named(v?.value, v?.label ?? id, found)
    }
    return found
  })
  // A step runs once everything it reads has been made. One that changes its input makes a new variable of it.
  const steps: Process[] = []
  const waiting = new Set(processes.keys())
  while (waiting.size) {
    const next = [...waiting].find((i) => [...needs[i]].every((id) => !maker.has(id) || !waiting.has(maker.get(id)!)))
    if (next === undefined) {
      problems.add('steps that wait for each other')
      steps.push(...[...waiting].map((i) => processes[i]))
      break
    }
    waiting.delete(next)
    steps.push(processes[next])
  }
  const asks: ReadModel['asks'] = []
  const same = new Map<string, string>()
  for (const v of variables) {
    if (!read.has(v.id) || maker.has(v.id) || v.param) continue
    if (v.data) {
      const was = text(v.value).split(/[\\/]/).slice(-1)[0].trim()
      // Models often have the same layer in several places. One field answers for all of them.
      const again = was ? same.get(text(v.value).toLowerCase()) : undefined
      const name = again ?? 'data:' + v.id
      if (!again) same.set(text(v.value).toLowerCase(), name)
      if (!again)
        asks.push({
          name,
          label: v.label,
          type: v.type ?? 'GPFeatureLayer',
          help:
            'The model reads this from its author’s computer' +
            (was && was !== v.label ? ' (' + was + ')' : '') +
            '. Choose the layer of yours that takes its place.',
          ...(was && bare.has(v.id) ? { value: was } : {}),
        })
      v.param = name
      delete v.value
    } else if (v.unread) problems.add('the stored value of ' + v.label)
    else if (v.value === undefined) problems.add('a value for ' + v.label)
  }
  const made = [...maker.keys()].flatMap((id) => byId.get(id) ?? [])
  const wanted = made.filter((v) => v.display || (v.param && outputs.has(v.param)))
  const show = (wanted.length ? wanted : made.filter((v) => !read.has(v.id))).map((v) => v.id)
  return {
    model: {
      variables: variables.map(({ data: _data, display: _display, unread: _unread, ...v }) => v),
      steps,
      show,
    },
    problems: [...problems],
    asks,
  }
}

/**
 * The steps of a ModelBuilder model (`tool.model` in an .atbx) in the order their data flows, with the parameters it keeps.
 * What cannot be read for certain goes into `problems` by name, and the model is then shown but not run.
 */
export function readModel(
  source: unknown,
  params: { name: string; output: boolean }[],
  label: (v: unknown) => string,
): ReadModel {
  const root = object(source)
  const problems = new Set<string>()
  for (const key of Object.keys(root))
    if (!['version', 'updated', 'variables', 'processes'].includes(key))
      problems.add(
        key === 'environments' ? 'the model’s own environment settings' : 'the part “' + key + '” of the model',
      )
  const variables = array(root.variables).map((raw): Kept => {
    const v = object(raw)
    const name = label(v.title) || text(v.param_name) || 'variable ' + text(v.id)
    for (const key of Object.keys(v)) if (!variableKeys.has(key)) problems.add('“' + key + '” of ' + name)
    if (v.connection_type !== undefined && v.connection_type !== 'Parameter')
      problems.add('the ' + text(v.connection_type) + ' connection of ' + name)
    const type = text(object(v.datatype).type)
    return {
      id: text(v.id),
      label: name,
      ...(type ? { type } : {}),
      ...(v.value === undefined ? {} : { value: v.value }),
      ...(text(v.param_name) ? { param: text(v.param_name) } : {}),
      data: isData(type),
      display: isTrue(v.addtodisplay),
      unread: v.value === undefined && (v.value_json !== undefined || v.value_xml !== undefined),
    }
  })
  const ids = new Set(variables.map((v) => v.id))
  const processes = array(root.processes).map((raw): Process => {
    const p = object(raw)
    const name = label(p.title) || text(p.system_tool) || text(p.path) || 'step ' + text(p.id)
    // Settings of a step are known only in the form that ModelBuilder here gives them.
    const settings = Object.entries(object(p.environments)).map(([key, v]) => [key, object(v).value])
    const plain = settings.length > 0 && settings.every(([, value]) => typeof value === 'string')
    for (const key of Object.keys(p))
      if (!processKeys.has(key) && !(plain && key === 'environments')) problems.add('“' + key + '” of the step ' + name)
    const after = (Array.isArray(p.precondition_id) ? p.precondition_id : [p.precondition_id ?? ''])
      .map(text)
      .filter(Boolean)
    const call = text(p.system_tool) ? dotted(text(p.system_tool)) : ''
    if (!call) problems.add('the step ' + name + ', which runs another custom tool')
    const ports = Object.entries(object(p.params)).map(([port, bound]): Port => {
      const b = object(bound)
      const from = array(b.element_id ?? []).length
        ? array(b.element_id).map(text)
        : b.element_id === undefined
          ? undefined
          : [text(b.element_id)]
      const where = port + ' of the step ' + name
      if (
        Object.keys(b).some((key) => !portKeys.has(key)) ||
        (from && b.value !== undefined) ||
        (!from && b.value === undefined)
      )
        problems.add('how ' + where + ' gets its value')
      if (from?.some((id) => !ids.has(id))) problems.add('the variable behind ' + where)
      if (b.direction === 'out' && from?.length !== 1) problems.add('the output ' + where)
      return {
        name: port,
        ...(b.direction === 'out' ? { out: true } : {}),
        ...(from ? { ids: from } : { value: b.value }),
      }
    })
    return {
      label: name,
      call: call || name,
      ports,
      ...(after.length ? { after } : {}),
      ...(plain ? { settings: Object.fromEntries(settings) as Record<string, string> } : {}),
    }
  })
  return arrange(variables, processes, new Set(params.filter((p) => p.output).map((p) => p.name)), problems)
}
