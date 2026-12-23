/** The names in a zip, from its central directory: a 300 MB archive is listed by reading its last few kilobytes. */

const END = 0x06054b50
const ENTRY = 0x02014b50
const LONGEST_COMMENT = 0xffff

export async function zipEntryNames(file: Blob): Promise<string[]> {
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
  const names: string[] = []
  for (let at = 0, n = 0; n < count; n++) {
    if (at + 46 > view.byteLength || view.getUint32(at, true) !== ENTRY) throw new Error('This zip is damaged.')
    const nameLength = view.getUint16(at + 28, true)
    names.push(utf8.decode(new Uint8Array(bytes, at + 46, nameLength)))
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }
  return names
}
