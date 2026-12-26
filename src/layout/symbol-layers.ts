import type { Mark, Point, Ring } from './marks.js'
import type { Box } from './surrounds.js'

/*
 * A symbol made of layers, as ArcGIS Pro makes one: strokes, fills and markers over each other, the first on top.
 * Everything is plain JSON and every length is in points. `symbolLayerMarks` draws a small patch of one for a list of
 * contents or a legend; `MapSymbolLayers` of `/map` draws features with it, from the same tiles and marks.
 */
/** What changes the shape of a feature before a layer is drawn. They are applied in order. */
export type SymbolEffect =
  /** A line beside the feature: to its left, or outside a polygon, where the number is over nought. */
  | { type: 'offset'; offset: number }
  /** Only a band of a fill along the inside of its edge. */
  | { type: 'donut'; width: number }
  /** A wider shape: this far beyond the polygon's or the line's edge. */
  | { type: 'buffer'; size: number }
  /** The shape moved on the page, with `y` upwards, as for a shadow. */
  | { type: 'move'; x: number; y: number }
export type LineCap = 'butt' | 'round' | 'square'
export type LineJoin = 'bevel' | 'round' | 'miter'
interface Common {
  /** 0 to 1. */
  opacity?: number
  /** Kept in the symbol, but not drawn. */
  off?: boolean
  effects?: readonly SymbolEffect[]
}
export type StrokeLayer = Common & {
  kind: 'stroke'
  color: string
  width: number
  cap?: LineCap
  join?: LineJoin
  /** Lengths of dash, gap, dash… */
  dash?: readonly number[]
}
export type FillLayer = Common & { kind: 'fill'; color: string }
/** Parallel lines. `angle` is anticlockwise from the horizontal, in degrees. */
export type HatchLayer = Common & {
  kind: 'hatch'
  color: string
  width: number
  angle: number
  separation: number
  /** Moves the lines across their own direction. */
  offset?: number
  dash?: readonly number[]
}
/** Where markers stand on a line or in an area. In a point symbol there is one, on the point. */
export type MarkerPlacement =
  | { at: 'along'; spacing: number; angled?: boolean }
  | { at: 'ends'; which: 'both' | 'begin' | 'end'; angled?: boolean }
  | { at: 'vertices'; angled?: boolean }
  /** Once, halfway along the line. */
  | { at: 'middle'; angled?: boolean }
  /** All over an area, in rows, or anywhere where `random` is set. `shifted` moves every second row by half a step. */
  | { at: 'fill'; stepX: number; stepY: number; shifted?: boolean; random?: boolean }
  /** Once, inside an area. */
  | { at: 'center' }
/** One shape of a marker, in shares of its size about its middle, with `y` downwards. */
export interface MarkerPiece {
  rings: readonly (readonly Point[])[]
  closed: boolean
  /** #rrggbb or #rrggbbaa, or `fill` for the marker's own. */
  fill?: string
  /** The same, or `outline` for the marker's own outline with its width. */
  stroke?: string
  /** A share of the size too. */
  width?: number
}
export type MarkerLayer = Common & {
  kind: 'marker'
  /** One of `MARKER_SHAPES`, or a name the host draws itself. */
  shape: string
  /** Shapes in place of `shape`, the lowest first. */
  parts?: readonly MarkerPiece[]
  size: number
  /** Null for none. */
  fill: string | null
  outline: string | null
  width: number
  /** Clockwise, in degrees. */
  rotation?: number
  /** From the place it marks, with `y` upwards. */
  dx?: number
  dy?: number
  placement?: MarkerPlacement
}
export type SymbolLayer = StrokeLayer | FillLayer | HatchLayer | MarkerLayer

const around = (count: number, radius: (i: number) => number, turn = 0): Point[] =>
  Array.from({ length: count }, (_, i): Point => {
    const angle = ((i / count) * 360 + turn - 90) * (Math.PI / 180)
    return [radius(i) * Math.cos(angle), radius(i) * Math.sin(angle)]
  })
const near = (points: readonly Point[]): Point[] =>
  points.map(([x, y]) => [Math.round(x * 1e4) / 1e4, Math.round(y * 1e4) / 1e4])
/** Outlines about the middle of a marker, one half of its size to each side, with y downwards. An arrow points right. */
export const MARKER_SHAPES: Readonly<Record<string, readonly Point[]>> = {
  circle: near(around(36, () => 0.5)),
  square: near([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]), // prettier-ignore
  diamond: near(around(4, () => 0.5)),
  triangle: near([[0, -0.5], [0.5, 0.5], [-0.5, 0.5]]), // prettier-ignore
  pentagon: near(around(5, () => 0.5)),
  hexagon: near(around(6, () => 0.5, 30)),
  star: near(around(10, (i) => (i % 2 ? 0.2 : 0.5))),
  cross: near([[-0.15, -0.5], [0.15, -0.5], [0.15, -0.15], [0.5, -0.15], [0.5, 0.15], [0.15, 0.15], [0.15, 0.5], [-0.15, 0.5], [-0.15, 0.15], [-0.5, 0.15], [-0.5, -0.15], [-0.15, -0.15]]), // prettier-ignore
  arrow: near([[0.5, 0], [-0.5, 0.42], [-0.22, 0], [-0.5, -0.42]]), // prettier-ignore
  arrowhead: near([[0.5, 0], [-0.5, 0.36], [-0.5, -0.36]]), // prettier-ignore
}

/** Draws a marker of the host's own about 0, 0, in points; nothing for one it doesn't know. */
export type DrawMarker = (layer: MarkerLayer) => readonly Mark[] | undefined
/** A marker layer about 0, 0: its shape turned and moved, as it stands on a point. */
export function markerMarks(layer: MarkerLayer, draw?: DrawMarker, turn = 0): Mark[] {
  const { size, fill, outline, width, opacity = 1, rotation = 0, dx = 0, dy = 0 } = layer
  const own = layer.parts ? pieces(layer) : draw?.(layer)
  const marks: readonly Mark[] =
    own ??
    [
      {
        type: 'path' as const,
        points: (MARKER_SHAPES[layer.shape] ?? MARKER_SHAPES.circle).map(([x, y]): Point => [x * size, y * size]),
        closed: true,
        ...(fill ? { fill, opacity } : {}),
        ...(outline && width > 0 ? { stroke: outline, strokeWidth: width, strokeOpacity: opacity } : {}),
      },
    ] // prettier-ignore
  // Its own turn is about its middle; a turn along a line takes the way it was moved with it.
  return turnMarks(turnMarks(marks, rotation), turn, dx, -dy)
}
function pieces({ parts = [], size, fill, outline, width, opacity = 1 }: MarkerLayer): Mark[] {
  const paint = (color: string | undefined, own: string, mine: string | null) => {
    const said = color === own ? mine : color
    return said ? { color: said.slice(0, 7), opacity: opacity * (said.length > 7 ? parseInt(said.slice(7), 16) / 255 : 1) } : null // prettier-ignore
  }
  return parts.map((part): Mark => {
    const [points, ...holes] = part.rings.map((ring) => ring.map(([x, y]): Point => [x * size, y * size]))
    const [inside, edge] = [paint(part.fill, 'fill', fill), paint(part.stroke, 'outline', outline)]
    const wide = part.stroke === 'outline' ? width : (part.width ?? 0) * size
    return {
      type: 'path', points: points ?? [], closed: part.closed, ...(holes.length ? { holes } : {}),
      ...(inside ? { fill: inside.color, opacity: inside.opacity } : {}),
      ...(edge && wide > 0 ? { stroke: edge.color, strokeWidth: wide, strokeOpacity: edge.opacity } : {}),
    } // prettier-ignore
  })
}
/** Marks turned clockwise about 0, 0 by so many degrees, after they were moved. */
export function turnMarks(marks: readonly Mark[], degrees: number, dx = 0, dy = 0): Mark[] {
  const angle = (degrees * Math.PI) / 180
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)]
  const at = ([x, y]: Point): Point => [(x + dx) * cos - (y + dy) * sin, (x + dx) * sin + (y + dy) * cos]
  return marks.map((mark) => {
    if (mark.type === 'path')
      return {
        ...mark,
        points: mark.points.map(at),
        ...(mark.holes ? { holes: mark.holes.map((hole) => hole.map(at)) } : {}),
        ...(mark.clip ? { clip: mark.clip.map(at) } : {}),
      }
    if (mark.type === 'rect' && degrees % 360) {
      const { x, y, width, height, ...paint } = mark
      const corners: Point[] = [[x, y], [x + width, y], [x + width, y + height], [x, y + height]] // prettier-ignore
      return { ...paint, type: 'path', closed: true, points: corners.map(at) }
    }
    const [x, y] = at([mark.x, mark.y])
    return mark.type === 'text' ? { ...mark, x, y, turn: (mark.turn ?? 0) + degrees } : { ...mark, x, y }
  })
}

/** What of a line lies in a box, if anything: `at` is a point on it, `way` its direction. */
function cutLine([px, py]: Point, [vx, vy]: Point, { width, height }: Box): [Point, Point] | undefined {
  let [from, to] = [-Infinity, Infinity]
  for (const [p, v, most] of [
    [px, vx, width],
    [py, vy, height],
  ] as const) {
    // prettier-ignore
    if (Math.abs(v) < 1e-9) {
      if (p < 0 || p > most) return
      continue
    }
    const [a, b] = [-p / v, (most - p) / v].sort((one, two) => one - two)
    from = Math.max(from, a)
    to = Math.min(to, b)
  }
  return from < to ? [[px + vx * from, py + vy * from], [px + vx * to, py + vy * to]] : undefined // prettier-ignore
}
/** The lines of a hatching near a box: for each a point on it, and the direction of all. */
function hatchLines({ angle, separation, offset = 0 }: HatchLayer, { width, height }: Box, margin = 0) {
  const turn = (angle * Math.PI) / 180
  const way: Point = [Math.cos(turn), -Math.sin(turn)]
  const across: Point = [Math.sin(turn), Math.cos(turn)]
  const reach = [0, width * across[0], height * across[1], width * across[0] + height * across[1]]
  const [low, high] = [Math.min(...reach) - margin, Math.max(...reach) + margin]
  const places: Point[] = []
  if (separation > 0)
    for (let i = Math.ceil((low - offset) / separation - 1e-9); i * separation + offset <= high + 1e-9; i++) {
      const d = i * separation + offset
      places.push([across[0] * d, across[1] * d])
    }
  return { way, places }
}
const hatchPaint = ({ color, width, opacity = 1 }: HatchLayer) => ({ type: 'path' as const, stroke: color, strokeWidth: width, strokeOpacity: opacity }) // prettier-ignore
/** The lines of a hatching that cross a box, cut at its edges. */
export function hatchMarks(layer: HatchLayer, box: Box): Mark[] {
  const { way, places } = hatchLines(layer, box)
  return places.flatMap((place) => {
    const points = cutLine(place, way, box)
    return points ? [{ ...hatchPaint(layer), points, ...(layer.dash?.length ? { dash: layer.dash } : {}) }] : []
  })
}

/** The numbers under one that look strewn, the same for the same place each time. */
const strewn = (i: number, j: number, salt: number) => {
  const n = Math.sin(i * 127.1 + j * 311.7 + salt * 74.7) * 43758.5453
  return n - Math.floor(n)
}
/** The places of the markers of a filled area, from the top left corner of a box that repeats after `columns` by `rows`. */
function fillPlaces(
  { stepX, stepY, shifted, random }: Extract<MarkerPlacement, { at: 'fill' }>,
  columns: number,
  rows: number,
) {
  return Array.from({ length: columns * rows }, (_, n): Point => {
    const [i, j] = [n % columns, Math.floor(n / columns)]
    if (random) return [(i + 0.1 + 0.8 * strewn(i, j, 1)) * stepX, (j + 0.1 + 0.8 * strewn(i, j, 2)) * stepY]
    return [((i + (shifted && j % 2 ? 1 : 0.5)) % columns) * stepX, (j + 0.5) * stepY]
  })
}
export interface SymbolTile extends Box {
  /** They may go over the edge, where they go on at the other side. */
  marks: Mark[]
}
/**
 * A piece of a hatching or a filling with markers that repeats without a seam, for a map's fill pattern.
 * `times` puts so many pieces beside and under each other into one.
 */
export function symbolTile(layer: HatchLayer | MarkerLayer, draw?: DrawMarker, times = 1): SymbolTile | undefined {
  if (layer.kind === 'marker') {
    if (layer.placement?.at !== 'fill') return
    const { stepX, stepY, random, shifted } = layer.placement
    if (!(stepX > 0 && stepY > 0)) return
    const [columns, rows] = (random ? [4, 4] : [1, shifted ? 2 : 1]).map((n) => n * times)
    const one = markerMarks(layer, draw)
    const [width, height] = [columns * stepX, rows * stepY]
    const marks = fillPlaces(layer.placement, columns, rows).flatMap(([x, y]) =>
      [-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => turnMarks(one, 0, x + i * width, y + j * height))),
    )
    return { width, height, marks }
  }
  const { separation, angle } = layer
  if (!(separation > 0)) return
  const turn = ((((angle % 180) + 180) % 180) * Math.PI) / 180
  const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))]
  // Lines nearly along a side meet their own ends only after a long way, so those lie along it.
  const [flat, upright] = [sin < 0.03, cos < 0.03]
  const width = (flat || upright ? separation : separation / sin) * times
  const height = (flat || upright ? separation : separation / cos) * times
  const box = { width, height }
  const straight = flat || upright
  const { way, places } = hatchLines(
    { ...layer, angle: flat ? 0 : upright ? 90 : angle, offset: (layer.offset ?? 0) + (straight ? separation / 2 : 0) },
    box,
    layer.width,
  )
  // Past the tile at both ends, so that the ends of a wide line do not show in its corners.
  const past = 2 * (width + height)
  const marks = places.map(([x, y]): Mark => ({ ...hatchPaint(layer), points: [[x - way[0] * past, y - way[1] * past], [x + way[0] * past, y + way[1] * past]] })) // prettier-ignore
  return { ...box, marks }
}

/** What the effects come to: a shape moved and grown, and how wide a band of it is left. */
export function effectSums(effects: readonly SymbolEffect[] = []) {
  const sums: { grow: number; x: number; y: number; band?: number } = { grow: 0, x: 0, y: 0 }
  for (const effect of effects)
    if (effect.type === 'offset') sums.grow += effect.offset
    else if (effect.type === 'buffer') sums.grow += effect.size
    else if (effect.type === 'donut') sums.band = effect.width
    else {
      sums.x += effect.x
      sums.y += effect.y
    }
  return sums
}
const ringOf = (x: number, y: number, width: number, height: number): Ring => [[x, y], [x + width, y], [x + width, y + height], [x, y + height]] // prettier-ignore
/**
 * A patch of a symbol in its box: a marker in the middle, a line across, or a rectangle. Sizes are true but for what
 * would leave the box: markers get smaller, and a band is at most a third of the height, so that it stays one.
 */
export function symbolLayerMarks(
  box: Box,
  geometry: 'point' | 'line' | 'polygon',
  layers: readonly SymbolLayer[],
  draw?: DrawMarker,
): Mark[] {
  const { width, height } = box
  const middle: Point = [width / 2, height / 2]
  const large = Math.max(0, ...layers.map((l) => (l.kind === 'marker' && !l.off ? l.size + Math.max(Math.abs(l.dx ?? 0), Math.abs(l.dy ?? 0)) * 2 : 0))) // prettier-ignore
  const fit = geometry === 'point' && large > height * 1.4 ? (height * 1.4) / large : 1
  return [...layers].reverse().flatMap((layer): Mark[] => {
    if (layer.off) return []
    const { opacity = 1 } = layer
    const { grow, x, y, band } = effectSums(layer.effects)
    if (layer.kind === 'marker') {
      const { placement, size } = layer
      const turned = (at: Point, turn = 0) => turnMarks(markerMarks(layer, draw, turn), 0, at[0] + x, at[1] - y)
      if (geometry === 'point') {
        const own = { ...layer, size: size * fit, width: layer.width * Math.max(fit, 0.5), dx: (layer.dx ?? 0) * fit, dy: (layer.dy ?? 0) * fit } // prettier-ignore
        return turnMarks(markerMarks(own, draw), 0, middle[0] + x * fit, middle[1] - y * fit)
      }
      if (geometry === 'line') {
        const line = middle[1] - grow
        if (placement?.at === 'ends' || placement?.at === 'vertices') {
          const both = placement.at === 'vertices' || placement.which === 'both'
          return [
            ...(both || (placement.at === 'ends' && placement.which === 'begin') ? turned([size / 2, line]) : []),
            ...(both || (placement.at === 'ends' && placement.which === 'end') ? turned([width - size / 2, line]) : []),
          ]
        }
        const spacing = placement?.at === 'along' ? Math.max(placement.spacing, 1) : width
        const count = Math.max(1, Math.floor(width / spacing))
        const start = (width - (count - 1) * spacing) / 2
        return Array.from({ length: count }, (_, i) => turned([start + i * spacing, line])).flat()
      }
      if (placement?.at === 'fill') {
        const columns = Math.max(1, Math.floor(width / placement.stepX))
        const rows = Math.max(1, Math.floor(height / placement.stepY))
        const [left, top] = [(width - columns * placement.stepX) / 2, (height - rows * placement.stepY) / 2]
        return fillPlaces(placement, columns, rows).flatMap(([px, py]) => turned([left + px, top + py]))
      }
      if (placement?.at === 'along' || placement?.at === 'vertices')
        return [[0, 0], [width, 0], [width, height], [0, height]].flatMap(([px, py]) => turned([px, py])) // prettier-ignore
      return turned(middle)
    }
    if (geometry === 'point') return []
    if (layer.kind === 'stroke') {
      const paint = {
        stroke: layer.color, strokeWidth: layer.width, strokeOpacity: opacity,
        ...(layer.dash?.length ? { dash: layer.dash } : {}), ...(layer.cap ? { cap: layer.cap } : {}), ...(layer.join ? { join: layer.join } : {}),
      } // prettier-ignore
      if (geometry === 'line') return [{ type: 'path', points: [[x, middle[1] - grow - y], [width + x, middle[1] - grow - y]], ...paint }] // prettier-ignore
      return [{ type: 'path', closed: true, points: ringOf(x - grow, -y - grow, width + 2 * grow, height + 2 * grow), ...paint }] // prettier-ignore
    }
    if (geometry === 'line') {
      // A fill in a line's symbol shows where an effect makes an area of the line.
      if (layer.kind !== 'fill' || !(grow > 0)) return []
      return [{ type: 'path', points: [[x, middle[1] - y], [width + x, middle[1] - y]], stroke: layer.color, strokeWidth: grow * 2, strokeOpacity: opacity }] // prettier-ignore
    }
    if (layer.kind === 'hatch') return hatchMarks(layer, box)
    const outer = ringOf(x - grow, -y - grow, width + 2 * grow, height + 2 * grow)
    const inset = band === undefined ? 0 : Math.min(band, height / 3)
    return [{
      type: 'path', closed: true, points: outer, fill: layer.color, opacity,
      ...(inset > 0 ? { holes: [ringOf(x - grow + inset, -y - grow + inset, width + 2 * (grow - inset), height + 2 * (grow - inset))] } : {}),
    }] // prettier-ignore
  })
}
