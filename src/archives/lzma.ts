/**
 * LZMA and LZMA2, unpacked into one buffer that is also the window matches are copied from. Unpacking goes on in steps,
 * so a caller can show progress, give way to the page or stop in between.
 */

const TOP = 0x1000000
const damaged = () => new Error('This archive is damaged.')

/* Where each group of chances begins in the one table of them. */
const STATES = 12
const IS_MATCH = 0
const IS_REP = IS_MATCH + (STATES << 4)
const IS_REP0 = IS_REP + STATES
const IS_REP1 = IS_REP0 + STATES
const IS_REP2 = IS_REP1 + STATES
const IS_REP0_LONG = IS_REP2 + STATES
const SLOT = IS_REP0_LONG + (STATES << 4)
const SPECIAL = SLOT + (4 << 6)
const ALIGN = SPECIAL + 115
const LENGTH = ALIGN + 16
const LENGTH_SIZE = 2 + (16 << 3) * 2 + 256
const REP_LENGTH = LENGTH + LENGTH_SIZE
const LITERAL = REP_LENGTH + LENGTH_SIZE

export type Unpacker = {
  /** Unpacks until at least `until` bytes are out, or the end. Gives how many are. */
  step(until: number): number
}

/** One LZMA decoder. LZMA2 sets its properties, state and input again as its chunks ask. */
function createLzma(input: Uint8Array, output: Uint8Array) {
  let inAt = 0
  let outAt = 0
  /** Matches may not reach further back than this: where the dictionary began. */
  let windowStart = 0
  let dictionary = 0xffffffff
  let lc = 0
  let posMask = 0
  let literalMask = 0
  let chances = new Uint16Array(LITERAL + 0x300)
  /** The range coder's range and code. In a typed array, as V8 boxes such large numbers in a closure's variables. */
  const coder = new Uint32Array(2)
  let state = 0
  let rep0 = 0
  let rep1 = 0
  let rep2 = 0
  let rep3 = 0
  /** What is left of a match that a step ended in. */
  let left = 0
  let ended = false

  function bit(at: number): 0 | 1 {
    const chance = chances[at]
    let range = coder[0]
    let code = coder[1]
    const bound = (range >>> 11) * chance
    let out: 0 | 1
    if (code < bound) {
      range = bound
      chances[at] = chance + ((2048 - chance) >> 5)
      out = 0
    } else {
      range -= bound
      code -= bound
      chances[at] = chance - (chance >> 5)
      out = 1
    }
    if (range < TOP) {
      range = (range << 8) >>> 0
      code = ((code << 8) | input[inAt++]) >>> 0
    }
    coder[0] = range
    coder[1] = code
    return out
  }
  /** What is left of a byte's eight bits, one after another: most of the work, so written out. */
  function literal(at: number, from: number) {
    let range = coder[0]
    let code = coder[1]
    let next = inAt
    let symbol = from
    while (symbol < 0x100) {
      const place = at + symbol
      const chance = chances[place]
      const bound = (range >>> 11) * chance
      if (code < bound) {
        range = bound
        chances[place] = chance + ((2048 - chance) >> 5)
        symbol <<= 1
      } else {
        range -= bound
        code -= bound
        chances[place] = chance - (chance >> 5)
        symbol = (symbol << 1) | 1
      }
      if (range < TOP) {
        range = (range << 8) >>> 0
        code = ((code << 8) | input[next++]) >>> 0
      }
    }
    coder[0] = range
    coder[1] = code
    inAt = next
    return symbol
  }
  function tree(at: number, bits: number) {
    let node = 1
    for (let i = 0; i < bits; i++) node = (node << 1) | bit(at + node)
    return node - (1 << bits)
  }
  function reverseTree(at: number, bits: number) {
    let node = 1
    let out = 0
    for (let i = 0; i < bits; i++) {
      const b = bit(at + node)
      node = (node << 1) | b
      out |= b << i
    }
    return out
  }
  function direct(bits: number) {
    let range = coder[0]
    let code = coder[1]
    let out = 0
    for (let i = 0; i < bits; i++) {
      range >>>= 1
      if (code >= range) {
        code -= range
        out = (out << 1) | 1
      } else out <<= 1
      if (range < TOP) {
        range = (range << 8) >>> 0
        code = ((code << 8) | input[inAt++]) >>> 0
      }
    }
    coder[0] = range
    coder[1] = code
    return out >>> 0
  }
  function length(at: number, posState: number) {
    if (!bit(at)) return 2 + tree(at + 2 + (posState << 3), 3)
    if (!bit(at + 1)) return 10 + tree(at + 2 + 128 + (posState << 3), 3)
    return 18 + tree(at + 2 + 256, 8)
  }
  function copy(end: number) {
    const from = rep0 + 1
    if (from > outAt - windowStart || rep0 >= dictionary) throw damaged()
    const stop = Math.min(end, outAt + left)
    left -= stop - outAt
    if (stop - outAt > 32 && from >= stop - outAt) {
      output.copyWithin(outAt, outAt - from, stop - from)
      outAt = stop
    } else while (outAt < stop) output[outAt] = output[outAt++ - from]
  }

  return {
    get at() {
      return outAt
    },
    get ended() {
      return ended
    },
    get read() {
      return inAt
    },
    setInput(at: number) {
      inAt = at
    },
    setProperties(byte: number, dictionarySize = 0xffffffff) {
      if (byte >= 225) throw damaged()
      lc = byte % 9
      const lp = Math.floor(byte / 9) % 5
      posMask = (1 << Math.floor(byte / 45)) - 1
      literalMask = (1 << lp) - 1
      dictionary = Math.max(dictionarySize, 4096)
      chances = new Uint16Array(LITERAL + (0x300 << (lc + lp)))
    },
    resetState() {
      chances.fill(1024)
      state = rep0 = rep1 = rep2 = rep3 = left = 0
    },
    resetDictionary() {
      windowStart = outAt
    },
    /** The five bytes every range coder begins with. */
    start() {
      if (input[inAt] !== 0) throw damaged()
      coder[0] = 0xffffffff
      coder[1] = ((input[inAt + 1] << 24) | (input[inAt + 2] << 16) | (input[inAt + 3] << 8) | input[inAt + 4]) >>> 0
      inAt += 5
    },
    /** Bytes stored as they are, in LZMA2. */
    store(count: number) {
      if (inAt + count > input.length || outAt + count > output.length) throw damaged()
      output.set(input.subarray(inAt, inAt + count), outAt)
      inAt += count
      outAt += count
    },
    run(end: number) {
      if (left) copy(end)
      while (outAt < end && !ended) {
        if (inAt > input.length) throw damaged()
        const place = outAt - windowStart
        const posState = place & posMask
        if (!bit(IS_MATCH + (state << 4) + posState)) {
          const before = place ? output[outAt - 1] : 0
          const at = LITERAL + 0x300 * (((place & literalMask) << lc) + (before >> (8 - lc)))
          let symbol = 1
          if (state >= 7) {
            let like = output[outAt - rep0 - 1]
            do {
              const wanted = (like >> 7) & 1
              like <<= 1
              const b = bit(at + ((1 + wanted) << 8) + symbol)
              symbol = (symbol << 1) | b
              if (wanted !== b) break
            } while (symbol < 0x100)
          }
          output[outAt++] = literal(at, symbol)
          state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6
          continue
        }
        if (bit(IS_REP + state)) {
          if (!place) throw damaged()
          if (!bit(IS_REP0 + state)) {
            if (!bit(IS_REP0_LONG + (state << 4) + posState)) {
              state = state < 7 ? 9 : 11
              left = 1
              copy(end)
              continue
            }
          } else {
            let distance = rep1
            if (bit(IS_REP1 + state)) {
              if (bit(IS_REP2 + state)) {
                distance = rep3
                rep3 = rep2
              } else distance = rep2
              rep2 = rep1
            }
            rep1 = rep0
            rep0 = distance
          }
          left = length(REP_LENGTH, posState)
          state = state < 7 ? 8 : 11
        } else {
          rep3 = rep2
          rep2 = rep1
          rep1 = rep0
          left = length(LENGTH, posState)
          state = state < 7 ? 7 : 10
          const slot = tree(SLOT + (Math.min(left - 2, 3) << 6), 6)
          if (slot < 4) rep0 = slot
          else {
            const bits = (slot >> 1) - 1
            const base = ((2 | (slot & 1)) << bits) >>> 0
            if (slot < 14) rep0 = base + reverseTree(SPECIAL + base - slot, bits)
            else rep0 = (base + ((direct(bits - 4) << 4) >>> 0) + reverseTree(ALIGN, 4)) >>> 0
          }
          if (rep0 === 0xffffffff) {
            left = 0
            ended = true
            break
          }
        }
        copy(end)
      }
    },
  }
}

export function lzma(properties: Uint8Array, input: Uint8Array, output: Uint8Array): Unpacker {
  if (properties.length < 5 || input.length < 5) throw damaged()
  const decoder = createLzma(input, output)
  const size = (properties[1] | (properties[2] << 8) | (properties[3] << 16) | (properties[4] << 24)) >>> 0
  decoder.setProperties(properties[0], size)
  decoder.resetState()
  decoder.start()
  return {
    step(until) {
      decoder.run(Math.min(until, output.length))
      if (decoder.ended && decoder.at < output.length) throw damaged()
      return decoder.at
    },
  }
}

export function lzma2(properties: Uint8Array, input: Uint8Array, output: Uint8Array): Unpacker {
  if (properties.length < 1 || properties[0] > 40) throw damaged()
  const bits = properties[0]
  const size = bits === 40 ? 0xffffffff : (2 | (bits & 1)) * 2 ** ((bits >> 1) + 11)
  const decoder = createLzma(input, output)
  /** Where the chunk being unpacked ends, in the output and in the input. */
  let chunkEnd = 0
  let nextInput = 0
  let needsDictionary = true
  let needsProperties = true
  function chunk() {
    const control = input[nextInput]
    if (control === undefined || control === 0) throw damaged()
    const outAt = decoder.at
    if (control === 1 || (needsDictionary ? false : control === 2)) {
      decoder.setInput(nextInput + 3)
      if (control === 1) decoder.resetDictionary()
      needsDictionary = false
      const count = ((input[nextInput + 1] << 8) | input[nextInput + 2]) + 1
      decoder.store(count)
      nextInput = decoder.read
      chunkEnd = outAt + count
      return
    }
    if (control < 0x80) throw damaged()
    const reset = (control >> 5) & 3
    if (needsDictionary && reset !== 3) throw damaged()
    chunkEnd = outAt + ((control & 0x1f) << 16) + (input[nextInput + 1] << 8) + input[nextInput + 2] + 1
    const packed = (input[nextInput + 3] << 8) + input[nextInput + 4] + 1
    if (chunkEnd > output.length) throw damaged()
    if (reset === 3) decoder.resetDictionary()
    needsDictionary = false
    if (reset >= 2) {
      decoder.setProperties(input[nextInput + 5], size)
      needsProperties = false
    } else if (needsProperties) throw damaged()
    if (reset) decoder.resetState()
    const at = nextInput + (reset >= 2 ? 6 : 5)
    if (at + packed > input.length) throw damaged()
    decoder.setInput(at)
    decoder.start()
    nextInput = at + packed
  }
  return {
    step(until) {
      const stop = Math.min(until, output.length)
      while (decoder.at < stop) {
        if (decoder.at === chunkEnd) chunk()
        decoder.run(Math.min(stop, chunkEnd))
        if (decoder.ended) throw damaged()
      }
      return decoder.at
    },
  }
}
