/**
 * Reads the tools in an ArcGIS Desktop toolbox (.tbx). The format is not published. It is an OLE
 * compound file with one stream per tool, in which each object starts with its class ID, so the
 * parts a form needs can be found without knowing the rest.
 */
import type { Drawing } from './tbx-model.js'
import type { Stored } from './tbx-stored.js'

export type TbxParameter = {
  name: string
  label: string
  types: string[]
  multiple: boolean
  required: boolean
  output: boolean
  help: string
  choices: string[]
}
export type TbxTool = {
  name: string
  label: string
  description: string
  toolset: string
  /** Absent for a shortcut to a tool that lives in another toolbox. */
  params?: TbxParameter[]
  model: boolean
  /** The tools a model runs, in the order they were saved. */
  steps: { name: string; label: string }[]
  /** The picture ModelBuilder saved with a model. */
  drawing?: Drawing
  /** The stream of a model, which also has the steps as ArcGIS runs them. */
  stored?: Stored
  /** The path of the Python file a script tool runs, as its author's computer had it. */
  script?: string
}
/** `unread` counts tools whose streams could not be followed. */
export type Tbx = { label: string; tools: TbxTool[]; unread: number }

const id = (hex: string) => Uint8Array.from(hex.match(/../g)!, (v) => parseInt(v, 16))
const PARAMETER = id('126fd031003ff847a6573a2e4ea85fe2')
const DATA_TYPE = id('2ab00c96af8c2b44acf76b6256fc19f9')
const PARAMETER_TYPE = id('a17fff782ffbd11194a2080009eebecb')
const MULTIPLE = id('7033de358e67fb409b7effaf08224b99')
const VALUE_LIST = id('71081ea10766d44b87d035e0189aee59')
const FUNCTION = id('8223e317638d3844bbafd3c3a66918b0')
const SETTING = id('8b7622a46199c547b42bd6cc69a805c9')
const CLASS_ID = 16
/** Settings of a model that change what its steps make. The rest are for rasters, coverages and storage, or say where data goes. */
const matters = new Set(
  'extent outputcoordinatesystem geographictransformations xytolerance xyresolution qualifiedfieldnames'.split(' '),
)

/** The streams at the top level of an OLE compound file, by name. */
function streams(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = (at: number) => view.getUint32(at, true)
  if (bytes.length < 512 || u32(0) !== 0xe011cfd0 || u32(4) !== 0xe11ab1a1) throw Error('not an ArcGIS Desktop toolbox')
  const size = 1 << view.getUint16(30, true)
  const small = 1 << view.getUint16(32, true)
  const limit = bytes.length / size
  const at = (sector: number) => (sector + 1) * size
  const listed = (sector: number, count: number) => Array.from({ length: count }, (_, i) => u32(at(sector) + i * 4))

  const tables = Array.from({ length: 109 }, (_, i) => u32(76 + i * 4))
  for (let next = u32(68), n = u32(72); n > 0 && next < limit; n--) {
    const entries = listed(next, size / 4)
    next = entries.pop()!
    tables.push(...entries)
  }
  const fat = tables.filter((s) => s < limit).flatMap((s) => listed(s, size / 4))
  function chain(first: number, table: number[]) {
    const found: number[] = []
    for (let s = first; s < table.length && found.length <= table.length; s = table[s]) found.push(s)
    return found
  }
  function join(sectors: number[], from: Uint8Array, length: number, start: (s: number) => number) {
    const out = new Uint8Array(sectors.length * length)
    sectors.forEach((s, i) => out.set(from.subarray(start(s), start(s) + length), i * length))
    return out
  }
  const big = (first: number) => join(chain(first, fat), bytes, size, at)
  const directory = big(u32(48))
  const entries = new DataView(directory.buffer)
  const miniFat = chain(u32(60), fat).flatMap((s) => listed(s, size / 4))
  const mini = big(entries.getUint32(116, true))
  const found = new Map<string, Uint8Array>()
  for (let e = 0; e < directory.length; e += 128) {
    if (directory[e + 66] !== 2) continue
    const name = new TextDecoder('utf-16le').decode(
      directory.subarray(e, e + Math.max(0, entries.getUint16(e + 64, true) - 2)),
    )
    const first = entries.getUint32(e + 116, true)
    const length = entries.getUint32(e + 120, true)
    const data = length < u32(56) ? join(chain(first, miniFat), mini, small, (s) => s * small) : big(first)
    found.set(name, data.subarray(0, length))
  }
  return found
}

function find(data: Uint8Array, mark: Uint8Array, from = 0, to = data.length) {
  for (let i = data.indexOf(mark[0], from); i >= 0 && i + mark.length <= to; i = data.indexOf(mark[0], i + 1))
    if (mark.every((v, n) => data[i + n] === v)) return i
  return -1
}
function findAll(data: Uint8Array, mark: Uint8Array) {
  const found: number[] = []
  for (let i = find(data, mark); i >= 0; i = find(data, mark, i + CLASS_ID)) found.push(i)
  return found
}
/** Text is stored as a character count, UTF-16, and a closing zero that is not counted. Empty text is only its count. */
class Reader {
  private readonly view: DataView
  constructor(
    private readonly data: Uint8Array,
    public at: number,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }
  number() {
    if (this.at + 4 > this.data.length) throw Error('the file ends too soon')
    this.at += 4
    return this.view.getUint32(this.at - 4, true)
  }
  text() {
    const start = this.at + 4
    const count = this.number()
    if (!count || count === 0xffffffff) return ''
    const end = start + count * 2
    if (end + 2 > this.data.length) throw Error('the file ends too soon')
    this.at = end + 2
    return new TextDecoder('utf-16le').decode(this.data.subarray(start, end))
  }
  /** The same, but counted in bytes with the closing zero included. */
  value() {
    const length = this.number()
    const start = this.at
    if (start + length > this.data.length) throw Error('the file ends too soon')
    this.at += length
    return new TextDecoder('utf-16le').decode(this.data.subarray(start, this.at)).replace(/\0$/, '')
  }
}

/** ArcGIS also keeps each tool's description as XML. It is the only place with help, and is often absent. */
function metadata(data: Uint8Array, name: string, tag: 'tool' | 'toolbox') {
  const start = find(data, new TextEncoder().encode('<metadata'))
  const close = new TextEncoder().encode('</metadata>')
  const end = start < 0 ? -1 : find(data, close, start)
  if (end < 0) return
  const source = new TextDecoder().decode(data.subarray(start, end + close.length))
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  return Array.from(doc.getElementsByTagName(tag)).find((e) => tag === 'toolbox' || e.getAttribute('name') === name)
}

function readParameter(data: Uint8Array, start: number, end: number, described?: Element): TbxParameter {
  const reader = new Reader(data, start + CLASS_ID + 2)
  const name = reader.text()
  const label = reader.text()
  const output = data[reader.at] === 1
  const multiple = find(data, MULTIPLE, reader.at, reader.at + 4 + CLASS_ID) >= 0
  // A field that takes several types lists them one after another. What follows the last says if it is optional.
  const types: string[] = []
  let stop = find(data, DATA_TYPE, start, end)
  while (stop >= 0 && find(data, DATA_TYPE, stop, stop + CLASS_ID) === stop) {
    types.push(new Reader(data, stop + CLASS_ID + 4).text())
    const type = find(data, PARAMETER_TYPE, stop, end)
    if (type < 0) break
    stop = type + CLASS_ID + 23
  }
  let choices: string[] = []
  const list = stop < 0 ? -1 : find(data, VALUE_LIST, stop, end)
  if (list >= 0) {
    const items = new Reader(data, list + CLASS_ID + 2)
    choices = Array.from({ length: Math.min(items.number(), 5000) }, () => items.value())
  }
  const words = described?.getElementsByTagName('dialogReference')[0]?.textContent ?? ''
  return {
    name,
    label,
    types,
    multiple,
    required: stop < 0 || data[stop] === 0,
    output,
    help: words,
    choices,
  }
}
/** Settings are kept by name, the name on their form and an object with the value: 0xffff there means it was left empty. */
function settingsOf(data: Uint8Array) {
  const settings = findAll(data, SETTING).flatMap((at) => {
    const reader = new Reader(data, at + CLASS_ID + 6)
    const name = reader.text()
    reader.text()
    const value = reader.at + CLASS_ID + 8
    const empty =
      (data[value] === 255 && data[value + 1] === 255) ||
      (name === 'qualifiedFieldNames' && data[value + 2] === 255 && data[value + 3] === 255)
    return matters.has(name.toLowerCase()) && !empty ? [{ name, at: value - CLASS_ID - 8 }] : []
  })
  return settings
}
/** The parts of a model that its steps can be read from. */
function readDrawing(data: Uint8Array): Drawing | undefined {
  const utf16 = (v: string) => Uint8Array.from([...v].flatMap((c) => [c.charCodeAt(0), 0]))
  const [open, close] = [utf16('<?xml'), utf16('</TSX>')]
  for (const start of findAll(data, open)) {
    const words = new TextDecoder('utf-16le')
    if (!words.decode(data.subarray(start, start + 800)).includes('<TSX')) continue
    const end = find(data, close, start)
    if (end < 0) return
    return {
      graph: new TextDecoder('utf-16le').decode(data.subarray(start, end + close.length)),
      settings: [...new Set(settingsOf(data).map((s) => s.name))],
    }
  }
}
/** The tools of a model. One that it has twice is written out the first time, and only named by its number after that. */
function stepsOf(data: Uint8Array) {
  const known = new Map<number, { name: string; label: string }>()
  return findAll(data, FUNCTION).flatMap((s) => {
    const step = new Reader(data, s + CLASS_ID)
    const number = step.number()
    const again = known.get(number)
    if (again) return { ...again }
    step.at += 2
    const found = { name: step.text(), label: step.text() }
    known.set(number, found)
    return found
  })
}
function readTool(data: Uint8Array): TbxTool {
  const reader = new Reader(data, 8)
  const [name, label, description, toolset] = [reader.text(), reader.text(), reader.text(), reader.text()]
  const described = metadata(data, name, 'tool')
  const help = new Map(Array.from(described?.getElementsByTagName('param') ?? [], (p) => [p.getAttribute('name'), p]))
  const starts = findAll(data, PARAMETER)
  // 1 is a shortcut, 2 a model and 3 a script.
  const shortcut = data[0] === 1
  // A script tool's file: a number, the style sheet of its form (mostly empty) and ten bytes on from the toolset.
  let script = ''
  if (data[0] === 3)
    try {
      reader.at += 4
      reader.text()
      reader.at += 10
      script = reader.text()
    } catch {
      /* No script outside the toolbox. */
    }
  let drawing: Drawing | undefined
  let stored: Stored | undefined
  if (data[0] === 2)
    try {
      stored = { data, settings: settingsOf(data) }
      drawing = readDrawing(data)
    } catch {
      /* The model is shown without its steps. */
    }
  return {
    name,
    label,
    description,
    toolset,
    ...(/\.pyw?$/i.test(script) ? { script } : {}),
    model: data[0] === 2,
    ...(drawing ? { drawing } : {}),
    ...(stored ? { stored } : {}),
    ...(shortcut
      ? {}
      : {
          params: starts.map((s, i) =>
            readParameter(data, s, starts[i + 1] ?? data.length, help.get(new Reader(data, s + CLASS_ID + 2).text())),
          ),
        }),
    steps: stepsOf(data),
  }
}

export function readDesktopToolbox(bytes: Uint8Array): Tbx {
  const found = streams(bytes)
  const contents = found.get('Contents')
  const tools: TbxTool[] = []
  let unread = 0
  const numbered = [...found]
    .filter(([name]) => /^Tool\d+$/.test(name))
    .sort(([a], [b]) => Number(a.slice(4)) - Number(b.slice(4)))
  for (const [, data] of numbered)
    try {
      tools.push(readTool(data))
    } catch {
      unread++
    }
  return { label: (contents && metadata(contents, '', 'toolbox')?.getAttribute('name')) || '', tools, unread }
}
