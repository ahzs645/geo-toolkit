/**
 * Finds room for the labels of a map at one scale, each clear of those before it, the way a map does when it draws
 * them. For labels that are to stay where they are, such as annotation. Works in the plane of `text-box`.
 */
import type { Position } from 'geojson'
import type { MapSymbolAnchor } from './layers/symbol.js'
import { boxAround, boxAt, boxRing, type TextAlign, type TextRaise, type TurnedBox } from './text-box.js'

type Size = { width: number; height: number }
export type TextToPlace = Size &
  (
    | {
        /** A point, with the sides or corners of the label that may lie next to it, the best first. */
        at: Position
        anchors: readonly MapSymbolAnchor[]
        /** Room between the point and the label. */
        clear?: number
        /** Degrees counter-clockwise. */
        angle?: number
      }
    | {
        /** A line that the label runs along, read from left to right. */
        line: Position[]
        /** Where the middle of the label is, as a share of the line's length. */
        share?: number
        /** How far over the line the middle of the letters is. */
        over?: number
      }
  )
export type PlacedText = {
  box: TurnedBox
  /** For a label on a bent line: the line under its letters. */
  path?: Position[]
  align: TextAlign
  /** False where there was no room. The place is then the first choice. */
  placed: boolean
}
type Bounds = [west: number, south: number, east: number, north: number]
const boundsOf = (points: Position[]): Bounds => {
  const { center, width, height } = boxAround(points)
  return [center[0] - width / 2, center[1] - height / 2, center[0] + width / 2, center[1] + height / 2]
}
const meet = (a: Bounds, b: Bounds) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]

/** What is taken already, by the squares of a grid, so that a label is only held against its neighbours. */
function takenBounds(cell: number) {
  const squares = new Map<string, Bounds[]>()
  const each = (b: Bounds, visit: (key: string) => boolean | void) => {
    for (let x = Math.floor(b[0] / cell); x <= Math.floor(b[2] / cell); x++)
      for (let y = Math.floor(b[1] / cell); y <= Math.floor(b[3] / cell); y++) if (visit(x + '/' + y)) return true
    return false
  }
  return {
    free: (b: Bounds) => !each(b, (key) => squares.get(key)?.some((other) => meet(b, other))),
    take: (b: Bounds) =>
      each(b, (key) => {
        const list = squares.get(key)
        if (list) list.push(b)
        else squares.set(key, [b])
      }),
  }
}

const sides = (anchor: MapSymbolAnchor): [TextAlign, TextRaise] => [
  anchor.includes('left') ? 'left' : anchor.includes('right') ? 'right' : 'center',
  anchor.startsWith('top') ? 'top' : anchor.startsWith('bottom') ? 'bottom' : 'center',
]
type Place = Omit<PlacedText, 'placed'> & { bounds: Bounds[] }
function beside(at: Position, anchor: MapSymbolAnchor, { width, height }: Size, clear: number, angle: number): Place {
  const [align, raise] = sides(anchor)
  // To a corner it is as far as to a side.
  const far = align !== 'center' && raise !== 'center' ? clear * Math.SQRT1_2 : clear
  const x = align === 'left' ? far : align === 'right' ? -far : 0
  const y = raise === 'top' ? -far : raise === 'bottom' ? far : 0
  const box = boxAt([at[0] + x, at[1] + y], { width, height, angle }, align, raise)
  return { box, align, bounds: [boundsOf(boxRing(box))] }
}

/** The part of a line between two lengths from its start. */
function between(line: Position[], from: number, to: number): Position[] {
  const out: Position[] = []
  let gone = 0
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]]
    const long = Math.hypot(b[0] - a[0], b[1] - a[1])
    const at = (length: number): Position => {
      const share = (length - gone) / long
      return [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]
    }
    if (long > 0 && gone + long > from && gone < to) {
      if (!out.length) out.push(at(Math.max(from, gone)))
      out.push(at(Math.min(to, gone + long)))
    }
    gone += long
  }
  return out
}
/** The line moved over to its left, in the plane; `offsetLine` is for longitude and latitude. */
const movedOver = (line: Position[], by: number): Position[] =>
  line.map((p, i) => {
    const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]]
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [p[0] - ((b[1] - a[1]) / long) * by, p[1] + ((b[0] - a[0]) / long) * by]
  })
/** Turns of the line under a label past which its letters would lie over each other. */
const sharpest = 45
function along(line: Position[], share: number, over: number, { width, height }: Size): Place | null {
  const lengths = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i][0], p[1] - line[i][1]))
  const long = lengths.reduce((sum, one) => sum + one, 0)
  if (long < width) return null
  const middle = Math.min(Math.max(long * share, width / 2), long - width / 2)
  let part = between(line, middle - width / 2, middle + width / 2)
  if (part.length < 2) return null
  const [first, last] = [part[0], part.at(-1)!]
  if (last[0] < first[0] || (last[0] === first[0] && last[1] < first[1])) part = part.reverse()
  const turns = part.slice(1).map((p, i) => (Math.atan2(p[1] - part[i][1], p[0] - part[i][0]) * 180) / Math.PI)
  const bent = Math.max(0, ...turns.slice(1).map((turn, i) => Math.abs(((turn - turns[i] + 540) % 360) - 180)))
  if (bent > sharpest) return null
  const [a, b] = [part[0], part.at(-1)!]
  const angle = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI
  const centred = movedOver(part, over)
  const flat = boxAround(centred, angle)
  const straight = flat.height < height * 0.05
  // The middle of a letter is about a third of its size over the line it stands on; a line of text is 1.2 sizes high.
  const path = straight ? undefined : movedOver(part, over - height * 0.3)
  const box = straight ? { ...flat, width, height } : { ...flat, width: flat.width, height: flat.height + height }
  const pieces = Math.max(1, Math.ceil(width / height))
  const bounds = Array.from({ length: pieces }, (_, i): Bounds => {
    const [from, to] = [(i * width) / pieces, ((i + 1) * width) / pieces]
    const ends = between(centred, from, to)
    const [w, s, e, n] = boundsOf(ends.length ? ends : centred)
    const half = height / 2
    return [Math.min(w, e - half), s - half, Math.max(e, w + half), n + half]
  })
  return { box, ...(path && { path }), align: 'center', bounds }
}

/** Places each text in turn. One for which there is no room, or whose line is too short or too bent, is not `placed`. */
export function placeTexts(
  texts: readonly TextToPlace[],
  { margin = 0 }: { margin?: number } = {},
): (PlacedText | null)[] {
  const usual = texts.map((t) => t.width).filter((w) => w > 0).sort((a, b) => a - b)[texts.length >> 1] // prettier-ignore
  const taken = takenBounds(usual || 1)
  const wider = ([w, s, e, n]: Bounds): Bounds => [w - margin, s - margin, e + margin, n + margin]
  return texts.map((text) => {
    const places =
      'line' in text
        ? [along(text.line, text.share ?? 0.5, text.over ?? 0, text)]
        : text.anchors.map((anchor) => beside(text.at, anchor, text, text.clear ?? 0, text.angle ?? 0))
    const known = places.filter((place) => !!place)
    const free = known.find((place) => place.bounds.every((b) => taken.free(wider(b))))
    free?.bounds.forEach(taken.take)
    let place = free ?? known[0]
    if (!place && 'line' in text) {
      const middle = text.line[text.line.length >> 1]
      if (middle) place = beside(middle, 'center', text, 0, 0)
    }
    if (!place) return null
    const { box, path, align } = place
    return { box, ...(path && { path }), align, placed: !!free }
  })
}
