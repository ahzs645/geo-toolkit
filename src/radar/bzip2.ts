/**
 * A bzip2 decoder (NEXRAD Level 3 products compress their data in it). Written from the format's
 * published description: a stream of blocks, each a Burrows–Wheeler transform, move-to-front and
 * run-length coding under up to six Huffman tables. Checks every block's CRC and the stream's.
 *
 * DOM-free and synchronous: decode in a worker when the input is large.
 */

export class Bzip2Error extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Bzip2Error'
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i << 24
    for (let k = 0; k < 8; k += 1) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1
    table[i] = c >>> 0
  }
  return table
})()

const MAX_GROUPS = 6
const GROUP_SIZE = 50
const MAX_CODE_LENGTH = 20
const RUNA = 0
const RUNB = 1

class BitReader {
  private position = 0
  private buffer = 0
  private count = 0
  constructor(private readonly bytes: Uint8Array) {}

  bits(n: number): number {
    let value = 0
    for (let left = n; left > 0; ) {
      if (this.count === 0) {
        if (this.position >= this.bytes.length) throw new Bzip2Error('The data ends inside a block.')
        this.buffer = this.bytes[this.position++]
        this.count = 8
      }
      const take = Math.min(left, this.count)
      const shift = this.count - take
      value = value * 2 ** take + ((this.buffer >> shift) & ((1 << take) - 1))
      this.count -= take
      left -= take
    }
    return value
  }

  bit(): number {
    return this.bits(1)
  }

  /** Skips to the next whole byte (a new stream starts on one). */
  align(): void {
    this.count = 0
  }

  get remaining(): number {
    return this.bytes.length - this.position
  }
}

interface HuffmanTable {
  minLength: number
  limit: Int32Array
  base: Int32Array
  perm: Int32Array
}

function huffmanTable(lengths: Uint8Array, alphaSize: number): HuffmanTable {
  let minLength = MAX_CODE_LENGTH
  let maxLength = 0
  for (let i = 0; i < alphaSize; i += 1) {
    minLength = Math.min(minLength, lengths[i])
    maxLength = Math.max(maxLength, lengths[i])
  }
  const perm = new Int32Array(alphaSize)
  let p = 0
  for (let length = minLength; length <= maxLength; length += 1)
    for (let symbol = 0; symbol < alphaSize; symbol += 1) if (lengths[symbol] === length) perm[p++] = symbol
  const base = new Int32Array(MAX_CODE_LENGTH + 2)
  for (let i = 0; i < alphaSize; i += 1) base[lengths[i] + 1] += 1
  for (let i = 1; i < base.length; i += 1) base[i] += base[i - 1]
  const limit = new Int32Array(MAX_CODE_LENGTH + 1).fill(-1)
  let code = 0
  for (let length = minLength; length <= maxLength; length += 1) {
    code += base[length + 1] - base[length]
    limit[length] = code - 1
    code <<= 1
  }
  for (let length = minLength + 1; length <= maxLength; length += 1)
    base[length] = ((limit[length - 1] + 1) << 1) - base[length]
  return { minLength, limit, base, perm }
}

function decodeSymbol(reader: BitReader, table: HuffmanTable): number {
  let length = table.minLength
  let code = reader.bits(length)
  while (code > table.limit[length]) {
    length += 1
    if (length > MAX_CODE_LENGTH) throw new Bzip2Error('A Huffman code is longer than 20 bits.')
    code = (code << 1) | reader.bit()
  }
  const index = code - table.base[length]
  if (index < 0 || index >= table.perm.length) throw new Bzip2Error('A Huffman code names no symbol.')
  return table.perm[index]
}

class Output {
  bytes: Uint8Array
  length = 0
  constructor(size: number) {
    this.bytes = new Uint8Array(Math.max(size, 1024))
  }
  push(value: number): void {
    if (this.length === this.bytes.length) {
      const grown = new Uint8Array(this.bytes.length * 2)
      grown.set(this.bytes)
      this.bytes = grown
    }
    this.bytes[this.length++] = value
  }
}

/** Decodes one block into `out`; returns the block's CRC as computed. */
function readBlock(reader: BitReader, blockSizeMax: number, out: Output, tt: Uint32Array): number {
  const expectedCrc = reader.bits(32) >>> 0
  if (reader.bit()) throw new Bzip2Error('Randomised blocks (bzip2 0.9.0) are not read.')
  const origPtr = reader.bits(24)

  // The symbols in use: sixteen ranges of sixteen bytes.
  const seqToUnseq: number[] = []
  const used = reader.bits(16)
  for (let i = 0; i < 16; i += 1)
    if (used & (0x8000 >> i)) {
      const bits = reader.bits(16)
      for (let j = 0; j < 16; j += 1) if (bits & (0x8000 >> j)) seqToUnseq.push(i * 16 + j)
    }
  if (!seqToUnseq.length) throw new Bzip2Error('A block uses no symbols.')
  const alphaSize = seqToUnseq.length + 2

  const groups = reader.bits(3)
  if (groups < 2 || groups > MAX_GROUPS) throw new Bzip2Error(`A block has ${groups} Huffman tables.`)
  const selectorCount = reader.bits(15)
  if (selectorCount < 1) throw new Bzip2Error('A block has no selectors.')
  const order = Array.from({ length: groups }, (_, i) => i)
  const selectors = new Uint8Array(selectorCount)
  for (let i = 0; i < selectorCount; i += 1) {
    let j = 0
    while (reader.bit()) {
      j += 1
      if (j >= groups) throw new Bzip2Error('A selector names no table.')
    }
    const value = order[j]
    order.splice(j, 1)
    order.unshift(value)
    selectors[i] = value
  }

  const tables: HuffmanTable[] = []
  for (let t = 0; t < groups; t += 1) {
    const lengths = new Uint8Array(alphaSize)
    let length = reader.bits(5)
    for (let symbol = 0; symbol < alphaSize; symbol += 1) {
      for (;;) {
        if (length < 1 || length > MAX_CODE_LENGTH) throw new Bzip2Error('A code length is out of range.')
        if (!reader.bit()) break
        length += reader.bit() ? -1 : 1
      }
      lengths[symbol] = length
    }
    tables.push(huffmanTable(lengths, alphaSize))
  }

  // Huffman, then move-to-front and the RUNA / RUNB run lengths, into tt's low bytes.
  const endOfBlock = alphaSize - 1
  const mtf = Uint8Array.from({ length: seqToUnseq.length }, (_, i) => i)
  const counts = new Int32Array(256)
  let blockLength = 0
  let group = -1
  let groupLeft = 0
  const next = () => {
    if (groupLeft === 0) {
      group += 1
      if (group >= selectorCount) throw new Bzip2Error('A block runs past its selectors.')
      groupLeft = GROUP_SIZE
    }
    groupLeft -= 1
    return decodeSymbol(reader, tables[selectors[group]])
  }
  let symbol = next()
  for (;;) {
    if (symbol === endOfBlock) break
    if (symbol === RUNA || symbol === RUNB) {
      let run = 0
      let weight = 1
      while (symbol === RUNA || symbol === RUNB) {
        run += (symbol === RUNA ? 1 : 2) * weight
        weight *= 2
        if (run > blockSizeMax) throw new Bzip2Error('A run is longer than the block.')
        symbol = next()
      }
      const value = seqToUnseq[mtf[0]]
      if (blockLength + run > blockSizeMax) throw new Bzip2Error('A block is longer than its header allows.')
      counts[value] += run
      tt.fill(value, blockLength, blockLength + run)
      blockLength += run
      continue
    }
    const index = symbol - 1
    if (index >= mtf.length) throw new Bzip2Error('A symbol is out of range.')
    const moved = mtf[index]
    for (let k = index; k > 0; k -= 1) mtf[k] = mtf[k - 1]
    mtf[0] = moved
    const value = seqToUnseq[moved]
    if (blockLength >= blockSizeMax) throw new Bzip2Error('A block is longer than its header allows.')
    counts[value] += 1
    tt[blockLength++] = value
    symbol = next()
  }
  if (origPtr >= blockLength) throw new Bzip2Error('The block start is outside the block.')

  // Inverse Burrows–Wheeler: link each position to the next in tt's high bits.
  const start = new Int32Array(256)
  for (let i = 0, sum = 0; i < 256; i += 1) {
    start[i] = sum
    sum += counts[i]
  }
  for (let i = 0; i < blockLength; i += 1) {
    const value = tt[i] & 0xff
    tt[start[value]] |= i << 8
    start[value] += 1
  }

  // Walk the links and undo the first run-length step (four equal bytes, then a count).
  let crc = 0xffffffff
  const emit = (value: number) => {
    crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ value) & 0xff]) >>> 0
    out.push(value)
  }
  let position = tt[origPtr] >>> 8
  let last = -1
  let repeats = 0
  for (let i = 0; i < blockLength; i += 1) {
    const entry = tt[position]
    const value = entry & 0xff
    position = entry >>> 8
    if (repeats === 4) {
      for (let k = 0; k < value; k += 1) emit(last)
      repeats = 0
      last = -1
      continue
    }
    if (value === last) repeats += 1
    else {
      repeats = 1
      last = value
    }
    emit(value)
  }
  const blockCrc = ~crc >>> 0
  if (blockCrc !== expectedCrc) throw new Bzip2Error('A block fails its CRC check.')
  return blockCrc
}

const BLOCK_MAGIC = [0x314159, 0x265359]
const END_MAGIC = [0x177245, 0x385090]

/**
 * Decodes bzip2 data: one stream, or several written one after another. `sizeHint` (the size the
 * data says it unpacks to, when known) saves growing the output.
 */
export function bunzip2(input: Uint8Array, sizeHint = input.length * 6): Uint8Array {
  const reader = new BitReader(input)
  const out = new Output(sizeHint)
  let streams = 0
  while (reader.remaining >= 4) {
    if (reader.bits(8) !== 0x42 || reader.bits(8) !== 0x5a || reader.bits(8) !== 0x68) {
      if (streams) break // Padding after the last stream.
      throw new Bzip2Error('The data does not start with a bzip2 header.')
    }
    const level = reader.bits(8) - 0x30
    if (level < 1 || level > 9) throw new Bzip2Error('The bzip2 block size is out of range.')
    const blockSizeMax = level * 100000
    const tt = new Uint32Array(blockSizeMax)
    let combined = 0
    for (;;) {
      const high = reader.bits(24)
      const low = reader.bits(24)
      if (high === BLOCK_MAGIC[0] && low === BLOCK_MAGIC[1]) {
        const blockCrc = readBlock(reader, blockSizeMax, out, tt)
        combined = (((combined << 1) | (combined >>> 31)) ^ blockCrc) >>> 0
      } else if (high === END_MAGIC[0] && low === END_MAGIC[1]) {
        if (reader.bits(32) >>> 0 !== combined) throw new Bzip2Error('The stream fails its CRC check.')
        break
      } else throw new Bzip2Error('A block header is missing.')
    }
    reader.align()
    streams += 1
  }
  if (!streams) throw new Bzip2Error('The data holds no bzip2 stream.')
  return out.bytes.subarray(0, out.length)
}
