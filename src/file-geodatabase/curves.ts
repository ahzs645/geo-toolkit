import type { Position } from 'geojson'
import { DamagedGeodatabase, type Cursor } from './bytes.js'

type XY = [number, number]

/** What replaces the straight line from one vertex to the next. */
export type Curve =
  | { kind: 'arc'; point: XY; interior: boolean; ccw: boolean }
  | { kind: 'bezier'; first: XY; second: XY }
  | { kind: 'ellipse'; centre: XY; rotation: number; major: number; ratio: number; ccw: boolean; whole: boolean } // prettier-ignore

const ARC = { empty: 0x1, ccw: 0x8, line: 0x20, point: 0x40, interior: 0x80 }
const ELLIPSE = { empty: 0x1, line: 0x40, point: 0x80, ccw: 0x800, complete: 0x2000 }

/** The curve records after a shape's vertices, by the index of the vertex each starts at. */
export function readCurves(from: Cursor, count: number): Map<number, Curve> {
  const curves = new Map<number, Curve>()
  const xy = (): XY => [from.f64(), from.f64()]
  for (let i = 0; i < count; i++) {
    const start = from.varuint()
    const type = from.varuint()
    if (type === 1) {
      const point = xy()
      const bits = from.i32()
      // An arc flagged as a line or a point is drawn as the straight segment it already is.
      if (bits & (ARC.empty | ARC.line | ARC.point)) continue
      curves.set(start, {
        kind: 'arc',
        point,
        interior: !!(bits & ARC.interior),
        ccw: !!(bits & ARC.ccw),
      })
    } else if (type === 4) curves.set(start, { kind: 'bezier', first: xy(), second: xy() })
    else if (type === 5) {
      const centre = xy()
      const [rotation, major, ratio] = [from.f64(), from.f64(), from.f64()]
      const bits = from.i32()
      if (bits & (ELLIPSE.empty | ELLIPSE.line | ELLIPSE.point)) continue
      curves.set(start, {
        kind: 'ellipse',
        centre,
        rotation,
        major,
        ratio,
        ccw: !!(bits & ELLIPSE.ccw),
        whole: !!(bits & ELLIPSE.complete),
      })
    } else throw new DamagedGeodatabase(`A shape has a curve of an unknown kind (${type}).`)
  }
  return curves
}

const TURN = 2 * Math.PI
const MOST_STEPS = 4096
const same = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1]

/** Steps that keep every chord within `deviation` of an arc of this radius. */
function arcSteps(radius: number, sweep: number, deviation: number): number {
  const step = deviation >= radius ? Math.PI / 4 : 2 * Math.acos(1 - deviation / radius)
  return Math.min(MOST_STEPS, Math.max(2, Math.ceil(Math.abs(sweep) / Math.min(step, Math.PI / 8))))
}

/** The sweep from one angle to another in the stated direction, in (0, turn] for counterclockwise. */
function sweepOf(from: number, to: number, ccw: boolean): number {
  let sweep = (to - from) % TURN
  if (ccw && sweep <= 0) sweep += TURN
  if (!ccw && sweep >= 0) sweep -= TURN
  return sweep
}

function circleThrough(a: Position, b: XY, c: Position): XY | null {
  const [bx, by, cx, cy] = [b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]]
  const d = 2 * (bx * cy - by * cx)
  if (Math.abs(d) <= 1e-12 * (bx * bx + by * by + cx * cx + cy * cy)) return null
  const [b2, c2] = [bx * bx + by * by, cx * cx + cy * cy]
  return [a[0] + (cy * b2 - by * c2) / d, a[1] + (bx * c2 - cx * b2) / d]
}

function arc(a: Position, b: Position, curve: Curve & { kind: 'arc' }, deviation: number): XY[] {
  let centre = curve.point
  let ccw = curve.ccw
  if (curve.interior) {
    const middle = curve.point
    if (same(a, b)) centre = [(a[0] + middle[0]) / 2, (a[1] + middle[1]) / 2]
    else {
      const found = circleThrough(a, middle, b)
      if (!found) return []
      centre = found
      // The arc passes through the interior point, whichever way round that is.
      ccw = (middle[0] - a[0]) * (b[1] - a[1]) - (middle[1] - a[1]) * (b[0] - a[0]) > 0
    }
  }
  const [cx, cy] = centre
  const radius = Math.hypot(a[0] - cx, a[1] - cy)
  const other = Math.hypot(b[0] - cx, b[1] - cy)
  if (!(radius > 0) || !Number.isFinite(radius)) return []
  const from = Math.atan2(a[1] - cy, a[0] - cx)
  const sweep = sweepOf(from, Math.atan2(b[1] - cy, b[0] - cx), ccw)
  const steps = arcSteps(Math.max(radius, other), sweep, deviation)
  return Array.from({ length: steps - 1 }, (_, i): XY => {
    const t = (i + 1) / steps
    // Both ends are rounded to the layer's grid, so their radii differ by a hair.
    const r = radius + (other - radius) * t
    return [cx + r * Math.cos(from + sweep * t), cy + r * Math.sin(from + sweep * t)]
  })
}

function ellipse(a: Position, b: Position, curve: Curve & { kind: 'ellipse' }, deviation: number): XY[] {
  const { centre, major, ratio } = curve
  const minor = major * ratio
  if (!(major > 0) || !(minor > 0)) return []
  // To the unit circle and back, for an axis turned by `turn`.
  const flat = (p: Position, turn: number): XY => {
    const [x, y] = [p[0] - centre[0], p[1] - centre[1]]
    return [(x * Math.cos(turn) + y * Math.sin(turn)) / major, (y * Math.cos(turn) - x * Math.sin(turn)) / minor]
  }
  const miss = (turn: number) => [a, b].reduce((sum, p) => sum + Math.abs(Math.hypot(...flat(p, turn)) - 1), 0)
  // Which way the stored rotation turns is not documented; only one way puts both ends on the ellipse.
  const turn = miss(curve.rotation) <= miss(-curve.rotation) ? curve.rotation : -curve.rotation
  const [start, end] = [flat(a, turn), flat(b, turn)]
  const from = Math.atan2(start[1], start[0])
  const sweep = curve.whole ? (curve.ccw ? TURN : -TURN) : sweepOf(from, Math.atan2(end[1], end[0]), curve.ccw)
  const steps = arcSteps(major, sweep, deviation)
  const [r0, r1] = [Math.hypot(...start), Math.hypot(...end)]
  return Array.from({ length: steps - 1 }, (_, i): XY => {
    const t = (i + 1) / steps
    const r = r0 + (r1 - r0) * t
    const [x, y] = [major * r * Math.cos(from + sweep * t), minor * r * Math.sin(from + sweep * t)]
    return [centre[0] + x * Math.cos(turn) - y * Math.sin(turn), centre[1] + x * Math.sin(turn) + y * Math.cos(turn)]
  })
}

function bezier(a: Position, b: Position, { first, second }: Curve & { kind: 'bezier' }, deviation: number): XY[] {
  // The chord error of n equal steps is at most (3/4) of the largest second difference, over n squared.
  const bend = Math.max(
    Math.hypot(a[0] - 2 * first[0] + second[0], a[1] - 2 * first[1] + second[1]),
    Math.hypot(first[0] - 2 * second[0] + b[0], first[1] - 2 * second[1] + b[1]),
  )
  const steps = Math.min(MOST_STEPS, Math.max(2, Math.ceil(Math.sqrt((0.75 * bend) / deviation))))
  return Array.from({ length: steps - 1 }, (_, i): XY => {
    const t = (i + 1) / steps
    const u = 1 - t
    const [w0, w1, w2, w3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
    return [
      w0 * a[0] + w1 * first[0] + w2 * second[0] + w3 * b[0],
      w0 * a[1] + w1 * first[1] + w2 * second[1] + w3 * b[1],
    ]
  })
}

/** The points to put between two vertices so the line stays within `deviation` of the true curve. */
export function curvePoints(a: Position, b: Position, curve: Curve, deviation: number): XY[] {
  if (curve.kind === 'arc') return arc(a, b, curve, deviation)
  if (curve.kind === 'ellipse') return ellipse(a, b, curve, deviation)
  return bezier(a, b, curve, deviation)
}
