/**
 * Reads the steps of a model in an ArcGIS Desktop toolbox (.tbx) from what ModelBuilder runs, where its drawing is not
 * there or leaves something out. The form is not published. It is a chain of objects: a class ID, a number, and at the
 * first mention of that number the content. A variable is an object with a label and a value, and a step's parameters
 * name the variables they are joined to by those numbers, so nothing has to be told from the words on screen. Whatever
 * does not have the expected form ends the reading: the model is then shown, not run.
 */
import { arrange, type Kept, type Process, type ReadModel } from './tool-model.js'

const id = (hex: string) => Uint8Array.from(hex.match(/../g)!, (v) => parseInt(v, 16))
const VARIABLE = id('87f3653a321e2e459201a3d104868d06')
const PARAMETER = id('4974bf9aef72124fa5475eda6161b52d')
const STEP = id('8c67da3a4d037c49b8937ed9e40ca9d0')
const TOOL = id('8223e317638d3844bbafd3c3a66918b0')
const END = id('972baf2a81839b46a2a7fbd19ae43688')
const TYPE = id('2ab00c96af8c2b44acf76b6256fc19f9')
const CONTROL = id('a17fff782ffbd11194a2080009eebecb')
const MESSAGES = id('7c95596dd2ea1b49963c2c41feb79c2f')
const TOOLBOX = id('b2def8fd91eb9d47a410854ba8ef6349')
const MODEL_ONLY = id('e36f1edafa786049a8f4e3120dff9dfb')
const SCHEMA = id('5f1a5265a67d9348ae58f70fd3cd1dee')
const MESSAGE = id('d3b20bfd4e6caf43b084a806a6c8e66e')
const MAP = id('a743cfde8a57ca48bca24b11148e2009')
const PROJECTED = id('0067622ad21db211bf5108002022f573')
const GEOGRAPHIC = id('12727030d552d011a8f200608c85ede5')
/** A list whose rows can be of several types, and the types they can be of. */
const MIXED = id('e674af49056a7449bc0bd44fe8c35fdf')
const CHOICE = id('5f906f616d75c146a5e9a77076c8c740')
/** A value that can be of any type. */
const EITHER = id('5eff825b1531e440bac8e62105ca2811')
/** The binary kind of a vertical and of a horizontal factor. */
const VERTICAL = id('ccfe4e1d5cb8b94eb09bcef8c225b5a3')
const HORIZONTAL = id('bcfbda9f91a4d7439d41d288bba568e1')
/** What stands before the number of a raster box that holds one: a surface of one value. Any other surface differs here. */
const CONSTANT = [0x10002, 1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]
/** What a value is, by its class. A `place` is a layer, a dataset, a folder or a file, kept with its path. */
type Kind =
  | 'text'
  | 'truth'
  | 'whole'
  | 'number'
  | 'distance'
  | 'field'
  | 'list'
  | 'table'
  | 'system'
  | 'place'
  | 'maps'
  | 'info'
  | 'cells'
  | 'around'
  | 'algebra'
  | 'remap'
  | 'curve'
  | 'weights'
  | 'vertical'
  | 'horizontal'
const kinds: [Kind, Uint8Array][] = (
  [
    ['text', '3385346a67b6054aabb00024110d17f0 74fb66f971eac741a8488d26a71db91a'],
    ['truth', '59d5e9660e5eb445ada8d7c207ba6b49'],
    ['whole', '477fed30d9129b4cbe8b7a0ae386e574'],
    ['number', '74454c376e5d774d9a675489c6bbe932'],
    ['distance', 'c7e52d84fb80414c862169dead3cc024'],
    ['field', '34754ff9df9fd011bec700805f7c4268'],
    ['list', '94bc346ab2061b48b1046663c4a344ef'],
    ['table', 'cda0a7988232cd4490b74f39cdb85b84'],
    ['maps', 'b92d27d93cf084448fd28a5047b2cbb6'],
    ['info', 'd75cce2e6785c744a6a3c86faf2b5550'],
    ['cells', '938ea5ff9a055f43af2b5a348a882c29'],
    ['around', 'f735a46f46902b4886cc089e1682ea3f'],
    ['algebra', '44beeaac4c325b45b635c8764fdb0029'],
    ['remap', 'a9d002f432f06a47bcbbd48cf041c24e'],
    ['curve', '3fb22fd50fc4334e8bd70784221df5ee'],
    ['weights', '99b61d1f5cd0504cb951b7969e0397e3'],
    ['vertical', '107d12a28d810b44bd0efa76cf75c35b'],
    ['horizontal', '2370d274e749ee4cb769074615e809bd'],
    ['system', 'edd7e1b3d6a8a744a911817c361b574c ea07335031416b459b9a15989534be4d'],
    [
      'place',
      'f36d3d0e438d0e4a82908ab86297ab17 407fbb00513e6448a66c7f0c8ee9a842 47fbe60338aa6c47934b1df5765c76eb 36af2721e1ca7e42b1a8bf0f1ad19f6e db05849c87bbd64b932d7ffb35b04ba0 ' +
        'bcce3c27a21a2944bbd54cb7c6e20465 ed1608cfa0a6c14ab8f1192b3291a853 c5f25c17bf123a418fdf3da30cc09bee ec86c71cfe5e3c498a25b546844665d7 79223189e6b78747be939b25cd94d768 68bb958200f2a64c803f979952d732bd',
    ],
  ] as [Kind, string][]
).flatMap(([kind, ids]) => ids.split(' ').map((hex): [Kind, Uint8Array] => [kind, id(hex)]))
/** The system toolboxes by the name a step keeps, with the word a script calls each by. */
const boxes: Record<string, string> = {
  'Analysis Tools': 'analysis',
  'Cartography Tools': 'cartography',
  'Conversion Tools': 'conversion',
  'Data Management Tools': 'management',
  'Editing Tools': 'edit',
  'Linear Referencing Tools': 'lr',
  'Spatial Analyst Tools': 'sa',
  '3D Analyst Tools': 'ddd',
  'Spatial Statistics Tools': 'stats',
  'Geostatistical Analyst Tools': 'ga',
  'Network Analyst Tools': 'na',
  'Multidimension Tools': 'md',
  'Geocoding Tools': 'geocoding',
}
/** Units of length by the number ArcGIS has for them. */
const units = [
  'Unknown',
  'Inches',
  'Points',
  'Feet',
  'Yards',
  'Miles',
  'NauticalMiles',
  'Millimeters',
  'Centimeters',
  'Meters',
  'Kilometers',
  'DecimalDegrees',
  'Decimeters',
]
/** The kinds of field and the merge rules by number, as far as models that also show them have proved them. */
const fieldTypes = ['Short', 'Long', 'Float', 'Double', 'Text', 'Date']
const mergeRules: Record<number, string> = { 7: 'Join', 8: 'First' }
/** A type with a workspace among its choices is a place to write to. */
const isData = (type: string) =>
  /^(DE(FeatureClass|FeatureDataset|ShapeFile|Table|DbaseTable|Dataset\w*|Raster\w*)|GP\w*(Layer|TableView|RecordSet))$/.test(
    type,
  )

/** Something is not where the form has it. */
class Unread extends Error {}
class Bytes {
  private readonly view: DataView
  constructor(readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  }
  private in(at: number, size: number) {
    if (at < 0 || at + size > this.data.length) throw new Unread()
  }
  short(at: number) {
    this.in(at, 2)
    return this.view.getUint16(at, true)
  }
  number(at: number) {
    this.in(at, 4)
    return this.view.getUint32(at, true)
  }
  whole(at: number) {
    this.in(at, 4)
    return this.view.getInt32(at, true)
  }
  double(at: number) {
    this.in(at, 8)
    return this.view.getFloat64(at, true)
  }
  is(at: number, mark: Uint8Array) {
    return mark.every((v, i) => this.data[at + i] === v)
  }
  find(mark: Uint8Array, from: number, to: number) {
    for (
      let i = this.data.indexOf(mark[0], from);
      i >= 0 && i + mark.length <= to;
      i = this.data.indexOf(mark[0], i + 1)
    )
      if (this.is(i, mark)) return i
    return -1
  }
  all(mark: Uint8Array, from: number, to: number) {
    const found: number[] = []
    for (let i = this.find(mark, from, to); i >= 0; i = this.find(mark, i + 1, to)) found.push(i)
    return found
  }
  private words(at: number, size: number) {
    this.in(at, size)
    return new TextDecoder('utf-16le').decode(this.data.subarray(at, at + size))
  }
  /** Text counted in characters, without its closing zero; empty text is only its count. */
  text(at: number): [string, end: number] {
    const count = this.number(at)
    if (!count) return ['', at + 4]
    if (count > 65535 || this.short(at + 4 + count * 2)) throw new Unread()
    return [this.words(at + 4, count * 2), at + 6 + count * 2]
  }
  /** Text counted in bytes, with its closing zero. */
  value(at: number): [string, end: number] {
    const size = this.number(at)
    if (size < 2 || size % 2 || size > 1 << 20 || this.short(at + 2 + size)) throw new Unread()
    return [this.words(at + 4, size - 2), at + 4 + size]
  }
}

type Value = {
  value?: string
  /** The variables a list is joined to, by their numbers. */ joined?: number[]
  /** Behind each of those, the rest of its row in a table. */ beside?: string[]
  /** It has a value of a kind that is not read. */ unread?: boolean
  place?: boolean
  /** One number for every cell of a raster. */ constant?: boolean
  /** Map algebra: it names variables in brackets. */ algebra?: boolean
}
/** Where the content of the object at `at` is: at the first mention of its number. */
const first = (b: Bytes, at: number) => {
  const found = b.find(b.data.subarray(at, at + 20), 0, at + 20)
  if (found < 0) throw new Unread()
  return found
}
const kindAt = (b: Bytes, at: number) => kinds.find(([, mark]) => b.is(at, mark))?.[0]
/** The value whose class ID is at `at`: 20 bytes on, its version and a flag, and then what it holds. */
function valueAt(b: Bytes, at: number): Value {
  if (b.data.subarray(at, at + 16).every((v) => !v)) return {}
  const kind = kindAt(b, at)
  if (!kind) return { unread: true }
  at = first(b, at)
  const from = at + 26
  /** Marked as empty. Text can have the mark and still hold something. */
  const empty = b.short(at + 24) === 0xffff
  const text = (value: string) => (value ? { value } : {})
  const count = (n: number) => (empty && !n ? {} : { value: String(n) })
  switch (kind) {
    case 'text':
      return text(b.value(from)[0])
    case 'field':
      return text(b.value(from)[0])
    case 'truth':
      return { value: b.short(from) ? 'true' : 'false' }
    case 'whole':
      return count(b.whole(from))
    case 'number':
      return count(b.double(from))
    case 'distance': {
      if (empty && !b.double(from)) return {}
      const unit = units[b.number(from + 8)]
      if (!unit) return { unread: true }
      return { value: b.double(from) + ' ' + unit }
    }
    case 'system': {
      const known = [PROJECTED, GEOGRAPHIC].some((mark) => b.is(from, mark))
      if (!known) return b.data.subarray(from, from + 16).some((v) => v) ? { unread: true } : {}
      // One that stood elsewhere before is only its number here. Its text is at the first of them.
      const system = first(b, from)
      const words = new TextDecoder('latin1')
        .decode(b.data.subarray(system + 26, system + 26 + b.number(system + 22)))
        .replace(/\0.*$/s, '')
      return /^(PROJCS|GEOGCS)\[".*\]$/s.test(words) ? { value: words } : { unread: true }
    }
    case 'place': {
      let place = at + 20
      while (b.short(place) > 0 && b.short(place) < 16) place += 2
      return { ...text(b.value(place + 2)[0]), place: true }
    }
    case 'maps':
      try {
        return fieldMaps(b, from)
      } catch (error) {
        // A field with more to it than the usual ones: the rest of the model can still be read.
        if (error instanceof Unread) return { unread: true }
        throw error
      }
    case 'info':
      return fieldInfo(b, from)
    case 'cells': {
      const plain =
        CONSTANT.every((v, i) => b.number(at + 20 + i * 4) === v) &&
        b.number(at + 68) === 0x10000 &&
        b.number(at + 72) === 0x50000
      return plain && Number.isFinite(b.double(at + 76))
        ? { value: String(b.double(at + 76)), constant: true }
        : { unread: true }
    }
    case 'around': {
      // Its shape, and what its sides are measured in: only rectangles counted in cells have been seen.
      const [wide, high] = [b.double(from + 12), b.double(from + 20)]
      const known = b.number(from) === 1 && b.number(from + 4) === 1 && b.number(from + 8) === 2
      return known && [wide, high].every((n) => Number.isInteger(n) && n > 0 && n < 10000)
        ? { value: `Rectangle ${wide} ${high} CELL` }
        : { unread: true }
    }
    case 'remap':
      return remapped(b, from)
    case 'curve':
      return curve(b, from)
    case 'weights':
      return weights(b, from)
    case 'vertical':
    case 'horizontal':
      return factor(b, from, kind === 'vertical' ? VERTICAL : HORIZONTAL, kind === 'vertical' ? 3 : 2)
    case 'algebra':
      return { ...text(b.text(from)[0]), algebra: true }
    case 'list': {
      const end = typeEnd(b, from)
      return end ? rows(b, end, 1) : { unread: true }
    }
    case 'table': {
      const columns = b.number(from)
      let end: number | undefined = from + 4
      for (let i = 0; i < columns && end; i++) end = typeEnd(b, end)
      return end && columns && columns < 9 ? rows(b, end, columns) : { unread: true }
    }
  }
}
const quoted = (text: string) => (/[\s;]/.test(text) ? `'${text}'` : text)
/** The new values of Reclassify, "'Open Water' 10;NODATA 9". Only texts that each get a number have been seen. */
function remapped(b: Bytes, at: number): Value {
  const count = b.number(at + 4)
  const empty = b.short(at + 8)
  if (b.number(at) !== 2 || !count || count > 5000 || (empty && empty !== 0xffff)) return { unread: true }
  const rows: string[] = []
  const missing = b.whole(at + 10)
  const text = () => {
    const from = at + 4
    at = from + b.number(at)
    if (at > b.data.length) throw new Unread()
    return new TextDecoder('windows-1252').decode(b.data.subarray(from, at))
  }
  at += 14
  for (let i = 0; i < count; i++) {
    const old = text()
    const now = b.whole(at)
    at += 4
    if (!old || /['"]/.test(old) || text() !== 'ValueToValue') return { unread: true }
    rows.push(`${quoted(old)} ${now}`)
  }
  return { value: [...rows, ...(empty ? ['NODATA ' + missing] : [])].join(';') }
}
/** Each number, or text, of a value that has several, with the place behind it. */
function part(b: Bytes, at: number, kind: Kind): [Value, end: number] {
  if (kindAt(b, at) !== kind || first(b, at) !== at) throw new Unread()
  return [valueAt(b, at), kind === 'text' ? b.value(at + 26)[1] : at + 34]
}
/** The function of Rescale by Function, "MSLARGE 1 1 0 # 223.4 #". Only this one has been seen. */
function curve(b: Bytes, at: number): Value {
  const [name, end] = part(b, at, 'text')
  if (name.value !== 'MSLARGE') return { unread: true }
  at = end
  const ends: string[] = []
  for (let i = 0; i < 2; i++) {
    const [threshold, next] = part(b, at, 'number')
    // What comes beyond it has only been seen left empty.
    const beyond = b.data.subarray(next + 27, next + 43)
    if (b.data[next] !== 1 || !b.is(next + 1, EITHER) || beyond.some((v) => v) || b.data[next + 43] !== 1)
      return { unread: true }
    ends.push(threshold.value ?? '#', '#')
    at = next + 44
  }
  const [mean, next] = part(b, at, 'number')
  const [spread] = part(b, next, 'number')
  return { value: ['MSLARGE', mean.value ?? '#', spread.value ?? '#', ...ends].join(' ') }
}
/** The rasters of Weighted Sum, each a variable with its field and its weight behind it. */
function weights(b: Bytes, at: number): Value {
  const NUMBER = kinds.find(([kind]) => kind === 'number')![1]
  const count = b.number(at)
  if (!count) return {}
  const joined: number[] = []
  const beside: string[] = []
  at += 4
  for (let i = 0; i < count; i++) {
    if (count > 1000 || !b.is(at, VARIABLE) || kindAt(b, at + 20) !== 'field') return { unread: true }
    const field = valueAt(b, at + 20).value
    const weight = b.find(NUMBER, at + 40, Math.min(at + 4000, b.data.length))
    if (!field || !bare([field]) || weight < 0) return { unread: true }
    joined.push(b.number(at + 16))
    const [times, end] = part(b, weight, 'number')
    beside.push(field + ' ' + (times.value ?? '1'))
    at = end
  }
  return { joined, beside }
}
/** How much going up or sideways costs, "BINARY 1 -30 30". Only this one has been seen. */
function factor(b: Bytes, at: number, mark: Uint8Array, count: number): Value {
  if (!b.is(at, mark)) return { unread: true }
  return { value: ['BINARY', ...Array.from({ length: count }, (_, i) => b.double(at + 26 + i * 8))].join(' ') }
}
const bare = (words: string[]) => words.every((w) => w && !/[\s,;"']/.test(w))
/** Field maps, written the way ModelBuilder shows them: name "alias" flags length type scale precision ,rule,#,table,field,from,to. */
function fieldMaps(b: Bytes, at: number): Value {
  const FIELD = kinds.find(([kind]) => kind === 'field')![1]
  const count = b.number(at)
  if (count > 5000) return { unread: true }
  at += 4
  const field = () => {
    if (!b.is(at, FIELD)) throw new Unread()
    let alias: string, name: string
    at = b.value(at + 26)[1]
    ;[alias, at] = b.value(at + 1)
    at = b.value(at + 1)[1]
    ;[name, at] = b.value(at)
    const [type, length, precision, scale] = [3, 7, 11, 15].map((n) => b.number(at + n))
    const [empty, edited, needed] = [20, 21, 22].map((n) => (b.data[at + n] ? 'true' : 'false'))
    at += 56
    return {
      flags: [edited, empty, needed].join(' '),
      name,
      alias: alias || name,
      type: fieldTypes[type],
      length,
      precision,
      scale,
    }
  }
  const maps: string[] = []
  for (let i = 0; i < count; i++) {
    const rule = b.is(at, MAP) ? mergeRules[b.number(at + 22)] : undefined
    // What joined texts are told apart by has only been seen empty.
    if (!rule || b.number(at + 26) !== 2) return { unread: true }
    at += 32
    const made = field()
    const inputs = b.number(at)
    at += 4
    if (!bare([made.name]) || /["]/.test(made.alias) || !made.type || inputs > 200) return { unread: true }
    let text = `${made.name} "${made.alias}" ${made.flags} ${made.length} ${made.type} ${made.scale} ${made.precision} ,${rule},#`
    for (let n = 0; n < inputs; n++) {
      const { name } = field()
      const table = valueAt(b, at)
      if (!table.place || !table.value || /[,;"]/.test(table.value) || !bare([name])) return { unread: true }
      // A table met before is only its number. The length of a new one is not known, but what comes next is.
      if (first(b, at) !== at) at += 28
      else {
        const next = b.find(n < inputs - 1 ? FIELD : MAP, at, Math.min(at + 20000, b.data.length))
        if (next < 0) return { unread: true }
        at = next
      }
      text += `,${table.value},${name},${b.whole(at - 8)},${b.whole(at - 4)}`
    }
    maps.push(text)
  }
  return maps.length ? { value: maps.join(';') } : {}
}
/** What a layer shows of its fields: name, name in the layer, seen or not, and how a value is split. */
function fieldInfo(b: Bytes, at: number): Value {
  const count = b.number(at)
  if (count > 5000) return { unread: true }
  at += 4
  const fields: string[] = []
  for (let i = 0; i < count; i++) {
    if (b.number(at) !== i) return { unread: true }
    const [name, second] = b.text(at + 4)
    const [now, third] = b.text(second)
    const seen = b.short(third + 4)
    const rest = b.text(third + 6)[1]
    // Only fields that are not split have been seen, so anything else here is not known.
    if (b.number(third) || (seen && seen !== 0xffff) || b.number(rest) || b.number(rest + 4) || !bare([name, now]))
      return { unread: true }
    fields.push(`${name} ${now} ${seen ? 'VISIBLE' : 'HIDDEN'} NONE`)
    at = rest + 16
  }
  return fields.length ? { value: fields.join(';') } : {}
}
/** Where a data type ends, when it is a plain one. */
function typeEnd(b: Bytes, at: number): number | undefined {
  // The types a mixed list takes have stood in the description of its parameter, and are only their number here.
  if (b.is(at, MIXED))
    return first(b, at) === at && b.is(at + 22, CHOICE) && first(b, at + 22) !== at + 22 ? at + 42 : undefined
  if (!b.is(at, TYPE)) return
  at += 22
  if (b.short(at) > 8) return
  at += 2
  for (let i = 0; i < 4; i++) at = b.text(at)[1]
  return b.is(at, CONTROL) ? at + 43 : undefined
}
/** The rows of a list or a table: the variables it is joined to, or texts and fields the way scripts write them, "A;B" or "A SUM;B MEAN". */
function rows(b: Bytes, at: number, columns: number): Value {
  const count = b.number(at) * columns
  if (!count) return {}
  if (count > 5000) return { unread: true }
  const found: string[] = []
  const joined: number[] = []
  at += 4
  for (let i = 0; i < count; i++) {
    if (b.is(at, VARIABLE)) {
      if (i % columns) return { unread: true }
      joined.push(b.number(at + 16))
      at += 20
      continue
    }
    const kind = kindAt(b, at)
    // Next to a layer stands its rank, a whole number, which is left empty as a rule.
    if (kind === 'whole' && joined.length) {
      const rank = valueAt(b, at)
      if (rank.value !== undefined) return { unread: true }
      at += first(b, at) === at ? 30 : 20
      continue
    }
    if (kind !== 'text' && kind !== 'field') return { unread: true }
    const again = first(b, at) !== at
    const [text, end] = b.value(first(b, at) + 26)
    if (/[;'"]/.test(text)) return { unread: true }
    found.push(/\s/.test(text) || (!text && columns > 1) ? "'" + text + "'" : text)
    at = again ? at + 20 : end
    if (kind === 'text' || again || i === count - 1) continue
    // A field goes on with its alias, type and rules, whose length differs: the next one is found by its class.
    const next = kinds
      .filter(([k]) => k === 'text' || k === 'field')
      .map(([, mark]) => b.find(mark, at, Math.min(at + 4000, b.data.length)))
      .filter((n) => n >= 0)
    const stop = b.find(SCHEMA, at, b.data.length)
    at = Math.min(...next)
    if (!next.length || (columns > 1 && stop >= 0 && at > stop)) return { unread: true }
  }
  if (joined.length) return found.length ? { unread: true } : { joined }
  return {
    value: Array.from({ length: count / columns }, (_, i) =>
      found.slice(i * columns, (i + 1) * columns).join(' '),
    ).join(';'),
  }
}

/** Over the messages kept with a variable, to its value. */
function pastMessages(b: Bytes, at: number) {
  if (!b.is(at, MESSAGES)) {
    if (b.data.subarray(at, at + 16).some((v) => v)) throw new Unread()
    return at + 20
  }
  const count = b.number(at + 22)
  at += 26
  for (let i = 0; i < count; i++) {
    if (!b.is(at, MESSAGE)) throw new Unread()
    at = b.text(at + 30)[1]
  }
  return at + 4
}
type Variable = { label: string; number: number } & Value
function variableAt(b: Bytes, at: number): Variable {
  if (![9, 10].includes(b.short(at + 20))) throw new Unread()
  const [label, end] = b.text(at + 28)
  return { number: b.number(at + 24), label, ...valueAt(b, pastMessages(b, end + 6)) }
}

/** A model's stream, and the settings in it that count, with the place of their values. */
export type Stored = { data: Uint8Array; settings: { name: string; at: number }[] }
type Told = { name: string; label: string; output: boolean; type: string }
/** What the drawing shows for a value that is not read here. */
type Shown = (step: string, call: string, port: string) => string | undefined
const why = (step: string, label: string) => label + ' of the step ' + step
/**
 * The model in the stream of a tool, or null. `functions` are the names of the tools it was found to run, and `params` the
 * tool's own parameters, labelled with the names of the variables they stand for.
 */
export function readStored(
  { data, settings }: Stored,
  functions: { name: string }[],
  params: Told[],
  drawn?: Shown,
): ReadModel | null {
  try {
    return read(new Bytes(data), functions, params, settings, drawn)
  } catch (error) {
    if (error instanceof Unread) return null
    throw error
  }
}
function read(
  b: Bytes,
  functions: { name: string }[],
  params: Told[],
  settings: Stored['settings'],
  drawn?: Shown,
): ReadModel | null {
  const problems = new Set<string>()
  // Behind the last step, a model that repeats itself names its iterator once more.
  const numbers = new Set<number>()
  const starts = b
    .all(STEP, 0, b.data.length)
    .filter((at) => !numbers.has(b.number(at + 16)) && numbers.add(b.number(at + 16)))
  if (!starts.length || starts.length !== functions.length) return null
  const last = b.find(END, starts.slice(-1)[0], b.data.length)
  const next = b.find(END, last + 1, b.data.length)
  if (last < 0) return null

  const variables = new Map<number, Variable>()
  // Variables stand before the steps. What a step keeps for itself is a variable without a number.
  for (const at of b.all(VARIABLE, 0, next < 0 ? b.data.length : next)) {
    const own = b.number(at + 16)
    if (!variables.has(own)) variables.set(own, variableAt(b, at))
  }
  const shared = new Map(
    [...variables]
      .filter(([, v]) => v.number > 0)
      .map(([key, v]): [number, Kept] => [
        key,
        {
          id: 'v' + key,
          label: v.label.trim(),
          ...(v.value === undefined ? {} : { value: v.value }),
          ...(v.place ? { data: true } : {}),
          ...(v.unread || v.joined ? { unread: true } : {}),
        },
      ]),
  )
  for (const p of params) {
    const same = [...shared.values()].filter((v) => v.label === p.label.trim())
    if (same.length !== 1) problems.add('the variable behind the parameter ' + p.label)
    else Object.assign(same[0], { param: p.name, type: p.type })
  }

  /** Whether a variable holds data shows in what the steps take it for. A raster box can hold a number instead. */
  const constants = new Set([...variables].filter(([, v]) => v.constant).map(([key]) => 'v' + key))
  const feeds = (v: Kept, types: string[]) => {
    if (constants.has(v.id)) return
    if (types.some(isData) && !types.some((t) => /Workspace|Folder/.test(t)))
      Object.assign(
        v,
        { data: true },
        v.type
          ? {}
          : {
              type: types.some((t) => /Table/.test(t))
                ? 'GPTableView'
                : types.some((t) => /Raster/.test(t)) && !types.some((t) => /Feature/.test(t))
                  ? types.includes('GPRasterFormulated')
                    ? 'GPRasterLayer|GPRasterFormulated'
                    : 'GPRasterLayer'
                  : 'GPFeatureLayer',
            },
      )
    else if (!v.param) delete v.data
  }
  // One of a single step holds for that step.
  const own = new Map<number, Record<string, string>>()
  for (const { name, at } of settings) {
    const step = starts.findIndex((start, i) => at > b.find(END, start, b.data.length) && at < (starts[i + 1] ?? next))
    const { value } = step >= 0 && /^outputCoordinateSystem$/i.test(name) ? valueAt(b, at) : {}
    if (value === undefined) problems.add((step < 0 ? 'the model’s own setting ' : 'the step’s own setting ') + name)
    else own.set(step, { outputCoordinateSystem: value })
  }
  const processes = starts.map((start, i): Process => {
    const stop = starts[i + 1] ?? (next < 0 ? b.data.length : next)
    const label = b.text(start + 28)[0].trim()
    const tool = b.find(TOOL, start, stop)
    const end = b.find(END, tool, stop)
    if (tool < 0 || end < 0) throw new Unread()
    // A tool that an earlier step runs as well is only its number here.
    let from = first(b, tool) + 22
    const [name] = b.text(from)
    if (name !== functions[i].name) throw new Unread()
    for (let n = 0; n < 4; n++) from = b.text(from)[1]
    const box = b.is(from + 4, TOOLBOX)
      ? boxes[b.text(first(b, from + 4) + 22)[0].replace(/\.tbx$/i, '')]
      : b.is(from + 4, MODEL_ONLY)
        ? 'model'
        : undefined
    if (!box) problems.add('the toolbox of the step ' + label)
    const slots = b.all(PARAMETER, tool, end)
    // The count before the first parameter has to agree.
    if (!slots.length || b.number(slots[0] - 4) !== slots.length) throw new Unread()
    const algebra: [string, string][] = []
    const ports = slots.flatMap((slot, n): Process['ports'] => {
      const [port, after] = b.text(slot + 24)
      const [shown, flag] = b.text(after)
      const out = b.number(flag)
      const at = b.find(VARIABLE, flag, slots[n + 1] ?? end)
      if (!/^\w+$/.test(port) || out > 1 || at < 0) throw new Unread()
      const key = b.number(at + 16)
      const joined = shared.get(key)
      const where = why(label, shown || port)
      if (joined) {
        if (!out)
          feeds(
            joined,
            b.all(TYPE, flag, at).map((t) => b.text(t + 24)[0]),
          )
        return [{ name: port, ...(out ? { out: true } : {}), ids: [joined.id] }]
      }
      const own = variables.get(key)!
      if (own.joined) {
        const from = own.joined.flatMap((k) => shared.get(k) ?? [])
        if (out || from.length !== own.joined.length) throw new Unread()
        const types = b.all(TYPE, flag, at).map((t) => b.text(t + 24)[0])
        if (own.beside) {
          for (const v of from) feeds(v, ['GPRasterLayer'])
          return [{ name: port, value: from.map((v, i) => `'%${v.label}%' ${own.beside![i]}`).join(';') }]
        }
        for (const v of from) feeds(v, types)
        return [{ name: port, ids: from.map((v) => v.id) }]
      }
      if (own.unread) {
        const value = box && !out ? drawn?.(label, box + '.' + name, port) : undefined
        if (value !== undefined) return [{ name: port, value }]
        problems.add('the value of ' + where)
      }
      if (own.value === undefined) return []
      if (out || own.place) problems.add('how ' + where + ' gets its value')
      if (own.algebra) algebra.push([where, port])
      return [{ name: port, value: own.value }]
    })
    // It names rasters by the variables that are joined to the step beside it, "[Slope]", not by their datasets.
    for (const [where, name] of algebra) {
      const port = ports.find((p) => p.name === name)!
      const beside = ports
        .flatMap((p) => (p.out ? [] : (p.ids ?? [])))
        .flatMap((v) => [...shared.values()].filter((s) => s.id === v))
      port.value = String(port.value).replace(/\[([^\]]*)\]/g, (all, said: string) => {
        const is = (v: Kept) => v.label.toLowerCase() === said.trim().toLowerCase()
        if (beside.some(is) && [...shared.values()].filter(is).length === 1) return '[%' + beside.find(is)!.label + '%]'
        problems.add('what ' + all + ' is in ' + where)
        return all
      })
    }
    // What has to be there first is listed at the very end, behind how many there are.
    const before: string[] = []
    let at = stop - 20
    for (; at > end && b.is(at, VARIABLE); at -= 20) before.unshift(shared.get(b.number(at + 16))?.id ?? '')
    if (b.number(at + 16) !== before.length || before.includes('')) throw new Unread()
    return {
      label,
      call: box ? box + '.' + name : name,
      ports,
      ...(own.has(i) ? { settings: own.get(i) } : {}),
      ...(before.length ? { after: before } : {}),
    }
  })
  const found = arrange(
    [...shared.values()],
    processes,
    new Set(params.filter((p) => p.output).map((p) => p.name)),
    problems,
  )
  return repeated(found)
}
/** An iterator comes first: ModelBuilder runs every other step of the model once for each of its values. */
function repeated(read: ReadModel): ReadModel {
  const { steps } = read.model
  const iterators = steps.filter((s) => /^model\.Iterate/.test(s.call))
  if (!iterators.length) return read
  const made = new Set(steps.flatMap((s) => s.ports.flatMap((p) => (p.out ? (p.ids ?? []) : []))))
  if (iterators.length > 1 || iterators[0].ports.some((p) => !p.out && p.ids?.some((v) => made.has(v))))
    return { ...read, problems: [...read.problems, 'which steps the iterator repeats'] }
  return { ...read, model: { ...read.model, steps: [...iterators, ...steps.filter((s) => s !== iterators[0])] } }
}
