import { pointsPer, type PageUnit } from './page.js'

/* Placing elements on a page: boxes in points from its top left corner. */

export interface PlacedBox {
  x: number
  y: number
  width: number
  height: number
}
export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'
/** The boxes with one edge or middle where that of `to` is: the first of them, unless another is given. */
export function alignBoxes<B extends PlacedBox>(boxes: readonly B[], how: Alignment, to: PlacedBox = boxes[0]): B[] {
  const share = { left: 0, top: 0, center: 0.5, middle: 0.5, right: 1, bottom: 1 }[how]
  const across = how === 'left' || how === 'center' || how === 'right'
  return boxes.map((box) =>
    across
      ? { ...box, x: to.x + (to.width - box.width) * share }
      : { ...box, y: to.y + (to.height - box.height) * share },
  )
}
/**
 * The boxes evenly spread between the outermost two, with the same gap between edges or the same distance between
 * centres. Boxes too large for gaps are laid edge to edge from the first.
 */
export function distributeBoxes<B extends PlacedBox>(
  boxes: readonly B[],
  axis: 'x' | 'y',
  between: 'edges' | 'centers' = 'edges',
): B[] {
  if (boxes.length < 3) return [...boxes]
  const size = axis === 'x' ? 'width' : 'height'
  const middle = (box: B) => box[axis] + box[size] / 2
  const order = boxes
    .map((box, i) => ({ box, i }))
    .sort((a, b) => (between === 'edges' ? a.box[axis] - b.box[axis] : middle(a.box) - middle(b.box)))
  const [first, last] = [order[0].box, order.at(-1)!.box]
  const out = [...boxes]
  if (between === 'centers') {
    const step = (middle(last) - middle(first)) / (boxes.length - 1)
    order.forEach(({ box, i }, at) => (out[i] = { ...box, [axis]: middle(first) + step * at - box[size] / 2 }))
    return out
  }
  const end = Math.max(...boxes.map((box) => box[axis] + box[size]))
  const gap = Math.max(0, (end - first[axis] - boxes.reduce((sum, box) => sum + box[size], 0)) / (boxes.length - 1))
  let at = first[axis]
  for (const { box, i } of order) {
    out[i] = { ...box, [axis]: at }
    at += box[size] + gap
  }
  return out
}
/** The smallest box round others. */
export function boxAround(boxes: readonly PlacedBox[]): PlacedBox {
  const [x, y] = [Math.min(...boxes.map((b) => b.x)), Math.min(...boxes.map((b) => b.y))]
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  }
}

/** What an edge can snap to: places across the page and down it. */
export interface SnapLines {
  x: readonly number[]
  y: readonly number[]
}
/** The edges and middles of boxes, for others to snap to. */
export const linesOf = (boxes: readonly PlacedBox[]): SnapLines => ({
  x: boxes.flatMap((b) => [b.x, b.x + b.width / 2, b.x + b.width]),
  y: boxes.flatMap((b) => [b.y, b.y + b.height / 2, b.y + b.height]),
})
/** How far to move so that the nearest of `places` lies on a line, if one is within reach, and which line that is. */
export function snapTo(places: readonly number[], lines: readonly number[], within: number) {
  let best: { by: number; at: number } | undefined
  for (const at of lines)
    for (const place of places)
      if (Math.abs(at - place) <= within && (!best || Math.abs(at - place) < Math.abs(best.by)))
        best = { by: at - place, at }
  return best
}

export type GuidePlacement = 'edge' | 'center' | 'even'
/** Where guides go along a side of the page: a margin in from both ends, in the middle, or `count` evenly spread. */
export function guidePlaces(
  length: number,
  placement: GuidePlacement,
  { margin = 0, count = 1 }: { margin?: number; count?: number } = {},
): number[] {
  if (placement === 'center') return [length / 2]
  if (placement === 'edge') return margin * 2 < length ? [margin, length - margin] : []
  return Array.from({ length: count }, (_, i) => (length * (i + 1)) / (count + 1))
}

export interface RulerTick {
  /** In points. */
  at: number
  /** Of the ruler's width, 0 to 1. */
  tall: number
  label?: string
}
/** The ticks of a ruler for so many points of a page, when a point is `scale` pixels on the screen. */
export function rulerTicks(length: number, unit: PageUnit, scale: number, from = 0): RulerTick[] {
  const one = pointsPer[unit]
  // The labels need some 36 pixels each, and the smallest ticks 4.
  const steps =
    unit === 'in' ? [0.125, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 500] : [1, 5, 10, 20, 50, 100, 200, 500, 1000, 5000]
  const label = steps.find((step) => step * one * scale >= 36 && step >= (unit === 'in' ? 1 : 10)) ?? steps.at(-1)!
  const parts = (unit === 'in' ? [16, 8, 4, 2, 1] : [10, 5, 2, 1]).find((n) => (label / n) * one * scale >= 4) ?? 1
  const step = label / parts
  const ticks: RulerTick[] = []
  for (let i = Math.max(0, Math.ceil(from / one / step - 1e-6)); i * step * one <= length + 1e-6; i++) {
    const whole = i % parts === 0
    const half = parts % 2 === 0 && i % (parts / 2) === 0
    ticks.push({ at: i * step * one, tall: whole ? 1 : half ? 0.6 : 0.35, ...(whole ? { label: String(Number((i * step).toFixed(3))) } : {}) }) // prettier-ignore
  }
  return ticks
}
