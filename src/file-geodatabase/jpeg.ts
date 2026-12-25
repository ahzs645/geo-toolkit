/**
 * One band of 8-bit cells from a baseline JPEG (ITU T.81), which is what a raster's block holds. A browser's own decoder
 * is not used: it may correct colours, and a worker or Node has none.
 */
import { DamagedGeodatabase } from './bytes.js'

export type Picture = { width: number; height: number; values: Uint8ClampedArray }

/** Where each coefficient of the zigzag order lies in its 8 by 8 square. */
const ZIGZAG = (() => {
  const order: number[] = []
  for (let sum = 0; sum < 15; sum++)
    for (let i = 0; i <= sum; i++) {
      const [row, column] = sum % 2 ? [i, sum - i] : [sum - i, i]
      if (row < 8 && column < 8) order.push(row * 8 + column)
    }
  return order
})()
/** The eight waves of the cosine transform at the eight places, scaled so that applying them twice inverts it. */
const WAVES = Float64Array.from({ length: 64 }, (_, i) => {
  const [place, wave] = [i >> 3, i & 7]
  return (wave ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * place + 1) * wave * Math.PI) / 16)
})

type Codes = { first: Int32Array; last: Int32Array; start: Int32Array; symbols: Uint8Array }
/** Codes of one length follow each other, so the first and last of each length are enough to know one by. */
function codesOf(counts: Uint8Array, symbols: Uint8Array): Codes {
  const [first, last, start] = [new Int32Array(17), new Int32Array(17).fill(-1), new Int32Array(17)]
  for (let length = 1, code = 0, at = 0; length <= 16; length++, code <<= 1) {
    const count = counts[length - 1]
    if (!count) continue
    first[length] = code
    start[length] = at
    code += count
    at += count
    last[length] = code - 1
  }
  return { first, last, start, symbols }
}

/** The tables the standard gives as an example (K.3), which a block may use without holding them. */
const bytes = (hex: string) => Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16))
const USUAL = new Map([
  [0x00, codesOf(bytes('00010501010101010100000000000000'), bytes('000102030405060708090a0b'))],
  [
    0x10,
    codesOf(
      bytes('0002010303020403050504040000017d'),
      bytes(
        '01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a' +
          '3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495' +
          '969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9ea' +
          'f1f2f3f4f5f6f7f8f9fa',
      ),
    ),
  ],
])

export function decodeJpeg(data: Uint8Array): Picture {
  const damaged = () => new DamagedGeodatabase('A JPEG block is damaged.')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const quantities: Float64Array[] = []
  const tables = new Map(USUAL)
  let [width, height, quantity, every] = [0, 0, 0, 0]
  let at = 2
  if (data.length < 4 || view.getUint16(0) !== 0xffd8) throw damaged()
  for (;;) {
    if (at + 4 > data.length) throw damaged()
    const marker = view.getUint16(at)
    const end = at + 2 + view.getUint16(at + 2)
    at += 4
    if (marker < 0xffc0 || end > data.length) throw damaged()
    if (marker === 0xffdb)
      while (at < end) {
        const kind = data[at++]
        const wide = kind >> 4
        const table = (quantities[kind & 15] = new Float64Array(64))
        for (let i = 0; i < 64; i++, at += wide ? 2 : 1) table[ZIGZAG[i]] = wide ? view.getUint16(at) : data[at]
      }
    else if (marker === 0xffc4)
      while (at < end) {
        const kind = data[at++]
        const counts = data.subarray(at, at + 16)
        const total = counts.reduce((sum, n) => sum + n, 0)
        tables.set(kind, codesOf(counts, data.subarray(at + 16, at + 16 + total)))
        at += 16 + total
      }
    else if (marker === 0xffdd) every = view.getUint16(at)
    else if (marker === 0xffc0 || marker === 0xffc1) {
      if (data[at] !== 8 || data[at + 5] !== 1)
        throw new DamagedGeodatabase('A JPEG block does not hold one band of 8 bits.')
      ;[height, width, quantity] = [view.getUint16(at + 1), view.getUint16(at + 3), data[at + 8]]
    } else if (marker > 0xffc1 && marker < 0xffd0 && marker !== 0xffc8 && marker !== 0xffcc)
      throw new DamagedGeodatabase('A JPEG block is of a kind that cannot be read here: only baseline JPEG is.')
    else if (marker === 0xffda) break
    at = end
  }
  const chosen = data[at + 2]
  const [steady, wavy, table] = [tables.get(chosen >> 4), tables.get(0x10 | (chosen & 15)), quantities[quantity]]
  if (!width || !height || !steady || !wavy || !table) throw damaged()
  at += view.getUint16(at - 2) - 2

  let [held, have] = [0, 0]
  const bit = () => {
    if (!have) {
      // Past the end, and before a marker, come zeros.
      let byte = at < data.length ? data[at] : 0
      if (byte === 0xff && data[at + 1] !== 0) byte = 0
      else at += byte === 0xff ? 2 : 1
      held = byte
      have = 8
    }
    return (held >> --have) & 1
  }
  const symbol = ({ first, last, start, symbols }: Codes) => {
    for (let length = 1, code = 0; length <= 16; length++) {
      code = (code << 1) | bit()
      if (code <= last[length]) return symbols[start[length] + code - first[length]]
    }
    throw damaged()
  }
  /** A number of `size` bits; those that begin with 0 stand for the negative ones. */
  const signed = (size: number) => {
    let value = 0
    for (let i = 0; i < size; i++) value = (value << 1) | bit()
    return size && value < 1 << (size - 1) ? value - (1 << size) + 1 : value
  }

  const values = new Uint8ClampedArray(width * height)
  const [square, half] = [new Float64Array(64), new Float64Array(64)]
  const across = Math.ceil(width / 8)
  const total = across * Math.ceil(height / 8)
  let level = 0
  for (let n = 0; n < total; n++) {
    if (every && n && n % every === 0) {
      have = 0
      while (at < data.length && !(data[at] === 0xff && data[at + 1] >= 0xd0 && data[at + 1] <= 0xd7)) at++
      at += 2
      level = 0
    }
    square.fill(0)
    level += signed(symbol(steady))
    square[0] = level * table[0]
    for (let k = 1; k < 64; k++) {
      const code = symbol(wavy)
      const [zeros, size] = [code >> 4, code & 15]
      if (!size && zeros < 15) break
      k += zeros
      if (k > 63) throw damaged()
      if (size) square[ZIGZAG[k]] = signed(size) * table[ZIGZAG[k]]
    }
    for (let row = 0; row < 8; row++)
      for (let place = 0; place < 8; place++) {
        let sum = 0
        for (let wave = 0; wave < 8; wave++) sum += square[row * 8 + wave] * WAVES[place * 8 + wave]
        half[row * 8 + place] = sum
      }
    const [left, top] = [(n % across) * 8, Math.floor(n / across) * 8]
    for (let place = 0; place < 8 && top + place < height; place++)
      for (let column = 0; column < 8 && left + column < width; column++) {
        let sum = 128.5
        for (let wave = 0; wave < 8; wave++) sum += half[wave * 8 + column] * WAVES[place * 8 + wave]
        values[(top + place) * width + left + column] = Math.floor(sum)
      }
  }
  return { width, height, values }
}
