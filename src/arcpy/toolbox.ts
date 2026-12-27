import JSZip from 'jszip'
import type { CodeParam, ModelOf, Sources, ToolCode } from './code.js'
import type { Parameter } from './code.js'
import { linkText, sourceCollector, type ToolFiles } from './sources.js'
import { readModel, type ReadModel } from './tool-model.js'

/** What a toolbox says about how a tool runs. `script` is where it is: in the toolbox itself, or a path from it. */
export type FoundCode = Omit<ToolCode, 'main' | 'validation' | 'model'> & {
  model?: ModelOf<FoundCode>
  /** The toolbox it is in, where that is not the one of the tool that runs it. */
  at?: string
  script?: { text: string; name: string } | { link: string }
  validation?: { text: string; name: string }
}
/** A geoprocessing form. `params` is absent when the file does not say what the form contains. */
export type ToolForm = { name: string; title: string; tip: string; params?: Parameter[]; code?: FoundCode }
export type Toolbox = {
  title: string
  sections: { title: string; tools: ToolForm[] }[]
  /** What could not be read, in words for the import preview. */
  problems: string[]
}
export const isToolbox = (path: string) => /\.(atbx|pyt|tbx)$/i.test(path)
export const toolboxName = (path: string) =>
  path
    .split('/')
    .slice(-1)[0]
    .replace(/\.(atbx|pyt|tbx)$/i, '')

// ArcGIS Pro's default names say nothing about the toolbox, so its file name is used instead.
const titleOf = (label: string, path: string) =>
  !label.trim() || /^(new |python )?toolbox( ?\(?\d+\)?)?$/i.test(label.trim()) ? toolboxName(path) : label.trim()

export const stable = (v: string) => v.replace(/[^a-z0-9_:.-]/gi, '-').replace(/^[^a-z0-9_]+/i, '') || 'item'
/** Tool help is stored as escaped HTML. Only its words are kept. */
export function plainText(value: string) {
  const text = /<[a-z!/]/i.test(value) ? new DOMParser().parseFromString(value, 'text/html').body.textContent! : value
  return text.replace(/\s+/g, ' ').trim()
}

// Names as the Geoprocessing pane and .pyt.xml metadata write them.
const typeNames: Record<string, string> = {
  DEDbaseTable: 'dBASE Table',
  DERasterDataset: 'Raster Dataset',
  DERemoteDatabaseFolder: 'Database Connections',
  DEShapeFile: 'Shapefile',
  DEType: 'Data Element',
  DEUtilityNetwork: 'Utility Network',
  GPDate: 'Date',
  GPFeatureRecordSetLayer: 'Feature Set',
  GPMultiValue: 'Multiple Value',
  GPRasterDataLayer: 'Raster Data Layer',
  GPRecordSet: 'Record Set',
  GPSQLExpression: 'SQL Expression',
  GPStringHidden: 'String Hidden',
  GPType: 'Any Value',
}
function typeName(type: string) {
  const name = type.trim()
  if (Object.prototype.hasOwnProperty.call(typeNames, name)) return typeNames[name]
  // GPFeatureLayer, DEFeatureClass, GPSARemap. Toolboxes may also use the display name directly.
  return /^(GP|DE)[A-Z]/.test(name)
    ? name.replace(/^(GPSA(?=[A-Z][a-z])|GP|DE)/, '').replace(/([a-z])([A-Z])/g, '$1 $2')
    : name || 'String'
}
type Definition = {
  name: string
  label: string
  types: string[]
  multiple: boolean
  required: boolean
  output: boolean
  help: string
  value: unknown
  choices: unknown[]
  geometry: unknown[]
  /** Names of the parameters it goes by. */
  depends?: string[]
  /** Set by the tool itself: it has no field, but the script counts it. */
  derived?: boolean
}
const isScalar = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v)
const shapes = ['Point', 'Multipoint', 'Polyline', 'Polygon', 'MultiPatch']
/** The fields of a form, and every parameter in the order the script knows them. */
function formOf(definitions: Definition[]): { params: Parameter[]; signature: CodeParam[] } {
  const shown = definitions.filter((d) => !d.derived)
  const params = fields(shown)
  const signature = definitions.map(
    (d): CodeParam => ({
      name: d.name,
      type: d.types.join('|'),
      ...(d.output ? { output: true } : {}),
      ...(d.multiple ? { multiple: true } : {}),
      ...(d.derived ? {} : { field: params[shown.indexOf(d)].id }),
    }),
  )
  return { params, signature }
}
function fields(definitions: Definition[]): Parameter[] {
  const used = new Set<string>()
  const ids = definitions.map((d) => {
    const key = stable(d.name)
    let id = key
    for (let n = 2; used.has(id); n++) id = key + '-' + n
    used.add(id)
    return id
  })
  return definitions.map((d, at) => {
    const id = ids[at]
    // Names go in any case here, as arcpy takes them.
    const by = d.depends?.map((name) => definitions.findIndex((o) => o.name.toLowerCase() === name.toLowerCase())) ?? []
    const depends = by.find((n) => n >= 0 && n !== at)
    const types = [...new Set(d.types.map(typeName))]
    const type = d.multiple ? 'Multiple Value' : types.join(' | ') || 'String'
    const value = Array.isArray(d.value) ? d.value.filter(isScalar).join(';') : d.value
    const choices = type === 'Boolean' ? [] : [...new Set(d.choices.filter(isScalar).map(String))].filter(Boolean)
    const geometry = d.geometry.filter((v): v is string => shapes.includes(v as string))
    return {
      id,
      label: d.label.trim() || d.name,
      type,
      direction: d.output ? 'Output' : 'Input',
      required: d.required,
      help: d.help,
      // A masked field may hold a saved password.
      ...(isScalar(value) && value !== '' && !types.includes('String Hidden') ? { default: value } : {}),
      ...(choices.length ? { choices } : {}),
      ...(geometry.length ? { geometry } : {}),
      ...(depends === undefined ? {} : { depends: ids[depends] }),
    }
  })
}

/** The form and code of a model. Data it reads from its author's computer gets a field of its own. */
function modelOf(
  definitions: Definition[],
  { model, problems, asks }: ReadModel,
): { params: Parameter[]; code: FoundCode } {
  const { params, signature } = formOf([
    ...definitions,
    ...asks.map(
      (ask): Definition => ({
        ...ask,
        types: ask.type.split('|'),
        multiple: false,
        required: true,
        output: false,
        value: ask.value,
        choices: [],
        geometry: [],
      }),
    ),
  ])
  return { params, code: { params: signature, model, ...(problems.length ? { missing: problems } : {}) } }
}

type Json = Record<string, unknown>
const object = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown) => (typeof v === 'string' ? v : '')

function atbxType(value: unknown): { types: string[]; multiple: boolean } {
  const { type, datatype, datatypes } = object(value)
  if (type === 'GPMultiValue') return { types: atbxType(datatype).types, multiple: true }
  if (type === 'GPComposite') {
    const parts = array(datatypes).map(atbxType)
    return { types: parts.flatMap((p) => p.types), multiple: parts.some((p) => p.multiple) }
  }
  return { types: text(type) ? [text(type)] : [], multiple: false }
}
/** Python source: UTF-8 unless it cannot be, as scripts from older versions of Windows were not. */
export function sourceText(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
/** Whether validation code does something. The code every new tool starts with does not. */
const validates = (source: string) =>
  source
    .replace(/^\s*#.*$/gm, '')
    .replace(/"{3}[^]*?"{3}|'{3}[^]*?'{3}/g, '')
    .split('\n')
    .some((line) => line.trim() && !/^\s*(class |def |return\s*$|pass\s*$|import |self\.params = )/.test(line))
/** Whether a tool has code of its own that looks at its form as it is filled in: see `check` of a `Job`. */
export function checksForm(code: ToolCode, sources: Sources) {
  if (code.validation) return true
  if (!code.tool) return false
  // The class may lie in a file that the toolbox imports.
  return Object.values(sources).some((text) => {
    const at = text.search(new RegExp('^class\\s+' + code.tool + '\\b', 'm'))
    if (at < 0) return false
    const body = text.slice(at).split(/\n(?=\S)/)[0]
    return [
      ...body.matchAll(
        /^([ \t]+)def (?:updateParameters|updateMessages)\b[^\n]*\n((?:\1[ \t]+[^\n]*\n?|[ \t]*\r?\n)*)/gm,
      ),
    ].some((m) => validates(m[2]))
  })
}
/** `.atbx`: a ZIP with JSON definitions for the toolbox and each of its tools. */
async function readAtbx(bytes: Uint8Array, path: string): Promise<Toolbox> {
  const zip = await JSZip.loadAsync(bytes).catch(() => {
    throw Error('Could not open ' + path + ' as an ArcGIS Pro toolbox.')
  })
  async function json(name: string): Promise<Json> {
    const entry = zip.file(name)
    if (!entry) return {}
    try {
      return object(JSON.parse((await entry.async('string')).replace(/^\uFEFF/, '')))
    } catch {
      throw Error('Invalid JSON in ' + path + '/' + name)
    }
  }
  // Labels are references into a resource file: "$rc:title".
  async function definition(name: string) {
    const map = object((await json(name + '.rc')).map)
    const label = (v: unknown) => {
      const key = /^\$rc:(.+)$/.exec(text(v))?.[1]
      return key === undefined ? text(v) : text(Object.prototype.hasOwnProperty.call(map, key) ? map[key] : '')
    }
    return { data: await json(name), label }
  }
  const root = await definition('toolbox.content')
  const present = Object.keys(zip.files)
    .map((p) => /^([^/]+)\.tool\/tool\.content$/.exec(p)?.[1])
    .filter((p): p is string => !!p)
  const title = titleOf(root.label(root.data.displayname), path)
  const listed = new Set<string>()
  const layout = Object.entries(object(root.data.toolsets)).map(([name, set]) => ({
    title: name === '<root>' ? title : root.label(name).replace(/\\/g, ' / ') || name,
    names: array(object(set).tools)
      .map(text)
      .filter((n) => present.includes(n) && !listed.has(n) && listed.add(n)),
  }))
  layout.push({ title, names: present.filter((n) => !listed.has(n)) })

  const problems: string[] = []
  /** A tool's script is inside the toolbox or linked from it; a model keeps its steps as JSON. */
  async function code(
    folder: string,
    definitions: Definition[],
    label: (v: unknown) => string,
  ): Promise<{ params: Parameter[]; code: FoundCode }> {
    const { params, signature } = formOf(definitions)
    const checks = await zip.file(folder + 'tool.script.validate.py')?.async('uint8array')
    const validation = checks && { text: sourceText(checks), name: folder + 'tool.script.validate.py' }
    const known = (more: Omit<FoundCode, 'params'>) => ({
      params,
      code: { params: signature, ...more, ...(validation && validates(validation.text) ? { validation } : {}) },
    })
    const inside = (await zip.file(folder + 'tool.script.execute.py')?.async('uint8array')) ?? null
    if (inside) return known({ script: { text: sourceText(inside), name: folder + 'tool.script.execute.py' } })
    const link = await zip.file(folder + 'tool.script.execute.link')?.async('string')
    if (link?.trim()) return known({ script: { link: linkText(link, folder + 'tool.script.execute.link') } })
    if (!zip.file(folder + 'tool.model'))
      return known({ missing: ['the toolbox does not hold its script or its model'] })
    const map = object((await json(folder + 'tool.content.rc')).map)
    const named = (v: unknown) => text(map[/^\$rc:(.+)$/.exec(text(v))?.[1] ?? '']) || label(v)
    return modelOf(definitions, readModel(await json(folder + 'tool.model'), definitions, named))
  }
  async function form(name: string): Promise<ToolForm> {
    const folder = name + '.tool/'
    try {
      const { data, label } = await definition(folder + 'tool.content')
      const help = metadataHelp((await zip.file(folder + 'tool.metadata.xml')?.async('string')) ?? '')
      const definitions = Object.entries(object(data.params))
        .map(([id, raw]) => ({ id, p: object(raw) }))
        .map(({ id, p }): Definition => {
          const domain = object(p.domain)
          return {
            ...atbxType(p.datatype),
            name: id,
            label: label(p.displayname),
            required: p.type !== 'optional',
            output: p.direction === 'out',
            help: plainText(label(p.description)) || help.get(id) || '',
            value: p.value,
            choices: domain.type === 'GPCodedValueDomain' ? array(domain.items).map((item) => object(item).value) : [],
            geometry: array(domain.geometrytype),
            depends: array(p.depends).map(text),
            derived: p.type === 'derived',
          }
        })
      return {
        name,
        title: label(data.displayname) || name,
        tip: plainText(label(data.description)),
        ...(await code(folder, definitions, label)),
      }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : name + ' could not be read')
      return { name, title: name, tip: '' }
    }
  }
  const sections = []
  for (const { title, names } of layout)
    if (names.length) sections.push({ title, tools: await Promise.all(names.map(form)) })
  return { title, sections, problems }
}

/** Parameter help from the metadata ArcGIS Pro keeps beside a tool, by parameter name. */
export function metadataHelp(source: string) {
  const help = new Map<string, string>()
  if (!source.trim()) return help
  const doc = new DOMParser().parseFromString(source.replace(/^\uFEFF/, ''), 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) return help
  for (const param of Array.from(doc.getElementsByTagName('param'))) {
    const words = plainText(param.getElementsByTagName('dialogReference')[0]?.textContent ?? '')
    if (words) help.set(param.getAttribute('name') ?? '', words)
  }
  return help
}

/** `.pyt`: Python source, read without running it. */
async function readPyt(source: string, path: string, files?: ToolFiles): Promise<Toolbox> {
  const { readPythonToolbox } = await import('./python-toolbox.js')
  // Its tools can be classes of other files, which it imports.
  const python = files?.has(path) && /^[ \t]*(from|import)\b/m.test(source) ? sourceCollector(files) : undefined
  await python?.resolve(path, { params: [], script: { link: '' } })
  const box = readPythonToolbox(source, path, python?.sources)
  const title = titleOf(box.label, path)
  const problems: string[] = []
  const sections: Toolbox['sections'] = []
  for (const tool of box.tools) {
    if (tool.missing)
      problems.push(
        tool.missing + (tool.missing === 1 ? ' parameter' : ' parameters') + ' of ' + tool.label + ' could not be read',
      )
    const form =
      tool.params &&
      formOf(
        tool.params.map((p): Definition => {
          const types = (Array.isArray(p.datatype) ? p.datatype : [p.datatype]).filter(
            (v): v is string => typeof v === 'string',
          )
          const names = types.map(typeName)
          // For layers, fields and files the same filter lists shapes, field types and extensions.
          const values = names.every((n) => ['String', 'Long', 'Double', 'Short', 'Float', 'Date'].includes(n))
          if (values && p.openChoices)
            problems.push('some choices for ' + p.displayName + ' in ' + tool.label + ' are set outside this file')
          return {
            name: p.name,
            label: p.displayName,
            types,
            multiple: p.multiValue,
            required: p.parameterType === 'Required',
            output: p.direction === 'Output',
            help: '',
            value: p.value,
            choices: values && !p.range ? p.choices : [],
            geometry: values ? [] : p.choices,
            depends: p.depends,
            derived: p.parameterType === 'Derived',
          }
        }),
      )
    const name = tool.category || title
    let section = sections.find((s) => s.title === name)
    if (!section) sections.push((section = { title: name, tools: [] }))
    section.tools.push({
      name: tool.name,
      title: tool.label,
      tip: plainText(tool.description),
      params: form?.params,
      // With parameters missing, the values would reach the wrong ones.
      ...(form
        ? {
            code: {
              params: form.signature,
              tool: tool.name,
              script: { link: '' },
              ...(tool.missing ? { missing: ['some of its parameters could not be read'] } : {}),
            },
          }
        : {}),
    })
  }
  // Classes that are not in any file here leave nothing to show, and that needs a reason.
  if (box.unread)
    problems.push(
      (box.unread === 1 ? '1 tool is' : box.unread + ' tools are') +
        ' in Python files that did not come with the toolbox. Import the folder or ZIP that holds it and them',
    )
  return { title, sections, problems }
}
/** Names once each, in order: "Buffer, Clip (3 times)". */
function counted(names: string[]) {
  const times = new Map<string, number>()
  for (const name of names) times.set(name, (times.get(name) ?? 0) + 1)
  return [...times].map(([name, n]) => (n > 1 ? name + ' (' + n + ' times)' : name)).join(', ')
}
/** `.tbx`: the binary toolbox of ArcGIS Desktop. */
async function readTbx(bytes: Uint8Array, path: string): Promise<Toolbox> {
  const { readDesktopToolbox } = await import('./tbx.js')
  let box
  try {
    box = readDesktopToolbox(bytes)
  } catch (error) {
    throw Error(
      'Could not read ' + path + ': ' + (error instanceof Error ? error.message : 'the file is damaged') + '.',
    )
  }
  const title = titleOf(box.label, path)
  const problems = box.unread ? [box.unread + (box.unread === 1 ? ' tool' : ' tools') + ' could not be read'] : []
  const sections: Toolbox['sections'] = []
  for (const tool of box.tools) {
    const definitions = tool.params?.map(
      (p): Definition => ({ ...p, help: plainText(p.help), value: undefined, geometry: [] }),
    )
    let form: { params: Parameter[]; code: FoundCode } | undefined
    if (definitions && tool.model) {
      const [{ listed, readDrawing, drawnValue }, { readStored }] = await Promise.all([
        import('./tbx-model.js'),
        import('./tbx-stored.js'),
      ])
      const told = definitions.map((d) => ({ name: d.name, label: d.label, output: d.output, type: d.types.join('|') }))
      const drawn = tool.drawing && readDrawing(tool.drawing, tool.steps, told)
      // The drawing leaves out long lists, some connections and tools it was not told of. What the model runs has them.
      const stored =
        drawn && !drawn.problems.length
          ? null
          : tool.stored && readStored(tool.stored, tool.steps, told, tool.drawing && drawnValue(tool.drawing))
      const read =
        stored && !(drawn && drawn.problems.length <= stored.problems.length)
          ? stored
          : (drawn ??
            listed(
              tool.steps,
              tool.steps.length ? 'its steps, which are kept in a form that is not known' : 'any step to run',
            ))
      // What a model's variable holds is what its form starts with.
      for (const d of definitions) {
        const held = read.model.variables.find((v) => v.param === d.name)?.value
        const constant =
          d.types.includes('GPRasterFormulated') &&
          typeof held === 'string' &&
          !!held.trim() &&
          Number.isFinite(Number(held))
        if (
          !d.output &&
          (constant || !/^(DE|GP)\w*(Layer|Class|Table|View|Folder|Workspace|Dataset|File)$/.test(d.types[0] ?? ''))
        )
          d.value = held
      }
      form = modelOf(definitions, read)
    } else if (definitions) {
      const { params, signature } = formOf(definitions)
      form = {
        params,
        code: {
          params: signature,
          ...(tool.script
            ? { script: { link: tool.script } }
            : { missing: ['the toolbox does not say where its script is'] }),
        },
      }
    }
    const name = tool.toolset.replace(/\\/g, ' / ') || title
    let section = sections.find((s) => s.title === name)
    if (!section) sections.push((section = { title: name, tools: [] }))
    const tip = [
      plainText(tool.description),
      tool.steps.length ? 'Model steps: ' + counted(tool.steps.map((step) => step.label)) + '.' : '',
    ]
    section.tools.push({
      name: tool.name,
      title: tool.label.trim() || tool.name,
      tip: tip.filter(Boolean).join(' '),
      params: form?.params,
      ...(form ? { code: form.code } : {}),
    })
  }
  return { title, sections, problems }
}
function parse(bytes: Uint8Array, path: string, files?: ToolFiles) {
  if (/\.pyt$/i.test(path)) return readPyt(new TextDecoder().decode(bytes), path, files)
  return /\.tbx$/i.test(path) ? readTbx(bytes, path) : readAtbx(bytes, path)
}
/**
 * Reads a toolbox. A model can run tools of its own toolbox, and of others: those are looked for in `files`, all that was
 * imported with it. A Python toolbox can have its tools in files beside it.
 */
export async function readToolbox(bytes: Uint8Array, path: string, files?: ToolFiles): Promise<Toolbox> {
  const { linkedTools } = await import('./own-tools.js')
  return linkedTools(await parse(bytes, path, files), path, files, (bytes, at) => parse(bytes, at, files))
}
