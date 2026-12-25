/** The code-blocks of JPEG 2000: numbers sent a bit plane at a time through an arithmetic coder (ITU T.800, C and D). */
import { DamagedGeodatabase } from './bytes.js'

/** For each state of the coder: the chance of the less likely bit, the state after it, after the likely one, and whether they swap. */
const STATES = [
  [0x5601, 1, 1, 1], [0x3401, 6, 2, 0], [0x1801, 9, 3, 0], [0x0ac1, 12, 4, 0], [0x0521, 29, 5, 0], [0x0221, 33, 38, 0],
  [0x5601, 6, 7, 1], [0x5401, 14, 8, 0], [0x4801, 14, 9, 0], [0x3801, 14, 10, 0], [0x3001, 17, 11, 0], [0x2401, 18, 12, 0],
  [0x1c01, 20, 13, 0], [0x1601, 21, 29, 0], [0x5601, 14, 15, 1], [0x5401, 14, 16, 0], [0x5101, 15, 17, 0], [0x4801, 16, 18, 0],
  [0x3801, 17, 19, 0], [0x3401, 18, 20, 0], [0x3001, 19, 21, 0], [0x2801, 19, 22, 0], [0x2401, 20, 23, 0], [0x2201, 21, 24, 0],
  [0x1c01, 22, 25, 0], [0x1801, 23, 26, 0], [0x1601, 24, 27, 0], [0x1401, 25, 28, 0], [0x1201, 26, 29, 0], [0x1101, 27, 30, 0],
  [0x0ac1, 28, 31, 0], [0x09c1, 29, 32, 0], [0x08a1, 30, 33, 0], [0x0521, 31, 34, 0], [0x0441, 32, 35, 0], [0x02a1, 33, 36, 0],
  [0x0221, 34, 37, 0], [0x0141, 35, 38, 0], [0x0111, 36, 39, 0], [0x0085, 37, 40, 0], [0x0049, 38, 41, 0], [0x0025, 39, 42, 0],
  [0x0015, 40, 43, 0], [0x0009, 41, 44, 0], [0x0005, 42, 45, 0], [0x0001, 43, 45, 0], [0x5601, 46, 46, 0],
] // prettier-ignore
const CHANCE = Int32Array.from(STATES, (s) => s[0])
const UNLIKELY = Uint8Array.from(STATES, (s) => s[1])
const LIKELY = Uint8Array.from(STATES, (s) => s[2])
const SWAPS = Uint8Array.from(STATES, (s) => s[3])

/** Contexts 0 to 8 are for a number's first bit by its neighbours, 9 to 13 for its sign, 14 to 16 for its later bits. */
const RUN = 17
const EVEN = 18

/** By the neighbours that are not 0 yet: beside, above and below, and at the corners. */
function firstContext(kind: number, beside: number, above: number, corners: number): number {
  if (kind === 3) {
    const straight = beside + above
    if (corners >= 3) return 8
    if (corners === 2) return straight ? 7 : 6
    if (corners === 1) return 3 + Math.min(straight, 2)
    return Math.min(straight, 2)
  }
  if (kind === 1) [beside, above] = [above, beside]
  if (beside === 2) return 8
  if (beside === 1) return above ? 7 : corners ? 6 : 5
  if (above) return 2 + above
  return Math.min(corners, 2)
}
const FIRST = [0, 1, 2, 3].map((kind) => Uint8Array.from({ length: 45 }, (_, i) => firstContext(kind, Math.floor(i / 15), Math.floor(i / 5) % 3, i % 5))) // prettier-ignore

export class CodeBlockReader {
  private stride: number
  /** With a rim of one cell, so that every cell has eight neighbours: 0, or the sign of a number that is not 0. */
  private sign: Int8Array
  private size: Float64Array
  /** The plane in which a number got its first bit or was last passed, and whether it has had a later one. */
  private passed: Int8Array
  private refined: Uint8Array

  private data = new Uint8Array(0)
  private at = 0
  private code = 0
  private range = 0
  private count = 0
  private state = new Uint8Array(19)
  private likely = new Uint8Array(19)

  constructor(
    private width: number,
    private height: number,
    private kind: number,
  ) {
    this.stride = width + 2
    const all = this.stride * (height + 2)
    this.sign = new Int8Array(all)
    this.size = new Float64Array(all)
    this.passed = new Int8Array(all).fill(-1)
    this.refined = new Uint8Array(all)
    this.state[0] = 4
    this.state[RUN] = 3
    this.state[EVEN] = 46
  }

  private byte() {
    const [now, next] = [this.data[this.at], this.data[this.at + 1]]
    if (now === 0xff && next > 0x8f) {
      this.code += 0xff00
      this.count = 8
    } else if (now === 0xff) {
      this.at++
      this.code += next << 9
      this.count = 7
    } else {
      this.at++
      this.code += next << 8
      this.count = 8
    }
  }
  private begin(parts: Uint8Array[]) {
    const length = parts.reduce((sum, part) => sum + part.length, 0)
    // Ends in a marker, past which the coder is given ones.
    this.data = new Uint8Array(length + 2).fill(0xff)
    parts.reduce((at, part) => (this.data.set(part, at), at + part.length), 0)
    this.code = this.data[0] << 16
    this.byte()
    this.code <<= 7
    this.count -= 7
    this.range = 0x8000
  }
  private bit(context: number): number {
    const state = this.state[context]
    const chance = CHANCE[state]
    let bit = this.likely[context]
    this.range -= chance
    const low = this.code >>> 16 < chance
    if (!low) {
      this.code -= chance << 16
      if (this.range & 0x8000) return bit
    }
    // The shorter part of the range is the unlikely one, whichever side it is on.
    const unlikely = low !== this.range < chance
    if (low) this.range = chance
    if (unlikely) {
      bit = 1 - bit
      if (SWAPS[state]) this.likely[context] = bit
      this.state[context] = UNLIKELY[state]
    } else this.state[context] = LIKELY[state]
    do {
      if (!this.count) this.byte()
      this.range <<= 1
      this.code <<= 1
      this.count--
    } while (!(this.range & 0x8000))
    return bit
  }

  /** The numbers, as their sign times their size, in the middle of what the bits that were sent leave open. */
  read(parts: Uint8Array[], passes: number, planes: number, segmentation: boolean): Float64Array {
    if (planes < 1 || planes > 40) throw new DamagedGeodatabase('A JPEG 2000 block is damaged.')
    this.begin(parts)
    let plane = planes - 1
    for (let pass = 2; passes > 0 && plane >= 0; passes--) {
      if (pass === 0) this.spread(plane)
      else if (pass === 1) this.refine(plane)
      else {
        this.clean(plane)
        if (segmentation) for (let i = 0; i < 4; i++) this.bit(EVEN)
      }
      if (++pass > 2) {
        pass = 0
        plane--
      }
    }
    const { width, height, stride } = this
    const out = new Float64Array(width * height)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const at = (y + 1) * stride + x + 1
        out[y * width + x] = this.sign[at] * this.size[at]
      }
    return out
  }

  /** Cells are visited in strips four rows high, column by column. */
  private *strips() {
    for (let top = 0; top < this.height; top += 4)
      for (let x = 0; x < this.width; x++)
        yield { at: (top + 1) * this.stride + x + 1, rows: Math.min(4, this.height - top) }
  }
  private around(at: number): number {
    const { sign, stride: s } = this
    const on = (i: number) => (sign[i] ? 1 : 0)
    return (on(at - 1) + on(at + 1)) * 15 + (on(at - s) + on(at + s)) * 5 + on(at - s - 1) + on(at - s + 1) + on(at + s - 1) + on(at + s + 1) // prettier-ignore
  }
  private begins(at: number, plane: number) {
    const { sign, stride } = this
    const across = Math.sign(sign[at - 1] + sign[at + 1])
    const down = Math.sign(sign[at - stride] + sign[at + stride])
    const side = across || down
    const context = across ? 12 + across * down : down ? 10 : 9
    sign[at] = this.bit(context) ^ (side < 0 ? 1 : 0) ? -1 : 1
    this.size[at] = 1.5 * 2 ** plane
  }
  private spread(plane: number) {
    const first = FIRST[this.kind]
    for (const { at: top, rows } of this.strips())
      for (let r = 0, at = top; r < rows; r++, at += this.stride) {
        if (this.sign[at]) continue
        const near = this.around(at)
        if (!near) continue
        if (this.bit(first[near])) this.begins(at, plane)
        this.passed[at] = plane
      }
  }
  private refine(plane: number) {
    for (const { at: top, rows } of this.strips())
      for (let r = 0, at = top; r < rows; r++, at += this.stride) {
        if (!this.sign[at] || this.passed[at] === plane) continue
        const context = this.refined[at] ? 16 : this.around(at) ? 15 : 14
        this.size[at] += (this.bit(context) ? 0.5 : -0.5) * 2 ** plane
        this.refined[at] = 1
      }
  }
  private clean(plane: number) {
    const first = FIRST[this.kind]
    const { sign, passed, stride } = this
    for (const { at: top, rows } of this.strips()) {
      let from = 0
      let known = false
      // Four cells with nothing round them are sent as one bit while they stay 0.
      if (
        rows === 4 &&
        [0, 1, 2, 3].every(
          (r) => !sign[top + r * stride] && passed[top + r * stride] !== plane && !this.around(top + r * stride),
        )
      ) {
        // prettier-ignore
        if (!this.bit(RUN)) continue
        from = this.bit(EVEN) * 2
        from += this.bit(EVEN)
        known = true
      }
      for (let r = from; r < rows; r++) {
        const at = top + r * stride
        if (known || (!sign[at] && passed[at] !== plane)) {
          if (known || this.bit(first[this.around(at)])) this.begins(at, plane)
          known = false
        }
      }
    }
  }
}
