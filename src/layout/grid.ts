import type { CoordinateSystem } from '../coordinate-systems.js'
import { frameRing, frameView, type FrameShape, type PageCamera } from './camera.js'
import type { Mark, Point } from './marks.js'
import { lineMarks, lineLength, type LinePlace, type TextStyle } from './text-marks.js'

/* Graticules and measured grids over a map frame. */

export type GridPart = 'lines' | 'ticks' | 'labels' | 'corners' | 'interior' | 'crosses'
export interface GridOptions {
  shape?: FrameShape
  /** The system that a measured grid counts in. A graticule, of longitude and latitude, has none. */
  system?: Pick<CoordinateSystem, 'toLngLat' | 'fromLngLat'>
  /** Between lines, across and up, in degrees or the system's units. Left out, it follows the scale. */
  interval?: readonly [x: number, y: number]
  parts?: readonly GridPart[]
  color?: string
  lineWidth?: number
  size?: number
  /** Letters of corner and interior labels, when they have their own size. */
  cornerSize?: number
  interiorSize?: number
  /** The rest of how labels are written: their font, and their colour where it is not that of the lines. */
  text?: TextStyle
  /** The labels at the sides are turned to read upwards. */
  vertical?: boolean
}
const seconds = [1, 2, 5, 10, 15, 20, 30].map((s) => s / 3600)
const minutes = [1, 2, 5, 10, 15, 20, 30].map((m) => m / 60)
const degreeSteps = [...seconds, ...minutes, 1, 2, 5, 10, 15, 20, 30, 45, 90]
/** An interval that puts at most some six lines over a span: round degrees, minutes and seconds, or 1, 2 and 5 × 10ⁿ. */
export function gridInterval(span: number, degrees: boolean): number {
  const least = span / 6
  if (degrees) return degreeSteps.find((step) => step >= least * (1 - 1e-9)) ?? 90
  const power = 10 ** Math.floor(Math.log10(least))
  return [1, 2, 5, 10].find((step) => step * power >= least * (1 - 1e-9))! * power
}
/** Degrees as 122°30'W: minutes and seconds only where there are some. */
export function degreesText(value: number, axis: 'x' | 'y'): string {
  const turned = axis === 'x' ? ((((value + 180) % 360) + 360) % 360) - 180 : value
  const total = Math.round(Math.abs(turned) * 3600)
  const [d, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
  const two = (n: number) => String(n).padStart(2, '0')
  const letter = !total || (axis === 'x' && total === 648_000) ? '' : axis === 'x' ? (turned < 0 ? 'W' : 'E') : turned < 0 ? 'S' : 'N' // prettier-ignore
  return `${d}°${m || s ? two(m) + "'" : ''}${s ? two(s) + '"' : ''}${letter}`
}

type Side = 'top' | 'right' | 'bottom' | 'left'
/** The lines of a grid with what is written round it. Labels stand outside the frame. */
export function gridMarks(
  camera: PageCamera,
  frame: { width: number; height: number },
  {
    shape = 'rectangle',
    system,
    interval,
    parts = ['lines', 'ticks', 'labels'],
    color = '#000000',
    lineWidth = 0.5,
    size = 7,
    cornerSize = size,
    interiorSize = size,
    text: written,
    vertical = false,
  }: GridOptions = {},
): { marks: Mark[]; interval: [x: number, y: number] } {
  const { width, height } = frame
  const view = frameView(camera, frame)
  const has = (part: GridPart) => parts.includes(part)
  const toGrid = (p: Point): readonly number[] => {
    const at = view.toLngLat(p)
    return system ? system.fromLngLat(at[0], at[1]) : at
  }
  const toPage = (x: number, y: number): Point => {
    const at = system ? system.toLngLat(x, y) : [x, y]
    // A graticule goes on past 180 degrees with its frame.
    const lng = system ? at[0] + 360 * Math.round((camera.lng - at[0]) / 360) : at[0]
    return view.toPage([lng, Math.min(89, Math.max(-89, at[1]))])
  }
  const inside = ([x, y]: Point) =>
    shape === 'rectangle'
      ? x >= 0 && x <= width && y >= 0 && y <= height
      : ((x - width / 2) / (width / 2)) ** 2 + ((y - height / 2) / (height / 2)) ** 2 <= 1
  // The values that the frame covers, from its edge and its inside. The corners of a round one are cut off below.
  const seen: (readonly number[])[] = []
  for (let i = 0; i <= 32; i++) for (let j = 0; j <= 32; j++) seen.push(toGrid([(width * i) / 32, (height * j) / 32]))
  const good = seen.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
  if (!good.length) return { marks: [], interval: [0, 0] }
  const range = (axis: 0 | 1) => [Math.min(...good.map((p) => p[axis])), Math.max(...good.map((p) => p[axis]))] as const
  const ranges = [range(0), range(1)] as const
  const auto = gridInterval(Math.max(...ranges.map(([low, high]) => high - low)) || 1, !system)
  const steps: [number, number] = interval ? [interval[0], interval[1]] : [auto, auto]
  const values = (axis: 0 | 1) => {
    const [low, high] = ranges[axis]
    const step = steps[axis]
    // More than this is a black page and a slow one.
    if (!(step > 0) || (high - low) / step > 400) return []
    const first = Math.ceil(low / step - 1e-9)
    return Array.from({ length: Math.max(0, Math.floor(high / step + 1e-9) - first + 1) }, (_, i) => (first + i) * step)
  }
  const label = (value: number, axis: 0 | 1) =>
    system
      ? Number(value.toFixed(Math.abs(steps[axis]) < 1 ? 2 : 0)).toLocaleString('en-US')
      : degreesText(value, axis ? 'y' : 'x')
  const side = ([x, y]: Point): Side => {
    if (shape === 'rectangle') {
      const to: [number, Side][] = [[y, 'top'], [width - x, 'right'], [height - y, 'bottom'], [x, 'left']] // prettier-ignore
      return to.reduce((a, b) => (b[0] < a[0] ? b : a))[1]
    }
    const [dx, dy] = [(x - width / 2) / width ** 2, (y - height / 2) / height ** 2]
    return Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'top' : 'bottom'
  }
  const lettersOf = (size: number): TextStyle => ({ color, ...written, size })
  const marks: Mark[] = []
  const ink = { stroke: color, strokeWidth: lineWidth }
  const tick = has('ticks') ? 4 : 0
  const write = (text: string, [x, y]: Point, at: Side, letters: number, away: number) => {
    const up = vertical && (at === 'left' || at === 'right')
    const put = (place: LinePlace) => marks.push(...lineMarks(text, place, lettersOf(letters)))
    if (up) put({ x: at === 'left' ? x - away : x + away + letters * 0.75, y, align: 'center', turn: -90 })
    else if (at === 'top') put({ x, y: y - away, align: 'center' })
    else if (at === 'bottom') put({ x, y: y + away + letters * 0.75, align: 'center' })
    else put({ x: at === 'left' ? x - away : x + away, y: y + letters * 0.36, align: at === 'left' ? 'right' : 'left' })
  }
  // Corner labels run inwards from their corner. The label of a line beside one is left out rather than written over it.
  const corners = (has('corners') ? (shape === 'rectangle' ? frameRing(frame, shape) : frameRing(frame, shape).slice(0, 1)) : []).flatMap((p) => {
    const at = toGrid(p)
    if (!Number.isFinite(at[0]) || !Number.isFinite(at[1])) return []
    const sides: [axis: 0 | 1, side: Side][] = [[0, p[1] < height / 2 ? 'top' : 'bottom']]
    if (shape === 'rectangle') sides.push([1, p[0] < width / 2 ? 'left' : 'right'])
    return sides.map(([axis, side]) => {
      const text = system ? Math.round(at[axis]).toLocaleString('en-US') : degreesText(at[axis], axis ? 'y' : 'x')
      const long = axis === 0 || vertical ? lineLength(text, lettersOf(cornerSize)) : 0
      const inwards = shape !== 'rectangle' ? 0 : p[axis] < (axis ? height : width) / 2 ? 1 : -1
      const middle: Point = axis ? [p[0], p[1] + (inwards * long) / 2] : [p[0] + (inwards * long) / 2, p[1]]
      return { text, side, middle, axis, half: Math.max(long, cornerSize) / 2 }
    })
  }) // prettier-ignore
  const free = (text: string, p: Point, at: Side) =>
    corners.every(({ side, middle, axis, half }) => {
      const own = axis === 0 || vertical ? lineLength(text, lettersOf(size)) / 2 : size / 2
      return side !== at || Math.abs(middle[axis] - p[axis]) > half + own + 2
    })
  for (const axis of [0, 1] as const) {
    const [low, high] = ranges[axis ? 0 : 1]
    const samples = 96
    for (const value of values(axis)) {
      const at = (t: number) => {
        const along = low + (high - low) * t
        return axis ? toPage(along, value) : toPage(value, along)
      }
      /** Where the line crosses the frame's edge between a place inside it and one outside. */
      const crossing = (within: number, without: number): Point => {
        for (let i = 0; i < 40; i++) {
          const middle = (within + without) / 2
          if (inside(at(middle))) within = middle
          else without = middle
        }
        return at(within)
      }
      const pieces: Point[][] = []
      const ends: { p: Point; next: Point }[] = []
      let open: Point[] | undefined
      for (let i = 0; i <= samples; i++) {
        const p = at(i / samples)
        const now = inside(p)
        if (now && !open) {
          pieces.push((open = []))
          if (i) {
            const cut = crossing(i / samples, (i - 1) / samples)
            open.push(cut)
            ends.push({ p: cut, next: p })
          }
        }
        if (now) open!.push(p)
        else if (open) {
          const cut = crossing((i - 1) / samples, i / samples)
          ends.push({ p: cut, next: open.at(-1)! })
          open.push(cut)
          open = undefined
        }
      }
      // The first and last samples lie on the edge itself, to a rounding error.
      const near = 1e-3 * Math.max(width, height)
      for (const [end, next] of [
        [0, 1],
        [samples, samples - 1],
      ]) {
        const p = at(end / samples)
        if (inside(p) && shape === 'rectangle' && Math.min(p[0], p[1], width - p[0], height - p[1]) < near)
          ends.push({ p, next: at(next / samples) })
      }
      const lines = pieces.filter((piece) => piece.length > 1)
      if (has('lines')) for (const points of lines) marks.push({ type: 'path', points, ...ink })
      for (const { p } of ends) {
        const where = side(p)
        const across = where === 'top' || where === 'bottom'
        // Lines up the page are named above and below it, and the others at its sides.
        if (across !== (axis === 0)) continue
        const out = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] }[where]
        if (tick) marks.push({ type: 'path', points: [p, [p[0] + out[0] * tick, p[1] + out[1] * tick]], ...ink })
        if (has('labels') && free(label(value, axis), p, where)) write(label(value, axis), p, where, size, tick + 2)
      }
      if (has('interior')) {
        // Halfway between two crossings, so that no label stands on another line or its label.
        const others = values(axis ? 0 : 1)
        const step = steps[axis ? 0 : 1]
        const between = (others.length ? [others[0] - step, ...others] : [])
          .map((v) => (v + step / 2 - low) / (high - low))
          .filter((t) => t > 0 && t < 1)
        const places = [1 / 3, 2 / 3].map((share) =>
          between.length ? between.reduce((a, b) => (Math.abs(b - share) < Math.abs(a - share) ? b : a)) : 1 / 2,
        )
        for (const t of new Set(places)) {
          const p = at(t)
          const text = label(value, axis)
          const wide = lineLength(text, lettersOf(interiorSize)) + 3
          if (!inside([p[0] - wide / 2, p[1]]) || !inside([p[0] + wide / 2, p[1]])) continue
          marks.push(
            { type: 'rect', x: p[0] - wide / 2, y: p[1] - interiorSize * 0.6, width: wide, height: interiorSize * 1.2, fill: '#ffffff', opacity: 0.8 },
            ...lineMarks(text, { x: p[0], y: p[1] + interiorSize * 0.36, align: 'center' }, lettersOf(interiorSize)),
          ) // prettier-ignore
        }
      }
    }
  }
  if (has('crosses'))
    for (const x of values(0))
      for (const y of values(1)) {
        const [px, py] = toPage(x, y)
        if (!inside([px, py])) continue
        marks.push(
          { type: 'path', points: [[px - 4, py], [px + 4, py]], ...ink },
          { type: 'path', points: [[px, py - 4], [px, py + 4]], ...ink },
        ) // prettier-ignore
      }
  for (const { text, side, middle } of corners) write(text, middle, side, cornerSize, tick + 2)
  return { marks, interval: steps }
}
