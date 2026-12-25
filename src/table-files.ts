/**
 * Tables in text and Excel files: comma, tab, semicolon or bar separated text, and the worksheets of an .xlsx
 * workbook. The first row names the fields; their types come from every value, as ArcGIS Pro takes them, except
 * that numbers written with leading zeros (postal codes, map sheets) stay text. DOM- and network-free.
 */
import { freeName } from './analysis/fields.js'
import { unzipEntry, zipEntries, type ZipEntry } from './zip-entries.js'

export type TableFieldType = 'Long' | 'Big Integer' | 'Double' | 'Date' | 'Text'
export type TableField = {
  /** Letters, digits and underscores, starting with a letter. */
  name: string
  /** The heading as the file has it, where that is not the name. */
  alias?: string
  type: TableFieldType
  /** The longest text. */
  length?: number
}
export type TableValue = string | number | null
export type TableRead = { fields: TableField[]; rows: Record<string, TableValue>[] }
export type TextTableOptions = {
  /** The separator; found from the text when left out. */
  delimiter?: string
}

const DELIMITERS = [',', '\t', ';', '|']

/** The cells of delimited text (RFC 4180): quoted cells may hold separators, line breaks and doubled quotes. */
export function delimitedRows(text: string, delimiter = ','): string[][] {
  return parse(text, delimiter).map((row) => row.map((cell) => cell.text))
}
type Cell = { text: string; quoted?: boolean }
function parse(text: string, delimiter: string, most = Infinity): Cell[][] {
  const rows: Cell[][] = []
  let row: Cell[] = []
  const end = text.length
  let at = 0
  while (at < end && rows.length < most) {
    const cell: Cell = { text: '' }
    if (text[at] === '"') {
      cell.quoted = true
      at++
      for (;;) {
        const close = text.indexOf('"', at)
        if (close < 0) {
          cell.text += text.slice(at)
          at = end
          break
        }
        cell.text += text.slice(at, close)
        at = close + 1
        if (text[at] !== '"') break
        cell.text += '"'
        at++
      }
    }
    const from = at
    while (at < end && text[at] !== delimiter && text[at] !== '\n' && text[at] !== '\r') at++
    if (at > from) cell.text += text.slice(from, at)
    row.push(cell)
    if (text[at] === delimiter) {
      at++
      // A separator at the very end leaves one more empty cell.
      if (at === end) row.push({ text: '' })
      else continue
    }
    if (text[at] === '\r' && text[at + 1] === '\n') at++
    at++
    // A line with nothing on it is not a row.
    if (row.length > 1 || row[0].text || row[0].quoted) rows.push(row)
    row = []
  }
  return rows
}
/** The separator that splits the first lines into the most cells, the same number in each. */
function separatorOf(text: string): string {
  let best = ','
  let most = 1
  for (const delimiter of DELIMITERS) {
    const [head, ...rows] = parse(text, delimiter, 20)
    if (head && head.length > most && rows.every((row) => row.length === head.length))
      [best, most] = [delimiter, head.length]
  }
  return best
}

/** Text of a file: UTF-8, UTF-16 where it says so, else Windows' Western European. */
export function decodeText(bytes: Uint8Array): string {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null
  if (utf16) return new TextDecoder(utf16).decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
/** 4,835,259: a comma before every three digits. */
const GROUPED = /^[+-]?[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/
const ungrouped = (text: string) => (GROUPED.test(text) ? text.replaceAll(',', '') : text)
const LEADING_ZERO = /^[+-]?0\d/
const DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?Z?)?$/
const SLASHES = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?( ?[AP]M)?)?$/i

const pad = (n: number, width = 2) => String(n).padStart(width, '0')
function moment(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): string | null {
  const at = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`
}
/** Reads every value as a date, or says that they are not all dates. 3/4/2020 alone could be either day, so it stays text. */
function dates(values: readonly string[]): ((text: string) => string | null) | null {
  const iso = (text: string) => {
    const m = DATE.exec(text)
    return m && moment(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))
  }
  if (values.every(iso)) return iso
  const parts = values.map((text) => SLASHES.exec(text))
  if (!parts.every((m) => m !== null)) return null
  const [first, second] = [1, 2].map((part) => parts.reduce((most, m) => Math.max(most, +m[part]), 0))
  if (first > 12 === second > 12) return null
  const slashes = (text: string) => {
    const m = SLASHES.exec(text)
    if (!m) return null
    const [month, day] = second > 12 ? [+m[1], +m[2]] : [+m[2], +m[1]]
    const half = m[7]?.trim().toUpperCase()
    const hour = +(m[4] ?? 0)
    return moment(+m[3], month, day, half ? (hour % 12) + (half === 'PM' ? 12 : 0) : hour, +(m[5] ?? 0), +(m[6] ?? 0))
  }
  return values.every(slashes) ? slashes : null
}

/** Headings as field names: ArcGIS allows letters, digits and underscores, up to 64 of them, none twice. */
export function fieldNamesOf(headings: readonly string[]): { name: string; alias?: string }[] {
  const taken: string[] = []
  return headings.map((heading, i) => {
    const shown = heading.trim()
    let name = shown.normalize('NFC').replace(/[^\p{L}\p{N}_]+/gu, '_').slice(0, 64) // prettier-ignore
    if (shown && !/^\p{L}/u.test(name)) name = ('F' + name).slice(0, 64)
    name = freeName(name || `Field${i + 1}`, taken)
    taken.push(name)
    return { name, ...(shown && shown !== name && { alias: shown }) }
  })
}

type Column = { type: TableFieldType; length?: number; read: (cell: Cell) => TableValue }
function columnOf(cells: Cell[]): Column {
  const filled = cells.filter((cell) => cell.text.trim() !== '')
  const values = filled.map((cell) => cell.text.trim())
  const digits = values.map(ungrouped)
  if (digits.length && digits.every((v) => NUMBER.test(v) && !LEADING_ZERO.test(v))) {
    const numbers = digits.map(Number)
    const read = ({ text }: Cell) => (text.trim() ? Number(ungrouped(text.trim())) : null)
    if (numbers.every((n) => Number.isSafeInteger(n)) && digits.every((v) => /^[+-]?\d+$/.test(v)))
      return { type: numbers.some((n) => Math.abs(n) > 2_147_483_647) ? 'Big Integer' : 'Long', read }
    // More digits than a number holds: an identifier, not a quantity.
    if (!digits.some((v) => /^[+-]?\d{17,}$/.test(v))) return { type: 'Double', read }
  }
  const date = values.length ? dates(values) : null
  if (date) return { type: 'Date', read: ({ text }) => (text.trim() ? date(text.trim()) : null) }
  return {
    type: 'Text',
    length: Math.max(
      1,
      filled.reduce((most, cell) => Math.max(most, cell.text.length), 0),
    ),
    read: ({ text }) => (text === '' ? null : text),
  }
}

/** A table from text whose first line has the headings. */
export function readTextTable(text: string, { delimiter }: TextTableOptions = {}): TableRead {
  const body = text.replace(/^\uFEFF/, '')
  const [head, ...lines] = parse(body, delimiter ?? separatorOf(body))
  if (!head) throw new Error('This file is empty.')
  const width = lines.reduce((most, line) => Math.max(most, line.length), head.length)
  const names = fieldNamesOf(Array.from({ length: width }, (_, i) => head[i]?.text ?? ''))
  const none: Cell = { text: '' }
  const columns = names.map((_, i) => columnOf(lines.map((line) => line[i] ?? none)))
  return {
    fields: names.map((name, i) => ({
      ...name,
      type: columns[i].type,
      ...(columns[i].length && { length: columns[i].length }),
    })),
    rows: lines.map((line) => Object.fromEntries(names.map(({ name }, i) => [name, columns[i].read(line[i] ?? none)]))),
  }
}

// --- Excel

const entities: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const plain = (text: string) =>
  text
    .replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, code, name) =>
      hex || code ? String.fromCodePoint(hex ? parseInt(hex, 16) : Number(code)) : (entities[name] ?? all),
    )
    // How Excel writes characters XML cannot hold.
    .replace(/_x([0-9A-F]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)))
const attribute = (tag: string, name: string) => {
  const found = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)
  return found ? plain(found[1]) : null
}
/** Every element of a name, whatever prefix it has, as its attributes and what is in it. */
function* elements(xml: string, name: string): Generator<{ tag: string; inner: string }> {
  const open = new RegExp(`<((?:\\w+:)?${name})(\\s[^>]*?)?(/?)>`, 'g')
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    if (m[3]) {
      yield { tag: m[2] ?? '', inner: '' }
      continue
    }
    const close = xml.indexOf(`</${m[1]}>`, open.lastIndex)
    if (close < 0) return
    yield { tag: m[2] ?? '', inner: xml.slice(open.lastIndex, close) }
    open.lastIndex = close
  }
}
/** Text runs joined; a phonetic guide over them is not part of the text. */
const runs = (xml: string) => [...elements(xml.replace(/<(\w+:)?rPh[\s>][\s\S]*?<\/(\w+:)?rPh>/g, ''), 't')].map(({ inner }) => plain(inner)).join('') // prettier-ignore

/** Excel's own numbers for date formats, and codes with a day, month, year, hour or second in them. */
const isDateFormat = (id: number, code: string | undefined) =>
  code === undefined ? (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58) : /[dmyhs]/i.test(code.replace(/"[^"]*"|\\.|\[(?!h|m|s)[^\]]*\]|_./gi, '')) // prettier-ignore

export type Workbook = {
  /** The worksheets, in their order; hidden ones too. */
  sheets: string[]
  read(sheet: string): Promise<TableRead>
}

/** Opens an .xlsx or .xlsm workbook. Formulas give the values Excel last saved for them. */
export async function openWorkbook(file: Blob): Promise<Workbook> {
  const start = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  if (start[0] === 0xd0 && start[1] === 0xcf)
    throw new Error('This is an older or password-protected Excel file. Save it as .xlsx without a password first.')
  const entries = new Map(
    (await zipEntries(file)).map((entry): [string, ZipEntry] => [entry.name.toLowerCase(), entry]),
  )
  const text = async (path: string) => {
    const entry = entries.get(path.toLowerCase())
    return entry ? (await unzipEntry(file, entry)).text() : null
  }
  const book = await text('xl/workbook.xml')
  if (!book) throw new Error('This is not an Excel workbook.')
  const targets = new Map(
    [...elements((await text('xl/_rels/workbook.xml.rels')) ?? '', 'Relationship')].map(({ tag }) => {
      const target = attribute(tag, 'Target') ?? ''
      return [attribute(tag, 'Id'), target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '')]
    }),
  )
  const sheets = [...elements(book, 'sheet')].map(({ tag }) => ({
    name: attribute(tag, 'name') ?? '',
    path: targets.get(attribute(tag, '\\w+:id')) ?? '',
  }))
  const since = /<(?:\w+:)?workbookPr[^>]*date1904="(?:1|true)"/.test(book)
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30)

  let shared: Promise<{ strings: string[]; dated: boolean[] }> | null = null
  const common = () =>
    (shared ??= (async () => {
      const styles = (await text('xl/styles.xml')) ?? ''
      const codes = new Map([...elements(styles, 'numFmt')].map(({ tag }) => [Number(attribute(tag, 'numFmtId')), attribute(tag, 'formatCode') ?? ''])) // prettier-ignore
      const cells = [...elements(styles, 'cellXfs')][0]?.inner ?? ''
      return {
        strings: [...elements((await text('xl/sharedStrings.xml')) ?? '', 'si')].map(({ inner }) => runs(inner)),
        dated: [...elements(cells, 'xf')].map(({ tag }) => {
          const id = Number(attribute(tag, 'numFmtId') ?? 0)
          return isDateFormat(id, codes.get(id))
        }),
      }
    })())

  type Known = string | number | boolean | Date | null
  async function read(name: string): Promise<TableRead> {
    const sheet = sheets.find((s) => s.name === name)
    const xml = sheet && (await text(sheet.path))
    if (!xml) throw new Error(`This workbook has no worksheet named ${name}.`)
    const { strings, dated } = await common()
    const rows: Known[][] = []
    for (const { inner } of elements(xml, 'row')) {
      const row: Known[] = []
      let next = 0
      for (const { tag, inner: cell } of elements(inner, 'c')) {
        const at = attribute(tag, 'r')
        if (at) next = [...at.replace(/\d+$/, '')].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1
        const type = attribute(tag, 't') ?? 'n'
        const value = [...elements(cell, 'v')][0]?.inner
        const day = dated[Number(attribute(tag, 's') ?? 0)] ?? false
        row[next++] =
          type === 'inlineStr' ? runs(cell)
          : value === undefined || type === 'e' ? null
          : type === 's' ? (strings[Number(value)] ?? null)
          : type === 'str' ? plain(value)
          : type === 'b' ? value === '1'
          : type === 'd' ? new Date(/Z$/.test(value) ? value : value + (value.includes('T') ? 'Z' : 'T00:00:00Z'))
          : day ? new Date(since + Math.round(Number(value) * 86_400) * 1000)
          : Number(value) // prettier-ignore
      }
      // Rows Excel keeps only for their formatting have nothing in them.
      if (row.some((v) => v !== null && v !== undefined && v !== '')) rows.push(Array.from(row, (v) => v ?? null))
    }
    const [head, ...body] = rows
    if (!head) return { fields: [], rows: [] }
    const width = body.reduce((most, row) => Math.max(most, row.length), head.length)
    const shown = (v: Known): string => (v instanceof Date ? moment(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate(), v.getUTCHours(), v.getUTCMinutes(), v.getUTCSeconds())! : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v === null ? '' : String(v)) // prettier-ignore
    const used = Array.from({ length: width }, (_, i) => i).filter((i) => shown(head[i] ?? null) || body.some((row) => shown(row[i] ?? null))) // prettier-ignore
    const names = fieldNamesOf(used.map((i) => shown(head[i] ?? null)))
    const columns = used.map((i): Column['type'] => {
      const values = body.map((row) => row[i] ?? null).filter((v) => v !== null && v !== '')
      // As ArcGIS takes them: Excel has one kind of number, and a column of mixed kinds is text.
      if (values.length && values.every((v) => typeof v === 'number')) return 'Double'
      if (values.length && values.every((v) => v instanceof Date)) return 'Date'
      return 'Text'
    })
    const cellOf = (v: Known, type: TableFieldType): TableValue => {
      if (v === null || v === '') return null
      return type === 'Double' ? (v as number) : shown(v)
    }
    const out = body.map((row) => Object.fromEntries(names.map(({ name }, n) => [name, cellOf(row[used[n]] ?? null, columns[n])]))) // prettier-ignore
    return {
      fields: names.map((name, n) => ({
        ...name,
        type: columns[n],
        ...(columns[n] === 'Text' && { length: out.reduce((most, row) => Math.max(most, String(row[name.name] ?? '').length), 255) }), // prettier-ignore
      })),
      rows: out,
    }
  }
  return { sheets: sheets.map((s) => s.name), read }
}
/** Suggests which field holds x, which y and which z, by the names people and ArcGIS give them. */
export function coordinateFields(fields: readonly { name: string; numeric: boolean }[]) {
  const numbers = fields.filter((f) => f.numeric).map((f) => f.name)
  const find = (...patterns: RegExp[]) => {
    for (const pattern of patterns) {
      const found = numbers.find((name) => pattern.test(name))
      if (found) return found
    }
  }
  return {
    x: find(/^(x|lon|long|lng|longitude|easting)$/i, /^(point_?x|x_?coord(inate)?s?|coord_?x|dec_?long?|long?_?(dd|dec|deg))$/i, /longitude|easting/i, /(^|_)(lon|long|lng|x)(_|$)/i), // prettier-ignore
    y: find(/^(y|lat|latitude|northing)$/i, /^(point_?y|y_?coord(inate)?s?|coord_?y|dec_?lat|lat_?(dd|dec|deg))$/i, /latitude|northing/i, /(^|_)(lat|y)(_|$)/i), // prettier-ignore
    z: find(/^(z|elev|elevation|altitude|height)$/i, /^(point_?z|z_?coord(inate)?s?)$/i),
  }
}
