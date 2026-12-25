/*
 * Placing a scanned map or photo by control points: places on the picture whose place on the map is known. Pictures have x to
 * the right and y up, as maps do.
 */
export type Place = readonly [x: number, y: number]
export type ControlPoint = { from: Place; to: Place }
export const TRANSFORMATIONS = [
  { id: 'shift', least: 1 },
  { id: 'similarity', least: 2 },
  { id: 'affine', least: 3 },
  { id: 'projective', least: 4 },
  { id: 'polynomial2', least: 6 },
  { id: 'polynomial3', least: 10 },
  { id: 'spline', least: 3 },
] as const
export type TransformationId = (typeof TRANSFORMATIONS)[number]['id']
type Move = (x: number, y: number) => [number, number]
export type Fitted = {
  /** From the picture to the map, and back. The way back of a curved one is fitted by itself, so it is not exact. */
  forward: Move
  inverse: Move
  /** How far each point lands from where it belongs, on the map: x, y and the distance. */
  residuals: [x: number, y: number, distance: number][]
  /** The root mean square of those distances. */
  rms: number
}

/** The least-squares answers for some right sides at once, or null when the points don't settle them. */
function solve(rows: number[][], sides: number[][]): number[][] | null {
  const n = rows[0].length
  const m = Array.from({ length: n }, (_, i) => [
    ...Array.from({ length: n }, (_, j) => rows.reduce((sum, row) => sum + row[i] * row[j], 0)),
    ...sides.map((side) => rows.reduce((sum, row, k) => sum + row[i] * side[k], 0)),
  ])
  return eliminate(m, n)
}
function eliminate(m: number[][], n: number): number[][] | null {
  const largest = Math.max(...m.flatMap((row) => row.slice(0, n).map(Math.abs)))
  for (let i = 0; i < n; i++) {
    let best = i
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[best][i])) best = r
    if (!(Math.abs(m[best][i]) > largest * 1e-11)) return null
    ;[m[i], m[best]] = [m[best], m[i]]
    for (let r = 0; r < n; r++) {
      if (r === i) continue
      const share = m[r][i] / m[i][i]
      if (share) for (let c = i; c < m[r].length; c++) m[r][c] -= share * m[i][c]
    }
  }
  return Array.from({ length: m[0].length - n }, (_, s) => m.map((row, i) => row[n + s] / row[i]))
}

/** Coordinates of millions lose their last digits in the sums, so everything is worked out round the middle, at a size of about 1. */
function centred(places: Place[]) {
  const middle = [0, 1].map((i) => places.reduce((sum, p) => sum + p[i], 0) / places.length)
  const size = Math.max(...places.flatMap((p) => [Math.abs(p[0] - middle[0]), Math.abs(p[1] - middle[1])])) || 1
  return {
    into: (x: number, y: number): [number, number] => [(x - middle[0]) / size, (y - middle[1]) / size],
    out: (x: number, y: number): [number, number] => [x * size + middle[0], y * size + middle[1]],
    size,
  }
}
const terms = (order: number, x: number, y: number) => {
  const all: number[] = []
  for (let whole = 0; whole <= order; whole++) for (let j = 0; j <= whole; j++) all.push(x ** (whole - j) * y ** j)
  return all
}
const bend = (dx: number, dy: number) => {
  const square = dx * dx + dy * dy
  return square ? square * Math.log(square) : 0
}

function oneWay(points: ControlPoint[], kind: TransformationId): Move | null {
  const [a, b] = [centred(points.map((p) => p.from)), centred(points.map((p) => p.to))]
  const from = points.map((p) => a.into(...p.from))
  const to = points.map((p) => b.into(...p.to))
  const [xs, ys] = [to.map((p) => p[0]), to.map((p) => p[1])]
  const by = (move: Move): Move => (x, y) => b.out(...move(...a.into(x, y))) // prettier-ignore
  if (kind === 'shift') {
    const mean = (i: number) => points.reduce((sum, p) => sum + p.to[i] - p.from[i], 0) / points.length
    const [dx, dy] = [mean(0), mean(1)]
    return (x, y) => [x + dx, y + dy]
  }
  if (kind === 'similarity') {
    const found = solve(
      from.flatMap(([x, y]) => [
        [x, -y, 1, 0],
        [y, x, 0, 1],
      ]),
      [to.flat()],
    )?.[0]
    if (!found) return null
    const [p, q, dx, dy] = found
    return p || q ? by((x, y) => [p * x - q * y + dx, q * x + p * y + dy]) : null
  }
  if (kind === 'projective') {
    const found = solve(
      from.flatMap(([x, y], i) => [
        [x, y, 1, 0, 0, 0, -x * xs[i], -y * xs[i]],
        [0, 0, 0, x, y, 1, -x * ys[i], -y * ys[i]],
      ]),
      [to.flat()],
    )?.[0]
    if (!found) return null
    const [p, q, r, s, t, u, v, w] = found
    return by((x, y) => {
      const depth = v * x + w * y + 1
      return [(p * x + q * y + r) / depth, (s * x + t * y + u) / depth]
    })
  }
  if (kind === 'spline') {
    const n = from.length
    const plate = [
      ...from.map(([x, y], i) => [...from.map(([u, v]) => bend(x - u, y - v)), 1, x, y, xs[i], ys[i]]),
      ...[0, 1, 2].map((k) => [...from.map(([x, y]) => [1, x, y][k]), 0, 0, 0, 0, 0]),
    ]
    const found = eliminate(plate, n + 3)
    if (!found) return null
    return by((x, y) => {
      const value = (w: number[]) => {
        let sum = w[n] + w[n + 1] * x + w[n + 2] * y
        for (let i = 0; i < n; i++) sum += w[i] * bend(x - from[i][0], y - from[i][1])
        return sum
      }
      return [value(found[0]), value(found[1])]
    })
  }
  const order = kind === 'affine' ? 1 : kind === 'polynomial2' ? 2 : 3
  const found = solve(from.map(([x, y]) => terms(order, x, y)), [xs, ys]) // prettier-ignore
  if (!found) return null
  return by((x, y) => {
    const t = terms(order, x, y)
    return [0, 1].map((i) => t.reduce((sum, term, k) => sum + term * found[i][k], 0)) as [number, number]
  })
}

/** Fits a transformation to control points. Null with too few points, or with points that do not settle it, such as ones in a line. */
export function fitTransformation(points: ControlPoint[], kind: TransformationId): Fitted | null {
  if (points.length < TRANSFORMATIONS.find((t) => t.id === kind)!.least) return null
  const forward = oneWay(points, kind)
  if (!forward) return null
  let inverse: Move | null
  if (kind === 'shift' || kind === 'similarity' || kind === 'affine' || kind === 'projective') {
    // These have an exact way back, which any four places in general position give.
    const [xs, ys] = [0, 1].map((i) => points.map((p) => p.from[i]))
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
    if (box[2] === box[0]) box[2] += box[3] - box[1] || 1
    if (box[3] === box[1]) box[3] += box[2] - box[0]
    const corners: Place[] = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]] // prettier-ignore
    inverse = oneWay(corners.map((from) => ({ from: forward(...from), to: from })), kind) // prettier-ignore
  } else inverse = oneWay(points.map(({ from, to }) => ({ from: to, to: from })), kind) // prettier-ignore
  if (!inverse) return null
  const residuals = points.map(({ from, to }): [number, number, number] => {
    const [x, y] = forward(...from)
    return [x - to[0], y - to[1], Math.hypot(x - to[0], y - to[1])]
  })
  return { forward, inverse, residuals, rms: Math.sqrt(residuals.reduce((sum, r) => sum + r[2] ** 2, 0) / residuals.length) } // prettier-ignore
}

/** Where a grid lies: the outer corner of its first cell and the size of its cells. */
export type GridPlace = { width: number; height: number; left: number; top: number; cellX: number; cellY: number }
/** The upright grid that holds a transformed one, with cells of about the size they come out at. `most` limits how many cells it has. */
export function transformedPlace(from: GridPlace, { forward }: Pick<Fitted, 'forward'>, most = Infinity): GridPlace {
  const steps = 32
  const box = [Infinity, Infinity, -Infinity, -Infinity]
  const ring: Place[] = []
  const at = (u: number, v: number) => forward(from.left + u * from.width * from.cellX, from.top - v * from.height * from.cellY) // prettier-ignore
  for (let i = 0; i < steps; i++) ring.push(at(i / steps, 0))
  for (let i = 0; i < steps; i++) ring.push(at(1, i / steps))
  for (let i = 0; i < steps; i++) ring.push(at(1 - i / steps, 1))
  for (let i = 0; i < steps; i++) ring.push(at(0, 1 - i / steps))
  let area = 0
  ring.forEach(([x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length]
    area += (x - ring[0][0]) * (ny - ring[0][1]) - (nx - ring[0][0]) * (y - ring[0][1])
    box[0] = Math.min(box[0], x)
    box[1] = Math.min(box[1], y)
    box[2] = Math.max(box[2], x)
    box[3] = Math.max(box[3], y)
  })
  let cell = Math.sqrt(Math.abs(area) / 2 / (from.width * from.height))
  const cells = ((box[2] - box[0]) / cell) * ((box[3] - box[1]) / cell)
  if (cells > most) cell *= Math.sqrt(cells / most)
  const count = (length: number) => Math.max(1, Math.ceil(length / cell - 1e-6))
  return { width: count(box[2] - box[0]), height: count(box[3] - box[1]), left: box[0], top: box[3], cellX: cell, cellY: cell } // prettier-ignore
}
/** The cells of a grid moved into another place, each taking the value of the cell it falls in. Cells outside have no value (NaN). */
export function transformGrid(
  bands: Float32Array[],
  from: GridPlace,
  { inverse }: Pick<Fitted, 'inverse'>,
  to: GridPlace,
): Float32Array[] {
  // prettier-ignore
  const out = bands.map(() => new Float32Array(to.width * to.height).fill(NaN))
  // The way back is worked out on a coarse mesh and filled in between.
  const step = 16
  const [across, down] = [Math.ceil(to.width / step) + 1, Math.ceil(to.height / step) + 1]
  const mesh = new Float64Array(across * down * 2)
  for (let j = 0; j < down; j++)
    for (let i = 0; i < across; i++) {
      const [x, y] = inverse(to.left + i * step * to.cellX, to.top - j * step * to.cellY)
      mesh[(j * across + i) * 2] = (x - from.left) / from.cellX
      mesh[(j * across + i) * 2 + 1] = (from.top - y) / from.cellY
    }
  for (let row = 0; row < to.height; row++) {
    const v = (row + 0.5) / step
    const j = Math.floor(v)
    const fy = v - j
    for (let col = 0; col < to.width; col++) {
      const u = (col + 0.5) / step
      const i = Math.floor(u)
      const fx = u - i
      const a = (j * across + i) * 2
      const b = a + across * 2
      const at = (o: number) => (mesh[a + o] * (1 - fx) + mesh[a + 2 + o] * fx) * (1 - fy) + (mesh[b + o] * (1 - fx) + mesh[b + 2 + o] * fx) * fy // prettier-ignore
      const [c, r] = [Math.floor(at(0)), Math.floor(at(1))]
      if (!(c >= 0 && r >= 0 && c < from.width && r < from.height)) continue
      for (let band = 0; band < bands.length; band++) out[band][row * to.width + col] = bands[band][r * from.width + c]
    }
  }
  return out
}

/** Where a world file (.tfw, .jgw, .pgw) puts a picture, as a transformation of its cells: x to the right, y up from the top. Null if it is not one. */
export function readWorldFile(text: string): (Pick<Fitted, 'forward' | 'inverse'> & { upright: boolean }) | null {
  // prettier-ignore
  const [a, d, b, e, c, f, ...more] = text.trim().split(/\s+/).map(Number)
  if (more.length || ![a, d, b, e, c, f].every(Number.isFinite)) return null
  const size = a * e - b * d
  if (!size) return null
  // The file speaks of the middle of the first cell, and of rows that count down.
  const forward = (x: number, y: number): [number, number] => [a * (x - 0.5) + b * (-y - 0.5) + c, d * (x - 0.5) + e * (-y - 0.5) + f] // prettier-ignore
  const inverse = (x: number, y: number): [number, number] => {
    const [u, v] = [x - c, y - f]
    return [(e * u - b * v) / size + 0.5, -((a * v - d * u) / size + 0.5)]
  }
  return { forward, inverse, upright: !b && !d && a > 0 && e < 0 }
}

/** Control points as ArcGIS exports them: source x and y, map x and y, with a tab between. */
export const controlPointsText = (points: ControlPoint[]) => points.map(({ from, to }) => [...from, ...to].map((v) => v.toFixed(6)).join('\t') + '\r\n').join('') // prettier-ignore
/** Reads those, or null when a line has no four numbers. A further column, such as a residual, is passed over. */
export function readControlPoints(text: string): ControlPoint[] | null {
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  const rows = lines.map((line) => line.trim().split(/[\s,;]+/).map(Number)) // prettier-ignore
  if (!rows.length || rows.some((row) => row.length < 4 || row.slice(0, 4).some((v) => !Number.isFinite(v))))
    return null
  return rows.map(([a, b, x, y]) => ({ from: [a, b], to: [x, y] }))
}
