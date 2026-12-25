import { crc32 } from '../export/zip'

/** One packed block: what lies in the file, how it was packed, and the files it unpacks to. */
export type Block = {
  packed: Uint8Array
  coders: { method: number[]; properties?: number[] }[]
  /** The unpacked size after each coder; the last coder's by default for all. */
  files: { name: string; data: Uint8Array }[]
}
const bytesOf = (text: string) => new TextEncoder().encode(text)
const join = (parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((part) => Array.from(part)))
const u32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24]
const u64 = (n: number) => [...u32(n >>> 0), ...u32(Math.floor(n / 2 ** 32))]
/** 7z's own numbers. Two forms are enough here. */
export const num = (n: number) => (n < 0x80 ? [n] : [0xf0, ...u32(n)])

/** Writes a small 7z file for the tests, as 7-Zip lays one out. Blocks are packed already; `stored` packs nothing. */
export function writeSevenZip(
  blocks: Block[],
  { emptyFolders = [] as string[], names = undefined as string[] | undefined } = {},
) {
  const pack = blocks.flatMap((b) => Array.from(b.packed))
  const files = blocks.flatMap((b) => b.files)
  const all = [...files.map((f) => f.name), ...emptyFolders]
  const text = (names ?? all).join('\0') + '\0'
  const utf16 = [...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])
  const empty = all.map((_, i) => i >= files.length)
  const bits = Array.from({ length: Math.ceil(all.length / 8) }, (_, byte) =>
    empty.slice(byte * 8, byte * 8 + 8).reduce((sum, on, i) => sum + (on ? 0x80 >> i : 0), 0),
  )
  const whole = (b: Block) => b.files.reduce((sum, f) => sum + f.data.length, 0)
  const property = (id: number, body: number[]) => [id, ...num(body.length), ...body]
  const header = [
    ...[1, 4, 6, 0, ...num(blocks.length), 9, ...blocks.flatMap((b) => num(b.packed.length)), 0],
    ...[7, 11, ...num(blocks.length), 0],
    ...blocks.flatMap(({ coders }) => [
      coders.length,
      // The first coder gives the files, and each reads what the next one gives.
      ...coders.flatMap(({ method, properties }) => [method.length + (properties ? 0x20 : 0), ...method, ...(properties ? [...num(properties.length), ...properties] : [])]), // prettier-ignore
      ...coders.slice(1).flatMap((_, i) => [i, i + 1]),
    ]),
    ...[12, ...blocks.flatMap((b) => b.coders.flatMap(() => num(whole(b)))), 0],
    ...[8, 13, ...blocks.flatMap((b) => num(b.files.length))],
    ...[9, ...blocks.flatMap((b) => b.files.slice(0, -1).flatMap((f) => num(f.data.length)))],
    ...[10, 1, ...files.flatMap((f) => u32(crc32(f.data))), 0, 0],
    ...[5, ...num(all.length)],
    ...(emptyFolders.length ? property(14, bits) : []),
    ...property(17, [0, ...utf16]),
    ...[0, 0],
  ]
  const start = [...u64(pack.length), ...u64(header.length), ...u32(crc32(Uint8Array.from(header)))]
  return new Blob([
    join([[0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4], u32(crc32(Uint8Array.from(start))), start, pack, header]),
  ])
}

/** Files put in one block as they are. */
export function stored(files: Record<string, string | Uint8Array>): Block {
  const list = Object.entries(files).map(([name, data]) => ({
    name,
    data: typeof data === 'string' ? bytesOf(data) : data,
  }))
  return { packed: join(list.map((f) => f.data)), coders: [{ method: [0] }], files: list }
}
