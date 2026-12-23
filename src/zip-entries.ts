/**
 * The files in a zip, found through its central directory: a 300 MB archive is listed by reading its last few
 * kilobytes, and one file is taken out without touching the rest.
 */

const END = 0x06054b50
const ENTRY = 0x02014b50
const LOCAL = 0x04034b50
const LONGEST_COMMENT = 0xffff

export type ZipEntry = {
  name: string
  /** Unpacked, in bytes. */
  size: number
  packed: number
  method: number
  encrypted: boolean
  offset: number
}

export async function zipEntries(file: Blob): Promise<ZipEntry[]> {
  const tailStart = Math.max(0, file.size - 22 - LONGEST_COMMENT)
  const tail = new DataView(await file.slice(tailStart).arrayBuffer())
  let end = tail.byteLength - 22
  while (end >= 0 && tail.getUint32(end, true) !== END) end--
  if (end < 0) throw new Error('This is not a zip file.')
  const count = tail.getUint16(end + 10, true)
  const size = tail.getUint32(end + 12, true)
  const start = tail.getUint32(end + 16, true)
  // Zip64 archives (over 4 GB, or over 65,534 files) keep these numbers elsewhere.
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff)
    throw new Error('This zip is too large to list. Unzip it and choose the folder instead.')
  const bytes = await file.slice(start, start + size).arrayBuffer()
  const view = new DataView(bytes)
  const utf8 = new TextDecoder()
  const entries: ZipEntry[] = []
  for (let at = 0, n = 0; n < count; n++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== ENTRY) throw new Error('This zip is damaged.')
    const nameLength = view.getUint16(at + 28, true)
    entries.push({
      name: utf8.decode(new Uint8Array(bytes, at + 46, nameLength)),
      size: view.getUint32(at + 24, true),
      packed: view.getUint32(at + 20, true),
      method: view.getUint16(at + 10, true),
      encrypted: (view.getUint16(at + 8, true) & 1) !== 0,
      offset: view.getUint32(at + 42, true),
    })
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return entries
}

export const zipEntryNames = async (file: Blob): Promise<string[]> => (await zipEntries(file)).map((e) => e.name)

/** One file out of a zip. The browser may keep a large one on disk rather than in memory. */
export async function unzipEntry(file: Blob, entry: ZipEntry): Promise<Blob> {
  if (entry.encrypted) throw new Error(`${entry.name} is protected by a password.`)
  const head = new DataView(await file.slice(entry.offset, entry.offset + 30).arrayBuffer())
  if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw new Error('This zip is damaged.')
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true)
  const packed = file.slice(start, start + entry.packed)
  if (entry.method === 0) return packed
  if (entry.method !== 8) throw new Error(`${entry.name} is packed in a way browsers cannot unpack.`)
  const out = await new Response(packed.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob()
  if (out.size !== entry.size) throw new Error('This zip is damaged.')
  return out
}
