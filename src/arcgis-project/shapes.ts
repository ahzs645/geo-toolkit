import { many, number, one, type Cim } from './cim.js'

export type ShapePoint = [x: number, y: number]
export type Shape = { rings: ShapePoint[][]; closed: boolean }

const turnStep = Math.PI / 12
/** Points along an arc of an ellipse, without its first one. `turn` is how far it goes, in radians, up for anticlockwise. */
function arc([cx, cy]: ShapePoint, start: ShapePoint, turn: number, rotation = 0, ratio = 1): ShapePoint[] {
  const [cos, sin] = [Math.cos(rotation), Math.sin(rotation)]
  const flat = ([x, y]: ShapePoint): ShapePoint => [
    (x - cx) * cos + (y - cy) * sin,
    ((y - cy) * cos - (x - cx) * sin) / ratio,
  ]
  const [x, y] = flat(start)
  const [radius, from] = [Math.hypot(x, y), Math.atan2(y, x)]
  const steps = Math.max(2, Math.ceil(Math.abs(turn) / turnStep))
  return Array.from({ length: steps }, (_, i): ShapePoint => {
    const angle = from + (turn * (i + 1)) / steps
    const [u, v] = [radius * Math.cos(angle), radius * Math.sin(angle) * ratio]
    return [cx + u * cos - v * sin, cy + u * sin + v * cos]
  })
}
const angleAt = ([cx, cy]: ShapePoint, [x, y]: ShapePoint) => Math.atan2(y - cy, x - cx)
/** How far to turn from one point to another round a centre. All the way for a point to itself. */
function turnBetween(center: ShapePoint, from: ShapePoint, to: ShapePoint, clockwise: boolean) {
  const turn = angleAt(center, to) - angleAt(center, from)
  const full = 2 * Math.PI
  const up = ((turn % full) + full) % full
  const whole = up < 1e-9 || full - up < 1e-9 ? full : up
  return clockwise ? (whole === full ? -full : whole - full) : whole
}
function bezier(a: ShapePoint, b: ShapePoint, c: ShapePoint, d: ShapePoint): ShapePoint[] {
  const steps = 8
  return Array.from({ length: steps }, (_, i): ShapePoint => {
    const t = (i + 1) / steps
    const u = 1 - t
    const at = (k: 0 | 1) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k]
    return [at(0), at(1)]
  })
}
/** The arc through a point on its way. */
function through(from: ShapePoint, via: ShapePoint, to: ShapePoint): ShapePoint[] {
  const [ax, ay, bx, by, cx, cy] = [...from, ...via, ...to]
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by))
  if (Math.abs(d) < 1e-12) return [via, to]
  const [a, b, c] = [ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy]
  const center: ShapePoint = [
    (a * (by - cy) + b * (cy - ay) + c * (ay - by)) / d,
    (a * (cx - bx) + b * (ax - cx) + c * (bx - ax)) / d,
  ]
  return arc(center, from, turnBetween(center, from, to, d < 0))
}

const jsonPoint = (value: unknown): ShapePoint | undefined =>
  Array.isArray(value) && number(value[0]) !== undefined && number(value[1]) !== undefined ? [Number(value[0]), Number(value[1])] : undefined // prettier-ignore
export const pointOf = (cim: Cim | undefined): ShapePoint | undefined => {
  const [x, y] = [number(cim?.x), number(cim?.y)]
  return x === undefined || y === undefined ? undefined : [x, y]
}

/** One ring or path as the JSON has it: points, with an object in place of the end point of each curve. */
function jsonPath(path: unknown): ShapePoint[] {
  const out: ShapePoint[] = []
  if (!Array.isArray(path)) return out
  for (const item of path as unknown[]) {
    const plain = jsonPoint(item)
    const last = out[out.length - 1]
    if (plain) out.push(plain)
    else if (last && one(item)) {
      const curve = item as { a?: unknown[]; b?: unknown[]; c?: unknown[] }
      const points = (curve.a ?? curve.b ?? curve.c ?? []).map(jsonPoint)
      const [end, first, second] = points
      if (end && first && curve.a) {
        const [, , , clockwise, rotation, , ratio] = curve.a.map((part) => number(part))
        out.push(...arc(first, last, turnBetween(first, last, end, clockwise === 1), rotation ?? 0, ratio || 1))
      } else if (end && first && second && curve.b) out.push(...bezier(last, first, second, end))
      else if (end && first && curve.c) out.push(...through(last, first, end))
      else if (end) out.push(end)
    }
  }
  return out
}
/** The same as the XML has it. */
function xmlPath(path: Cim): ShapePoint[] {
  const points = many(path.pointArray).flatMap((point) => [pointOf(point)].flatMap((p) => (p ? [p] : [])))
  if (points.length) return points
  const out: ShapePoint[] = []
  for (const segment of many(path.segmentArray)) {
    const [from, to] = [pointOf(one(segment.fromPoint)), pointOf(one(segment.toPoint))]
    if (!from || !to) continue
    if (!out.length) out.push(from)
    const center = pointOf(one(segment.centerPoint))
    const [b, c] = many(segment.controlPointArray).map(pointOf)
    if (segment.type === 'BezierCurve' && b && c) out.push(...bezier(from, b, c, to))
    else if (center) {
      const anticlockwise = String(segment.isCounterClockwise) === 'true'
      const ratio = number(segment.minorMajorRatio) || 1
      out.push(
        ...arc(center, from, turnBetween(center, from, to, !anticlockwise), number(segment.rotation) ?? 0, ratio),
      )
    } else out.push(to)
  }
  return out
}
/** The outlines of a CIM geometry, its curves as short straight pieces. */
export function shapeOf(geometry: Cim | undefined): Shape | undefined {
  if (!geometry) return
  const [xmin, ymin, xmax, ymax] = [geometry.xmin, geometry.ymin, geometry.xmax, geometry.ymax].map(number)
  if (xmin !== undefined && ymin !== undefined && xmax !== undefined && ymax !== undefined)
    return { closed: true, rings: [[[xmin, ymin], [xmin, ymax], [xmax, ymax], [xmax, ymin], [xmin, ymin]]] } // prettier-ignore
  const json = geometry.curveRings ?? geometry.rings ?? geometry.curvePaths ?? geometry.paths
  const closed = !!(geometry.curveRings ?? geometry.rings ?? geometry.ringArray)
  const rings = Array.isArray(json) ? json.map(jsonPath) : many(geometry.ringArray ?? geometry.pathArray).map(xmlPath)
  const real = rings.filter((ring) => ring.length > 1)
  return real.length ? { rings: real, closed } : undefined
}

export type Box = [xmin: number, ymin: number, xmax: number, ymax: number]
export function boxOf(rings: readonly ShapePoint[][]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity]
  for (const ring of rings)
    for (const [x, y] of ring) {
      box[0] = Math.min(box[0], x)
      box[1] = Math.min(box[1], y)
      box[2] = Math.max(box[2], x)
      box[3] = Math.max(box[3], y)
    }
  return box
}

/** An outline's corners, each once, in shares of half the box from its middle. */
function cornersOf(ring: readonly ShapePoint[], [x0, y0, x1, y1]: Box): ShapePoint[] {
  const corners = ring
    .map(([x, y]): ShapePoint => [(2 * x - x0 - x1) / (x1 - x0), (2 * y - y0 - y1) / (y1 - y0)])
    .filter((p, i, all) => !i || !near(p, all[i - 1]))
  if (corners.length > 1 && near(corners[0], corners[corners.length - 1])) corners.pop()
  return corners
}
const near = ([ax, ay]: ShapePoint, [bx, by]: ShapePoint) => Math.hypot(ax - bx, ay - by) < 0.02
const isRound = (corners: readonly ShapePoint[]) =>
  corners.length > 8 && corners.every(([x, y]) => Math.abs(Math.hypot(x, y) - 1) < 0.04)
const holds = (corners: readonly ShapePoint[], wanted: ShapePoint[]) =>
  corners.length === wanted.length && wanted.every((p) => corners.some((c) => near(p, c)))
const upright: ShapePoint[] = [[-1, -1], [-1, 1], [1, 1], [1, -1]] // prettier-ignore

export type FrameShape = 'rectangle' | 'ellipse' | 'other' | 'line'
/** The same for a shape on a page, which may be wider than it is high. */
export function frameShapeOf({ rings, closed }: Shape): FrameShape {
  if (!closed) return 'line'
  if (rings.length !== 1) return 'other'
  const corners = cornersOf(rings[0], boxOf(rings))
  return holds(corners, upright) ? 'rectangle' : isRound(corners) ? 'ellipse' : 'other'
}

export type ShapeName = 'circle' | 'square' | 'diamond' | 'triangle' | 'other'
/** What a marker's outline is commonly called, by its geometry. */
export function nameOfShape({ rings, closed }: Shape): ShapeName {
  if (!closed || rings.length !== 1) return 'other'
  const box = boxOf(rings)
  const [w, h] = [box[2] - box[0], box[3] - box[1]]
  if (!(w > 0 && h > 0)) return 'other'
  const corners = cornersOf(rings[0], box)
  if (Math.abs(w / h - 1) < 0.05) {
    if (isRound(corners)) return 'circle'
    if (holds(corners, upright)) return 'square'
    if (holds(corners, [[-1, 0], [0, 1], [1, 0], [0, -1]])) return 'diamond' // prettier-ignore
  }
  const top = corners.find(([, y]) => y > 0.98)
  if (corners.length === 3 && top && Math.abs(top[0]) < 0.05 && Math.abs(w / h - 1) < 0.3) return 'triangle'
  return 'other'
}
