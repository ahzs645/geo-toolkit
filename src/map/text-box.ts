/**
 * Where text lies on a map that it keeps its place and size on: turned boxes, and letters along a line. All of it is
 * plane geometry, with x to the right and y up, in any unit; `toPlane` and `fromPlane` are the map's own plane.
 */
import type { Position } from 'geojson'

const radius = 6378137
const rad = Math.PI / 180
/** Web Mercator metres. A metre on the ground is `1 / cos(latitude)` of them. */
export const toPlane = ([lng, lat]: Position): Position => [
  radius * lng * rad,
  radius * Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2)),
]
export const fromPlane = ([x, y]: Position): Position => [
  x / radius / rad,
  (2 * Math.atan(Math.exp(y / radius)) - Math.PI / 2) / rad,
]
/** How many plane metres a metre on the ground is at a latitude. */
export const planeStretch = (lat: number) => 1 / Math.cos(lat * rad)

export type TextAlign = 'left' | 'center' | 'right'
export type TextRaise = 'top' | 'center' | 'bottom'
/** A turned box: its middle, its sizes along and across its text, and the degrees counter-clockwise it is turned by. */
export type TurnedBox = { center: Position; width: number; height: number; angle: number }

const shares = { left: -0.5, center: 0, right: 0.5, top: 0.5, bottom: -0.5 }
/** A place in a box, by the shares of its width and height from its middle. */
const inBox = ({ center: [x, y], width, height, angle }: TurnedBox, along: number, up: number): Position => {
  const [cos, sin] = [Math.cos(angle * rad), Math.sin(angle * rad)]
  const [a, b] = [along * width, up * height]
  return [x + a * cos - b * sin, y + a * sin + b * cos]
}
/** The point of a box that its text is lined up with. */
export const boxAnchor = (box: TurnedBox, align: TextAlign, raise: TextRaise) =>
  inBox(box, shares[align], shares[raise])
/** The box of a text of this size, lined up with a point. */
export function boxAt(
  at: Position,
  { width, height, angle }: Omit<TurnedBox, 'center'>,
  align: TextAlign,
  raise: TextRaise,
): TurnedBox {
  const box = { center: at, width, height, angle }
  const [x, y] = boxAnchor(box, align, raise)
  return { ...box, center: [2 * at[0] - x, 2 * at[1] - y] }
}
/** The closed ring of a box, clockwise from its top left corner. */
export const boxRing = (box: TurnedBox): Position[] =>
  [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5], [-0.5, 0.5]].map(([along, up]) => inBox(box, along, up)) // prettier-ignore
/**
 * The box that a ring of four corners is. Which side is its foot can't be told from the ring, so it is the one that lies
 * nearest to `angle`. Null for any other ring.
 */
export function boxOf(ring: Position[], angle = 0): TurnedBox | null {
  if (ring.length !== 5) return null
  const sides = [0, 1, 2, 3].map((i) => {
    const [a, b] = [ring[i], ring[i + 1]]
    return { turn: Math.atan2(b[1] - a[1], b[0] - a[0]) / rad, long: Math.hypot(b[0] - a[0], b[1] - a[1]) }
  })
  if (!sides.every((side) => side.long > 0)) return null
  const off = (turn: number) => Math.abs(((((turn - angle) % 360) + 540) % 360) - 180)
  const foot = sides.reduce((best, side, i) => (off(side.turn) < off(sides[best].turn) ? i : best), 0)
  const corners = ring.slice(0, 4)
  const mean = (k: number) => corners.reduce((sum, p) => sum + p[k], 0) / 4
  return {
    center: [mean(0), mean(1)],
    width: (sides[foot].long + sides[(foot + 2) % 4].long) / 2,
    height: (sides[(foot + 1) % 4].long + sides[(foot + 3) % 4].long) / 2,
    angle: sides[foot].turn,
  }
}

/** One letter with the middle of its foot, and the way it leans. */
export type PlacedLetter = { text: string; at: Position; angle: number }
/**
 * The letters of a text along the lines it stands on. With as many lines as words each word gets its own; otherwise the
 * whole text follows the lines as one. What is longer than its line goes on straight ahead.
 */
export function lettersAlong(text: string, lines: Position[][], widthOf: (letter: string) => number): PlacedLetter[] {
  const words = text.trim().split(/\s+/)
  const usable = lines.filter((line) => line.length > 1)
  if (!usable.length) return []
  const parts: [string, Position[]][] =
    usable.length === words.length
      ? words.map((word, i) => [word, usable[i]])
      : [[words.join(' '), usable.length > 1 ? usable.flat() : usable[0]]]
  return parts.flatMap(([word, line]) => {
    const steps = line.slice(1).flatMap((to, i) => {
      const [from, long] = [line[i], Math.hypot(to[0] - line[i][0], to[1] - line[i][1])]
      return long > 0 ? [{ from, to, long }] : []
    })
    if (!steps.length) return []
    let [step, before, gone] = [0, 0, 0]
    return [...word].flatMap((letter): PlacedLetter[] => {
      const wide = widthOf(letter)
      const middle = gone + wide / 2
      gone += wide
      while (step < steps.length - 1 && middle > before + steps[step].long) before += steps[step++].long
      const { from, to, long } = steps[step]
      const share = (middle - before) / long
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]]
      return letter.trim()
        ? [{ text: letter, at: [from[0] + dx * share, from[1] + dy * share], angle: Math.atan2(dy, dx) / rad }]
        : []
    })
  })
}
/** The smallest box turned by `angle` that holds all the points. */
export function boxAround(points: Position[], angle = 0): TurnedBox {
  const [cos, sin] = [Math.cos(angle * rad), Math.sin(angle * rad)]
  let [left, right, foot, top] = [Infinity, -Infinity, Infinity, -Infinity]
  for (const [x, y] of points) {
    const [a, b] = [x * cos + y * sin, y * cos - x * sin]
    left = Math.min(left, a)
    right = Math.max(right, a)
    foot = Math.min(foot, b)
    top = Math.max(top, b)
  }
  const [a, b] = [(left + right) / 2, (foot + top) / 2]
  return { center: [a * cos - b * sin, a * sin + b * cos], width: right - left, height: top - foot, angle }
}
