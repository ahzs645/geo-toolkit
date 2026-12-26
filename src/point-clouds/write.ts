/** A LAS file of a cloud, or of the points of one of its files. */
import type { PointCloud } from './cloud.js'

export type WriteOptions = {
  software?: string
  /** The system as well-known text. Without it the file does not say where it is, unless the cloud has a number for it. */
  wkt?: string
  /** Only these points, from and to. */
  from?: number
  to?: number
}
const head = 375
/**
 * LAS 1.4, point format 6, or 7 with colours. What a cloud does not keep (GPS time, scan angle, flight line) is 0.
 * The rest comes back as it was.
 */
export function writeLas(
  cloud: PointCloud,
  { software = '', wkt = cloud.system.wkt ?? '', from = 0, to = cloud.count }: WriteOptions = {},
): Blob {
  const { x, y, z, classes, returns, flags, intensity, rgb, scale, offset } = cloud
  const count = to - from
  const format = rgb ? 7 : 6
  const length = rgb ? 36 : 30
  const words = new TextEncoder().encode(wkt && wkt + '\0')
  const epsg = !wkt && cloud.system.epsg
  const keys = epsg ? [1, 1, 0, 2, 1024, 0, 1, 1, 3072, 0, 1, epsg] : []
  const record = words.length ? 54 + words.length : epsg ? 54 + keys.length * 2 : 0
  const start = head + record
  const header = new DataView(new ArrayBuffer(start))
  const put = (at: number, text: string, room: number) => {
    for (let i = 0; i < Math.min(text.length, room); i++) header.setUint8(at + i, text.charCodeAt(i) & 127)
  }
  put(0, 'LASF', 4)
  // Bit 4: the system is well-known text. Format 6 and later ask for it.
  header.setUint16(6, epsg ? 0 : 16, true)
  header.setUint8(24, 1)
  header.setUint8(25, 4)
  put(26, 'OTHER', 32)
  put(58, software, 32)
  const now = new Date()
  header.setUint16(90, Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(now.getUTCFullYear(), 0, 1)) / 864e5) + 1, true) // prettier-ignore
  header.setUint16(92, now.getUTCFullYear(), true)
  header.setUint16(94, head, true)
  header.setUint32(96, start, true)
  header.setUint32(100, record ? 1 : 0, true)
  header.setUint8(104, format)
  header.setUint16(105, length, true)
  const low = [Infinity, Infinity, Infinity]
  const high = [-Infinity, -Infinity, -Infinity]
  const byReturn = new Array<number>(15).fill(0)
  const parts: BlobPart[] = []
  const step = 200_000
  for (let at = from; at < to; at += step) {
    const some = Math.min(step, to - at)
    const view = new DataView(new ArrayBuffer(some * length))
    for (let n = 0, i = at, p = 0; n < some; n++, i++, p += length) {
      for (const [axis, value] of [x[i], y[i], z[i]].entries()) {
        view.setInt32(p + axis * 4, value, true)
        if (value < low[axis]) low[axis] = value
        if (value > high[axis]) high[axis] = value
      }
      view.setUint16(p + 12, intensity[i], true)
      view.setUint8(p + 14, returns[i])
      view.setUint8(p + 15, flags[i])
      view.setUint8(p + 16, classes[i])
      if (rgb) for (let c = 0; c < 3; c++) view.setUint16(p + 30 + c * 2, rgb[i * 3 + c] * 257, true)
      const nth = returns[i] & 15
      if (nth) byReturn[nth - 1]++
    }
    parts.push(view.buffer)
  }
  scale.forEach((v, i) => header.setFloat64(131 + i * 8, v, true))
  offset.forEach((v, i) => header.setFloat64(155 + i * 8, v, true))
  for (const axis of [0, 1, 2]) {
    header.setFloat64(179 + axis * 16, count ? high[axis] * scale[axis] + offset[axis] : 0, true)
    header.setFloat64(187 + axis * 16, count ? low[axis] * scale[axis] + offset[axis] : 0, true)
  }
  header.setBigUint64(247, BigInt(count), true)
  byReturn.forEach((n, i) => header.setBigUint64(255 + i * 8, BigInt(n), true))
  if (record) {
    put(head + 2, 'LASF_Projection', 16)
    header.setUint16(head + 18, words.length ? 2112 : 34735, true)
    header.setUint16(head + 20, record - 54, true)
    if (words.length) new Uint8Array(header.buffer).set(words, head + 54)
    else keys.forEach((v, i) => header.setUint16(head + 54 + i * 2, v, true))
  }
  return new Blob([header.buffer, ...parts], { type: 'application/vnd.las' })
}
