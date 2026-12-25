/**
 * One band of 8-bit cells from a JPEG 2000 codestream (ITU T.800), which is what a raster's block holds: any number of
 * tiles, layers, resolutions and precincts, with either wavelet. What a block has no use for is refused: several
 * components, regions of interest, packed packet headers, changes of progression, and the rarer code-block styles.
 */
import { DamagedGeodatabase } from './bytes.js'
import type { Picture } from './jpeg.js'
import { CodeBlockReader } from './jpeg2000-blocks.js'

const damaged = () => new DamagedGeodatabase('A JPEG 2000 block is damaged.')
const unread = (what: string) => new DamagedGeodatabase(`A JPEG 2000 block has ${what}, which cannot be read here.`)
const up = (value: number, size: number) => Math.ceil(value / size)

type Style = {
  progression: number
  layers: number
  levels: number
  /** The most a code-block is wide and high, as powers of 2. */
  block: [number, number]
  segmentation: boolean
  exact: boolean
  /** Sizes of the precincts of each resolution, as powers of 2. */
  precincts: [number, number][]
  /** Markers between packets, and after their headers. */
  starts: boolean
  ends: boolean
}
type Steps = { kind: number; guard: number; steps: { exponent: number; mantissa: number }[] }

/** Numbers that rise from the root of a tree to its leaves, sent a little at a time. */
class TagTree {
  private levels: { width: number; low: Int32Array; done: Uint8Array }[] = []
  constructor(width: number, height: number) {
    for (;;) {
      this.levels.push({ width, low: new Int32Array(width * height), done: new Uint8Array(width * height) })
      if (width * height <= 1) break
      ;[width, height] = [Math.ceil(width / 2), Math.ceil(height / 2)]
    }
  }
  /** Reads until the leaf's number is known or is at least `limit`; gives it, or null in the second case. */
  read(x: number, y: number, limit: number, bit: () => number): number | null {
    let least = 0
    for (let k = this.levels.length - 1; k >= 0; k--) {
      const { width, low, done } = this.levels[k]
      const at = (y >> k) * width + (x >> k)
      if (low[at] < least) low[at] = least
      while (!done[at] && low[at] < limit)
        if (bit()) done[at] = 1
        else low[at]++
      least = low[at]
      if (!done[at]) return null
    }
    return least
  }
}

type CodeBlock = {
  x0: number
  y0: number
  x1: number
  y1: number
  /** Its place among the blocks of its precinct. */
  column: number
  row: number
  included: boolean
  empty: number
  passes: number
  length: number
  parts: Uint8Array[]
}
type Band = { kind: number; x0: number; y0: number; x1: number; y1: number; planes: number; step: number }
type Part = { blocks: CodeBlock[]; inclusion: TagTree; empty: TagTree }
type Precinct = { parts: Part[]; x: number; y: number }
type Resolution = { x0: number; y0: number; x1: number; y1: number; bands: Band[]; precincts: Precinct[] }

/** The wavelet's steps back, on numbers whose even places hold the smooth half, with their ends mirrored. */
function lift(x: Float64Array, length: number, first: number, less: (neighbours: number) => number) {
  for (let i = first; i < length; i += 2)
    x[i] -= less((i ? x[i - 1] : x[1]) + (i + 1 < length ? x[i + 1] : x[length - 2]))
}
/** `odd` is 1 where the first place belongs to the detailed half. */
function join(x: Float64Array, length: number, odd: number, exact: boolean) {
  if (length === 1) {
    if (odd) x[0] /= 2
    return
  }
  const [smooth, fine] = [odd, 1 - odd]
  if (exact) {
    lift(x, length, smooth, (sum) => Math.floor((sum + 2) / 4))
    lift(x, length, fine, (sum) => -Math.floor(sum / 2))
    return
  }
  const scale = 1.230174104914001
  for (let i = smooth; i < length; i += 2) x[i] *= scale
  for (let i = fine; i < length; i += 2) x[i] /= scale
  lift(x, length, smooth, (sum) => 0.443506852043971 * sum)
  lift(x, length, fine, (sum) => 0.882911075530934 * sum)
  lift(x, length, smooth, (sum) => -0.052980118572961 * sum)
  lift(x, length, fine, (sum) => -1.586134342059924 * sum)
}

export function decodeJpeg2000(data: Uint8Array): Picture {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const u16 = (at: number) => view.getUint16(at)
  const u32 = (at: number) => view.getUint32(at)
  if (data.length < 4 || u16(0) !== 0xff4f) throw damaged()
  let size: { x0: number; y0: number; x1: number; y1: number; tw: number; th: number; tx: number; ty: number } | null = null // prettier-ignore
  let [mainStyle, mainSteps]: [Style | null, Steps | null] = [null, null]
  const tiles = new Map<number, { style: Style; steps: Steps; parts: Uint8Array[] }>()
  let tile: { style: Style; steps: Steps; parts: Uint8Array[] } | null = null
  let end = 0

  const styleAt = (at: number): Style => {
    const flags = data[at]
    const levels = data[at + 5]
    const codes = data[at + 8]
    if (codes & ~0x20) throw unread('a code-block style of its own')
    return {
      progression: data[at + 1],
      layers: u16(at + 2),
      levels,
      block: [data[at + 6] + 2, data[at + 7] + 2],
      segmentation: !!(codes & 0x20),
      exact: data[at + 9] === 1,
      precincts: Array.from({ length: levels + 1 }, (_, r) =>
        flags & 1 ? [data[at + 10 + r] & 15, data[at + 10 + r] >> 4] : [15, 15],
      ),
      starts: !!(flags & 2),
      ends: !!(flags & 4),
    }
  }
  const stepsAt = (at: number, until: number): Steps => {
    const [kind, guard] = [data[at] & 31, data[at] >> 5]
    const steps: Steps['steps'] = []
    if (kind === 0) for (let i = at + 1; i < until; i++) steps.push({ exponent: data[i] >> 3, mantissa: 0 })
    else for (let i = at + 1; i + 1 < until; i += 2) steps.push({ exponent: u16(i) >> 11, mantissa: u16(i) & 0x7ff })
    return { kind, guard, steps }
  }

  for (let at = 2; at + 2 <= data.length; ) {
    const marker = u16(at)
    if (marker === 0xffd9) break
    if (marker === 0xff93) {
      if (!tile) throw damaged()
      const until = Math.min(end || data.length, data.length)
      tile.parts.push(data.subarray(at + 2, until))
      at = until
      tile = null
      continue
    }
    if (at + 4 > data.length) throw damaged()
    const until = at + 2 + u16(at + 2)
    const body = at + 4
    if (marker < 0xff00 || until > data.length) throw damaged()
    if (marker === 0xff51) {
      if (u16(body + 34) !== 1) throw unread('several components')
      if (data[body + 36] !== 7 || data[body + 37] !== 1 || data[body + 38] !== 1) throw unread('cells that are not plain 8-bit numbers') // prettier-ignore
      size = { x1: u32(body + 2), y1: u32(body + 6), x0: u32(body + 10), y0: u32(body + 14), tw: u32(body + 18), th: u32(body + 22), tx: u32(body + 26), ty: u32(body + 30) } // prettier-ignore
    } else if (marker === 0xff52) {
      const style = styleAt(body)
      if (tile) tile.style = style
      else mainStyle = style
    } else if (marker === 0xff5c) {
      const steps = stepsAt(body, until)
      if (tile) tile.steps = steps
      else mainSteps = steps
    } else if (marker === 0xff90) {
      if (!mainStyle || !mainSteps) throw damaged()
      const [index, length] = [u16(body), u32(body + 2)]
      end = length && at + length
      tile = tiles.get(index) ?? { style: mainStyle, steps: mainSteps, parts: [] }
      tiles.set(index, tile)
    } else if (marker === 0xff5f) throw unread('changes of progression')
    else if (marker === 0xff5e) throw unread('a region of interest')
    else if (marker === 0xff60 || marker === 0xff61) throw unread('packed packet headers')
    at = until
  }
  if (!size || !tiles.size) throw damaged()
  const [width, height] = [size.x1 - size.x0, size.y1 - size.y0]
  if (!(width > 0 && height > 0 && width * height <= 1 << 26)) throw damaged()
  const values = new Uint8ClampedArray(width * height)
  const across = up(size.x1 - size.tx, size.tw)
  for (const [index, { style, steps, parts }] of tiles) {
    const [column, row] = [index % across, Math.floor(index / across)]
    const box = {
      x0: Math.max(size.tx + column * size.tw, size.x0),
      y0: Math.max(size.ty + row * size.th, size.y0),
      x1: Math.min(size.tx + (column + 1) * size.tw, size.x1),
      y1: Math.min(size.ty + (row + 1) * size.th, size.y1),
    }
    const wide = box.x1 - box.x0
    const cells = readTile(box, style, steps, parts)
    for (let i = 0; i < cells.length; i++)
      // Adding a half and cutting rounds to the nearest whole number, as 8-bit cells need.
      values[(box.y0 - size.y0 + Math.floor(i / wide)) * width + box.x0 - size.x0 + (i % wide)] = Math.floor(cells[i] + 128.5) // prettier-ignore
  }
  return { width, height, values }
}

type Box = { x0: number; y0: number; x1: number; y1: number }
/** The resolutions of a tile, the smallest first, down to its code-blocks. */
function planned(box: Box, style: Style, { kind, guard, steps }: Steps): Resolution[] {
  const { levels } = style
  return Array.from({ length: levels + 1 }, (_, r): Resolution => {
    const scale = 2 ** (levels - r)
    const [x0, y0, x1, y1] = [up(box.x0, scale), up(box.y0, scale), up(box.x1, scale), up(box.y1, scale)]
    const [px, py] = style.precincts[r]
    const depth = r ? levels - r + 1 : levels
    const bands = (r ? [1, 2, 3] : [0]).map((band): Band => {
      // 1 is detailed across, 2 down, 3 both ways.
      const [ox, oy] = [(band & 1) * 2 ** (depth - 1), (band >> 1) * 2 ** (depth - 1)]
      const place = (value: number, off: number) => up(value - off, 2 ** depth)
      const { exponent, mantissa } = kind === 1 ? { ...steps[0], exponent: steps[0].exponent - (r ? r - 1 : 0) } : (steps[r ? 3 * (r - 1) + band : 0] ?? steps[0]) // prettier-ignore
      const range = 8 + (band === 3 ? 2 : band ? 1 : 0)
      return {
        kind: band,
        x0: place(box.x0, ox),
        y0: place(box.y0, oy),
        x1: place(box.x1, ox),
        y1: place(box.y1, oy),
        planes: guard + exponent - 1,
        step: style.exact ? 1 : 2 ** (range - exponent) * (1 + mantissa / 2048),
      }
    })
    // Precincts are laid over the resolution; each has its part in every band, half as wide where there are three.
    const less = r ? 1 : 0
    const [bw, bh] = [Math.min(style.block[0], px - less), Math.min(style.block[1], py - less)]
    const precincts: Precinct[] = []
    if (x1 > x0 && y1 > y0)
      for (let j = Math.floor(y0 / 2 ** py); j < up(y1, 2 ** py); j++)
        for (let i = Math.floor(x0 / 2 ** px); i < up(x1, 2 ** px); i++) {
          const [w, h] = [2 ** (px - less), 2 ** (py - less)]
          const parts = bands.map((band): Part => {
            const [left, top] = [Math.max(band.x0, i * w), Math.max(band.y0, j * h)]
            const [right, bottom] = [Math.min(band.x1, (i + 1) * w), Math.min(band.y1, (j + 1) * h)]
            const blocks: CodeBlock[] = []
            const [c0, r0] = [Math.floor(left / 2 ** bw), Math.floor(top / 2 ** bh)]
            const [columns, rows] = right > left && bottom > top ? [up(right, 2 ** bw) - c0, up(bottom, 2 ** bh) - r0] : [0, 0] // prettier-ignore
            for (let row = 0; row < rows; row++)
              for (let column = 0; column < columns; column++)
                blocks.push({
                  x0: Math.max(left, (c0 + column) * 2 ** bw),
                  y0: Math.max(top, (r0 + row) * 2 ** bh),
                  x1: Math.min(right, (c0 + column + 1) * 2 ** bw),
                  y1: Math.min(bottom, (r0 + row + 1) * 2 ** bh),
                  column,
                  row,
                  included: false,
                  empty: 0,
                  passes: 0,
                  length: 3,
                  parts: [],
                })
            return { blocks, inclusion: new TagTree(columns, rows), empty: new TagTree(columns, rows) }
          })
          precincts.push({ parts, x: Math.max(box.x0, i * 2 ** px * scale), y: Math.max(box.y0, j * 2 ** py * scale) })
        }
    return { x0, y0, x1, y1, bands, precincts }
  })
}

/** Packets in the order they are sent: layer by layer, resolution by resolution, or place by place. */
function packets(resolutions: Resolution[], { progression, layers }: Style) {
  const all = resolutions.flatMap(({ precincts }, r) =>
    precincts.flatMap((precinct, p) => Array.from({ length: layers }, (_, l) => ({ precinct, r, p, l }))),
  )
  type Packet = (typeof all)[number]
  const orders: ((k: Packet) => number[])[] = [
    ({ l, r, p }) => [l, r, p],
    ({ l, r, p }) => [r, l, p],
    ({ l, r, p, precinct: { x, y } }) => [r, y, x, p, l],
    ({ l, r, p, precinct: { x, y } }) => [y, x, r, p, l],
    ({ l, r, p, precinct: { x, y } }) => [y, x, r, p, l],
  ]
  const order = orders[progression]
  if (!order) throw damaged()
  return all.sort((a, b) => {
    const [m, n] = [order(a), order(b)]
    const at = m.findIndex((v, i) => v !== n[i])
    return at < 0 ? 0 : m[at] - n[at]
  })
}

function readTile(box: Box, style: Style, steps: Steps, parts: Uint8Array[]): Float64Array {
  const resolutions = planned(box, style, steps)
  const data = parts.length === 1 ? parts[0] : new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  if (parts.length > 1) parts.reduce((at, part) => (data.set(part, at), at + part.length), 0)
  let at = 0
  for (const { precinct, l } of packets(resolutions, style)) {
    // A stream cut short is still a picture, only a coarser one.
    if (at >= data.length) break
    at = readPacket(data, at, precinct, l, style)
  }
  let smooth: Float64Array = new Float64Array(0)
  resolutions.forEach((resolution, r) => {
    const [width, height] = [resolution.x1 - resolution.x0, resolution.y1 - resolution.y0]
    const bands = resolution.bands.map((band, b) => fillBand(band, resolution.precincts.map((p) => p.parts[b]), style)) // prettier-ignore
    if (!r) {
      smooth = bands[0]
      return
    }
    const out = new Float64Array(width * height)
    const before = resolutions[r - 1]
    // Every other row and column is from the smooth half; which, depends on where the tile starts.
    const lay = (cells: Float64Array, from: Box, right: number, down: number) => {
      const wide = from.x1 - from.x0
      for (let y = from.y0; y < from.y1; y++)
        for (let x = from.x0; x < from.x1; x++)
          out[(2 * y + down - resolution.y0) * width + 2 * x + right - resolution.x0] =
            cells[(y - from.y0) * wide + x - from.x0]
    }
    lay(smooth, before, 0, 0)
    bands.forEach((cells, b) => lay(cells, resolution.bands[b], (b + 1) & 1, (b + 1) >> 1))
    const line = new Float64Array(Math.max(width, height))
    for (let y = 0; y < height; y++) {
      const row = out.subarray(y * width, (y + 1) * width)
      if (width) join(row, width, resolution.x0 & 1, style.exact)
    }
    for (let x = 0; x < width; x++) {
      for (let y = 0; y < height; y++) line[y] = out[y * width + x]
      if (height) join(line, height, resolution.y0 & 1, style.exact)
      for (let y = 0; y < height; y++) out[y * width + x] = line[y]
    }
    smooth = out
  })
  return smooth
}

function readPacket(data: Uint8Array, at: number, { parts }: Precinct, layer: number, style: Style): number {
  if (style.starts && data[at] === 0xff && data[at + 1] === 0x91) at += 6
  let [held, have] = [0, 0]
  const bit = () => {
    if (!have) {
      // After a byte of ones the next has a bit less, so that no marker appears by chance.
      have = held === 0xff ? 7 : 8
      held = data[at++] ?? 0
    }
    return (held >> --have) & 1
  }
  const bits = (count: number) => {
    let value = 0
    for (let i = 0; i < count; i++) value = value * 2 + bit()
    return value
  }
  const sent: { block: CodeBlock; length: number }[] = []
  if (bit())
    for (const { blocks, inclusion, empty } of parts)
      for (const block of blocks) {
        const { column, row } = block
        if (block.included ? !bit() : inclusion.read(column, row, layer + 1, bit) === null) continue
        if (!block.included) {
          block.included = true
          let limit = 1
          let found: number | null
          while ((found = empty.read(column, row, limit, bit)) === null) if (++limit > 64) throw damaged()
          block.empty = found
        }
        let passes = 1
        if (bit()) passes = 2 + bit()
        if (passes === 3) passes += bits(2)
        if (passes === 6) passes += bits(5)
        if (passes === 37) passes += bits(7)
        while (bit()) block.length++
        sent.push({ block, length: bits(block.length + Math.floor(Math.log2(passes))) })
        block.passes += passes
      }
  if (held === 0xff && !have) at++
  if (style.ends && data[at] === 0xff && data[at + 1] === 0x92) at += 2
  for (const { block, length } of sent) {
    block.parts.push(data.subarray(at, at + length))
    at += length
  }
  return at
}

function fillBand(band: Band, parts: Part[], style: Style): Float64Array {
  const wide = band.x1 - band.x0
  const out = new Float64Array(Math.max(0, wide) * Math.max(0, band.y1 - band.y0))
  for (const { blocks } of parts)
    for (const block of blocks) {
      if (!block.passes) continue
      const reader = new CodeBlockReader(block.x1 - block.x0, block.y1 - block.y0, band.kind)
      const cells = reader.read(block.parts, block.passes, band.planes - block.empty, style.segmentation)
      const width = block.x1 - block.x0
      for (let i = 0; i < cells.length; i++)
        out[(block.y0 - band.y0 + Math.floor(i / width)) * wide + block.x0 - band.x0 + (i % width)] = style.exact ? Math.trunc(cells[i]) : cells[i] * band.step // prettier-ignore
    }
  return out
}
