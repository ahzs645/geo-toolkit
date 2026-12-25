/**
 * The files in a 7z archive, with no DOM or network in it, so it also runs in a worker. It unpacks what 7-Zip and
 * ArcGIS Pro write by default: LZMA, LZMA2, Deflate and stored files, one by one or many in a block, with the filters
 * for programs. What it cannot unpack (BZip2, PPMd, passwords, archives in parts) it names.
 */
import { crc32 } from '../export/zip.js'
import { unDelta, unX86 } from './filters.js'
import { lzma, lzma2, type Unpacker } from './lzma.js'

const SIGNATURE = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]
const HEADER = 32
const id = { end: 0, header: 1, properties: 2, streams: 4, files: 5, pack: 6, folders: 7, substreams: 8, size: 9, crc: 10, folder: 11, sizes: 12, count: 13, emptyStream: 14, emptyFile: 15, names: 17, encoded: 23 } as const // prettier-ignore

export type SevenZipEntry = {
  /** Its path in the archive, with `/` between folders. */
  name: string
  /** Unpacked, in bytes. */
  size: number
  directory: boolean
}
export type SevenZipLimits = {
  /** The most bytes all files may unpack to. 2 GB by default. */
  bytes?: number
  /** The most files. 100,000 by default. */
  files?: number
}
export type SevenZipOptions = {
  limits?: SevenZipLimits
  /** Which files to unpack; all by default. A block of files is only unpacked as far as it is needed. */
  wanted?: (name: string) => boolean
  /** Bytes unpacked so far, of how many. */
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

type Coder = { method: string; properties: Uint8Array }
/** Files packed together. `coders` in the order they are undone. */
type Folder = { coders: Coder[]; sizes: number[]; at: number; packed: number; crc?: number; problem?: string }
type Stored = SevenZipEntry & { folder: number; at: number; crc?: number }

const damaged = () => new Error('This 7z file is damaged.')
/** Bytes unpacked between two looks at the clock. */
const STEP = 1 << 20

class Reader {
  at = 0
  constructor(readonly bytes: Uint8Array) {}
  byte() {
    if (this.at >= this.bytes.length) throw damaged()
    return this.bytes[this.at++]
  }
  take(count: number) {
    if (count < 0 || this.at + count > this.bytes.length) throw damaged()
    return this.bytes.subarray(this.at, (this.at += count))
  }
  uint32() {
    const [a, b, c, d] = this.take(4)
    return (a | (b << 8) | (c << 16) | (d << 24)) >>> 0
  }
  /** A number of one to nine bytes: the ones at the top of the first say how many follow. */
  number() {
    const first = this.byte()
    let value = 0
    for (let i = 0, mask = 0x80; i < 8; i++, mask >>= 1) {
      if (!(first & mask)) return value + (first & (mask - 1)) * 256 ** i
      value += this.byte() * 256 ** i
      if (value > Number.MAX_SAFE_INTEGER) throw damaged()
    }
    return value
  }
  /** A count of things that each take room in the header, so it cannot be more than there are bytes. */
  count(most = this.bytes.length) {
    const value = this.number()
    if (value > most) throw damaged()
    return value
  }
  bits(count: number) {
    const out: boolean[] = []
    for (let byte = 0, mask = 0; out.length < count; mask >>= 1) {
      if (!mask) [byte, mask] = [this.byte(), 0x80]
      out.push((byte & mask) !== 0)
    }
    return out
  }
  bitsOrAll = (count: number) => (this.byte() ? Array<boolean>(count).fill(true) : this.bits(count))
  digests(count: number) {
    return this.bitsOrAll(count).map((has) => (has ? this.uint32() : undefined))
  }
}

const methods: Record<string, string> = {
  '040202': 'BZip2',
  '030401': 'PPMd',
  '0303011b': 'BCJ2',
  '04f71101': 'Zstandard',
  '04f71102': 'Brotli',
  '06f10701': 'a password',
}
const known = ['00', '21', '030101', '040108', '03', '03030103', '04']

function folderOf(r: Reader): Folder {
  const count = r.count(8)
  const coders: Coder[] = []
  let problem: string | undefined
  let streams = 0
  let inputs = 0
  for (let i = 0; i < count; i++) {
    const flags = r.byte()
    const method = [...r.take(flags & 15)].map((b) => b.toString(16).padStart(2, '0')).join('')
    let ins = 1
    let outs = 1
    if (flags & 0x10) [ins, outs] = [r.count(32), r.count(32)]
    const properties = flags & 0x20 ? r.take(r.count()) : new Uint8Array()
    if (flags & 0x80) throw damaged()
    if (!known.includes(method) || ins !== 1 || outs !== 1)
      problem ??= method === '06f10701' ? 'it is protected by a password' : `it is packed with ${methods[method] ?? `a method (${method}) that is not known here`}` // prettier-ignore
    coders.push({ method, properties })
    inputs += ins
    streams += outs
  }
  // Which coder's input comes out of which other coder.
  const from = new Map<number, number>()
  for (let i = 1; i < streams; i++) {
    const [input, output] = [r.number(), r.number()]
    from.set(input, output)
  }
  const packed = inputs - from.size
  if (packed < 1) throw damaged()
  if (packed > 1) for (let i = 0; i < packed; i++) r.number()
  // From the coder that reads the file itself to the one whose output is wanted.
  const order: number[] = []
  if (!problem) {
    const outputs = new Set(from.values())
    let next: number | undefined = coders.findIndex((_, i) => !outputs.has(i))
    while (next !== undefined && next >= 0 && next < count && !order.includes(next)) {
      order.unshift(next)
      next = from.get(next)
    }
    if (order.length !== count) throw damaged()
  }
  return { coders: order.length ? order.map((i) => coders[i]) : coders, sizes: order, at: 0, packed, problem }
}

type Streams = { folders: Folder[]; parts: { size: number; crc?: number }[][] }

function streamsOf(r: Reader, end: number): Streams {
  let folders: Folder[] = []
  let parts: Streams['parts'] | undefined
  let packAt = 0
  let packSizes: number[] = []
  const numbers = (count: number) => Array.from({ length: count }, () => r.number())
  for (let type = r.byte(); type !== id.end; type = r.byte()) {
    if (type === id.pack) {
      packAt = HEADER + r.number()
      const count = r.count()
      for (let t = r.byte(); t !== id.end; t = r.byte()) {
        if (t === id.size) packSizes = numbers(count)
        else if (t === id.crc) r.digests(count)
        else throw damaged()
      }
    } else if (type === id.folders) {
      if (r.byte() !== id.folder) throw damaged()
      const count = r.count()
      if (r.byte()) throw damaged()
      folders = Array.from({ length: count }, () => folderOf(r))
      if (r.byte() !== id.sizes) throw damaged()
      for (const folder of folders) {
        const sizes = numbers(folder.coders.length)
        folder.sizes = folder.sizes.length ? folder.sizes.map((i) => sizes[i]) : [sizes[0]]
      }
      let t = r.byte()
      if (t === id.crc) {
        r.digests(count).forEach((crc, i) => (folders[i].crc = crc))
        t = r.byte()
      }
      if (t !== id.end) throw damaged()
    } else if (type === id.substreams) {
      let counts = folders.map(() => 1)
      let t = r.byte()
      if (t === id.count) {
        counts = folders.map(() => r.count())
        t = r.byte()
      }
      const sizes = folders.map((folder, i) => {
        const whole = folder.sizes[folder.sizes.length - 1]
        if (!counts[i]) return []
        const list = t === id.size ? numbers(counts[i] - 1) : []
        if (list.length !== counts[i] - 1) throw damaged()
        const rest = whole - list.reduce((sum, size) => sum + size, 0)
        if (rest < 0) throw damaged()
        return [...list, rest]
      })
      if (t === id.size) t = r.byte()
      const known = (i: number) => counts[i] === 1 && folders[i].crc !== undefined
      let crcs: (number | undefined)[] = []
      if (t === id.crc) {
        crcs = r.digests(folders.reduce((sum, _, i) => sum + (known(i) ? 0 : counts[i]), 0))
        t = r.byte()
      }
      if (t !== id.end) throw damaged()
      let next = 0
      parts = sizes.map((list, i) => list.map((size) => ({ size, crc: known(i) ? folders[i].crc : crcs[next++] })))
    } else throw damaged()
  }
  let at = packAt
  let stream = 0
  for (const folder of folders) {
    folder.at = at
    const sizes = packSizes.slice(stream, (stream += folder.packed))
    if (sizes.length !== folder.packed) throw damaged()
    folder.packed = sizes.reduce((sum, size) => sum + size, 0)
    at += folder.packed
  }
  if (at > end) throw damaged()
  return { folders, parts: parts ?? folders.map((f) => [{ size: f.sizes[f.sizes.length - 1], crc: f.crc }]) }
}

/** A path that stays inside the archive's own folder, with `/` between its parts. */
function safePath(name: string) {
  const path = name.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').includes('..') || path.includes('\0'))
    throw new Error('This 7z file holds a file with a path outside its own folder, so it was not opened.')
  return path
}

function filesOf(r: Reader, streams: Streams, most: number): Stored[] {
  const count = r.number()
  if (count > most)
    throw new Error(`This 7z file holds ${count.toLocaleString('en-CA')} files, more than can be opened.`)
  if (count > r.bytes.length) throw damaged()
  let names: string[] = []
  let emptyStream = Array<boolean>(count).fill(false)
  let emptyFile: boolean[] = []
  for (let type = r.byte(); type !== id.end; type = r.byte()) {
    const size = r.count()
    const next = r.at + size
    if (type === id.names) {
      if (r.byte()) throw damaged()
      const text = new TextDecoder('utf-16le').decode(r.take(size - 1))
      names = text.split('\0').slice(0, count)
    } else if (type === id.emptyStream) emptyStream = r.bits(count)
    else if (type === id.emptyFile) emptyFile = r.bits(emptyStream.filter(Boolean).length)
    if (next > r.bytes.length) throw damaged()
    r.at = next
  }
  if (names.length !== count) throw damaged()
  let empty = 0
  let folder = 0
  let part = 0
  let at = 0
  return names.map((name, i) => {
    const file = { name: safePath(name) }
    if (emptyStream[i]) return { ...file, size: 0, directory: !emptyFile[empty++], folder: -1, at: 0 }
    while (streams.parts[folder] && part >= streams.parts[folder].length) [folder, part, at] = [folder + 1, 0, 0]
    const found = streams.parts[folder]?.[part++]
    if (!found) throw damaged()
    const start = at
    at += found.size
    return { ...file, size: found.size, directory: false, folder, at: start, crc: found.crc }
  })
}

const pause = () => new Promise((done) => setTimeout(done))

/** Undoes a folder's coders in turn, the last one only as far as `until`. */
async function unpackFolder(
  file: Blob,
  folder: Folder,
  until: number,
  step?: (done: number) => void,
  signal?: AbortSignal,
) {
  if (folder.problem) throw new Error(`This 7z file cannot be opened here: ${folder.problem}.`)
  let data = new Uint8Array(await file.slice(folder.at, folder.at + folder.packed).arrayBuffer())
  if (data.length !== folder.packed) throw damaged()
  let clock = Date.now()
  for (const [i, { method, properties }] of folder.coders.entries()) {
    signal?.throwIfAborted()
    const size = folder.sizes[i]
    if (method === '00') continue
    if (method === '03030103' || method === '04') unX86(data)
    else if (method === '03') unDelta(data, (properties[0] ?? 0) + 1)
    else if (method === '040108') {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      const unpacked = new Response(stream).arrayBuffer()
      data = new Uint8Array(await unpacked.catch((): Promise<ArrayBuffer> => Promise.reject(damaged())))
    } else {
      // Filters work on what lies before a byte, so their input may be cut short too, but not by less than they look at.
      const need = Math.min(size, until + 16)
      const output = new Uint8Array(size)
      const unpacker: Unpacker = (method === '21' ? lzma2 : lzma)(properties, data, output)
      for (let done = 0; done < need; ) {
        done = unpacker.step(Math.min(need, done + STEP))
        step?.(Math.min(done, until))
        if (Date.now() - clock > 40) {
          await pause()
          signal?.throwIfAborted()
          clock = Date.now()
        }
      }
      data = output
    }
    if (data.length < size) throw damaged()
  }
  return data
}

async function archive(file: Blob, limits: SevenZipLimits = {}) {
  const head = new Uint8Array(await file.slice(0, HEADER).arrayBuffer())
  if (SIGNATURE.some((byte, i) => head[i] !== byte)) throw new Error('This is not a 7z file.')
  const start = new Reader(head)
  start.at = 8
  const crc = start.uint32()
  if (head.length < HEADER || crc32(head.subarray(12)) !== crc) throw damaged()
  const number = () => start.uint32() + start.uint32() * 2 ** 32
  const [offset, size, headerCrc] = [number(), number(), start.uint32()]
  if (!size) return { files: [], folders: [] }
  if (HEADER + offset + size > file.size) throw new Error('This 7z file is cut short. Download or copy it again.')
  const largestHeader = 64 << 20
  if (size > largestHeader) throw damaged()
  let bytes = new Uint8Array(await file.slice(HEADER + offset, HEADER + offset + size).arrayBuffer())
  if (crc32(bytes) !== headerCrc) throw damaged()
  let r = new Reader(bytes)
  let type = r.byte()
  // The list of files is packed too, and that may be done more than once.
  for (let i = 0; type === id.encoded && i < 4; i++) {
    const { folders } = streamsOf(r, file.size)
    const [folder] = folders
    const whole = folder?.sizes[folder.sizes.length - 1]
    if (!folder || folder.sizes.some((n) => n > largestHeader)) throw damaged()
    bytes = (await unpackFolder(file, folder, whole)).subarray(0, whole)
    if (folder.crc !== undefined && crc32(bytes) !== folder.crc) throw damaged()
    r = new Reader(bytes)
    type = r.byte()
  }
  if (type !== id.header) throw damaged()
  let streams: Streams = { folders: [], parts: [] }
  let files: Stored[] = []
  for (type = r.byte(); type !== id.end; type = r.byte()) {
    if (type === id.properties) while (r.byte()) r.take(r.count())
    else if (type === id.streams) streams = streamsOf(r, file.size)
    else if (type === id.files) files = filesOf(r, streams, limits.files ?? 100_000)
    else throw damaged()
  }
  const total = streams.folders.reduce((sum, folder) => sum + Math.max(...folder.sizes), 0)
  const most = limits.bytes ?? 2 ** 31
  if (total > most)
    throw new Error(
      `This 7z file unpacks to ${Math.round(total / 2 ** 20).toLocaleString('en-CA')} MB, more than can be opened.`,
    )
  return { files, folders: streams.folders }
}

export async function isSevenZip(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, SIGNATURE.length).arrayBuffer())
  return SIGNATURE.every((byte, i) => head[i] === byte)
}

/** What a 7z file holds, without unpacking it. */
export async function sevenZipEntries(file: Blob, limits?: SevenZipLimits): Promise<SevenZipEntry[]> {
  return (await archive(file, limits)).files.map(({ name, size, directory }) => ({ name, size, directory }))
}

/** Unpacks a 7z file. Each file is checked against the sum the archive holds of it. Folders are not listed. */
export async function unpackSevenZip(
  file: Blob,
  options: SevenZipOptions = {},
): Promise<{ name: string; file: Blob }[]> {
  const { wanted = () => true, onProgress, signal } = options
  signal?.throwIfAborted()
  const { files, folders } = await archive(file, options.limits)
  const chosen = files.filter((entry) => !entry.directory && wanted(entry.name))
  const ends = folders.map((_, i) =>
    chosen.reduce((end, f) => (f.folder === i ? Math.max(end, f.at + f.size) : end), 0),
  )
  const total = ends.reduce((sum, end) => sum + end, 0)
  const out = new Map<Stored, Blob>()
  let before = 0
  for (const [i, folder] of folders.entries()) {
    const members = chosen.filter((f) => f.folder === i)
    if (!members.length) continue
    const data = await unpackFolder(file, folder, ends[i], (done) => onProgress?.(before + done, total), signal)
    for (const member of members) {
      const bytes = data.subarray(member.at, member.at + member.size)
      if (bytes.length !== member.size || (member.crc !== undefined && crc32(bytes) !== member.crc))
        throw new Error(`${member.name} is damaged in this 7z file.`)
      out.set(member, new Blob([bytes]))
    }
    before += ends[i]
    onProgress?.(before, total)
  }
  return chosen.map((entry) => ({ name: entry.name, file: out.get(entry) ?? new Blob() }))
}
