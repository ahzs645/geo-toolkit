/**
 * A ZIP archive of files, stored without compression: right for PNG, JPEG and video, which are
 * compressed already, and small enough to need no dependency. Pure; `zipBlob` needs `Blob`.
 */

export interface ZipEntry {
  /** Path inside the archive, with `/` between folders. */
  name: string
  data: Uint8Array | string
  /** Modification time shown by unzip tools (default now). */
  date?: Date
}

let table: Uint32Array | null = null

/** The CRC-32 ZIP and PNG use. */
export function crc32(bytes: Uint8Array, seed = 0): number {
  if (!table) {
    table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
  }
  let crc = ~seed >>> 0
  for (let i = 0; i < bytes.length; i++) crc = table[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return ~crc >>> 0
}

function dosTime(date: Date) {
  const year = Math.max(1980, date.getFullYear())
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  }
}

/** The archive's bytes. Names must be unique; folders are implied by the paths. */
export function createZip(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder()
  const seen = new Set<string>()
  const files = entries.map((entry) => {
    const name = entry.name.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!name || name.split('/').includes('..')) throw new RangeError(`Invalid file name in ZIP: ${entry.name}`)
    if (seen.has(name)) throw new RangeError(`Duplicate file name in ZIP: ${name}`)
    seen.add(name)
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data
    return { name: encoder.encode(name), data, crc: crc32(data), ...dosTime(entry.date ?? new Date()) }
  })
  const localSize = files.reduce((total, file) => total + 30 + file.name.length + file.data.length, 0)
  const centralSize = files.reduce((total, file) => total + 46 + file.name.length, 0)
  if (localSize + centralSize > 0xffffffff || files.length > 0xffff)
    throw new RangeError('The ZIP is too large (over 4 GB or 65535 files)')
  const out = new Uint8Array(localSize + centralSize + 22)
  const view = new DataView(out.buffer)
  const utf8 = 0x0800
  let offset = 0
  const offsets: number[] = []
  for (const file of files) {
    offsets.push(offset)
    view.setUint32(offset, 0x04034b50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, utf8, true)
    view.setUint16(offset + 8, 0, true)
    view.setUint16(offset + 10, file.time, true)
    view.setUint16(offset + 12, file.day, true)
    view.setUint32(offset + 14, file.crc, true)
    view.setUint32(offset + 18, file.data.length, true)
    view.setUint32(offset + 22, file.data.length, true)
    view.setUint16(offset + 26, file.name.length, true)
    view.setUint16(offset + 28, 0, true)
    out.set(file.name, offset + 30)
    out.set(file.data, offset + 30 + file.name.length)
    offset += 30 + file.name.length + file.data.length
  }
  const centralStart = offset
  files.forEach((file, index) => {
    view.setUint32(offset, 0x02014b50, true)
    view.setUint16(offset + 4, 20, true)
    view.setUint16(offset + 6, 20, true)
    view.setUint16(offset + 8, utf8, true)
    view.setUint16(offset + 10, 0, true)
    view.setUint16(offset + 12, file.time, true)
    view.setUint16(offset + 14, file.day, true)
    view.setUint32(offset + 16, file.crc, true)
    view.setUint32(offset + 20, file.data.length, true)
    view.setUint32(offset + 24, file.data.length, true)
    view.setUint16(offset + 28, file.name.length, true)
    view.setUint32(offset + 42, offsets[index], true)
    out.set(file.name, offset + 46)
    offset += 46 + file.name.length
  })
  view.setUint32(offset, 0x06054b50, true)
  view.setUint16(offset + 8, files.length, true)
  view.setUint16(offset + 10, files.length, true)
  view.setUint32(offset + 12, offset - centralStart, true)
  view.setUint32(offset + 16, centralStart, true)
  return out
}

/** A ZIP `Blob` from blobs, bytes or text (for downloads with `downloadBlob`). */
export async function zipBlob(
  entries: readonly { name: string; data: Blob | Uint8Array | string; date?: Date }[],
): Promise<Blob> {
  const resolved = await Promise.all(
    entries.map(async (entry) => ({
      ...entry,
      data: entry.data instanceof Blob ? new Uint8Array(await entry.data.arrayBuffer()) : entry.data,
    })),
  )
  const bytes = createZip(resolved)
  return new Blob([bytes.buffer as ArrayBuffer], { type: 'application/zip' })
}
