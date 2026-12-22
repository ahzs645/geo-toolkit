import { bearingTo, densifyLine, metresBetween } from './corridor-geometry.js'
import { powerGeometry, powerRoute, type Support } from './power-lines.js'

/**
 * Small solid models for a map: towers, pipes, plant and vehicles as plain triangles, in metres, x east (or right),
 * y north (or forward) and z up. The attributes go straight into a deck.gl `SimpleMeshLayer` as its `mesh`.
 */
export type SolidPoint = [x: number, y: number, z: number]
export type SolidColor = [r: number, g: number, b: number]
export interface SolidMesh {
  attributes: Record<'positions' | 'normals' | 'colors', { value: Float32Array; size: 3 }>
}

const minus = (a: SolidPoint, b: SolidPoint): SolidPoint => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a: SolidPoint, b: SolidPoint): SolidPoint => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const unit = (a: SolidPoint): SolidPoint => {
  const length = Math.hypot(...a) || 1
  return [a[0] / length, a[1] / length, a[2] / length]
}

/** Collects boxes, bars and tapered cylinders into one mesh with flat shading. */
export function solidModel() {
  const positions: number[] = []
  const normals: number[] = []
  const colors: number[] = []
  function face(color: SolidColor, ...points: SolidPoint[]) {
    const normal = unit(cross(minus(points[1], points[0]), minus(points[2], points[0])))
    for (let i = 2; i < points.length; i++)
      for (const point of [points[0], points[i - 1], points[i]]) {
        positions.push(...point)
        normals.push(...normal)
        colors.push(...color)
      }
  }
  /** A tube from `a` to `b`, tapering from `from` to `to`; four sides make a square bar, `to` 0 a cone. */
  function tube(a: SolidPoint, b: SolidPoint, from: number, to: number, color: SolidColor, sides = 10, capped = true) {
    const along = unit(minus(b, a))
    const right = unit(cross(along, Math.abs(along[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1]))
    const up = cross(right, along)
    const ring = (center: SolidPoint, radius: number) =>
      Array.from({ length: sides }, (_, i): SolidPoint => {
        const angle = ((i + 0.5) * 2 * Math.PI) / sides
        const [x, y] = [Math.cos(angle) * radius, Math.sin(angle) * radius]
        return [
          center[0] + right[0] * x + up[0] * y,
          center[1] + right[1] * x + up[1] * y,
          center[2] + right[2] * x + up[2] * y,
        ]
      })
    const [low, high] = [ring(a, from), ring(b, to)]
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides
      // `up` is right x along, so the ring runs clockwise seen from `b`: wind the faces to look outwards.
      if (to > 0) face(color, low[next], low[i], high[i], high[next])
      else face(color, low[next], low[i], b)
    }
    if (capped) {
      face(color, ...low)
      if (to > 0) face(color, ...high.reverse())
    }
  }
  /** A box standing on `base`, turned `turn` degrees anticlockwise. */
  function box(base: SolidPoint, [width, depth, height]: SolidPoint, color: SolidColor, turn = 0) {
    const [cos, sin] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)]
    const corner = (x: number, y: number, z: number): SolidPoint => [
      base[0] + (x * cos - y * sin) * width,
      base[1] + (x * sin + y * cos) * depth,
      base[2] + z * height,
    ]
    const at = [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ]
    const [low, high] = [0, 1].map((z) => at.map(([x, y]) => corner(x, y, z)))
    for (let i = 0; i < 4; i++) face(color, low[i], low[(i + 1) % 4], high[(i + 1) % 4], high[i])
    face(color, ...high)
    face(color, ...[...low].reverse())
  }
  return {
    face,
    tube,
    box,
    mesh: (): SolidMesh => ({
      attributes: {
        positions: { value: new Float32Array(positions), size: 3 },
        normals: { value: new Float32Array(normals), size: 3 },
        colors: { value: new Float32Array(colors), size: 3 },
      },
    }),
  }
}

const white: SolidColor = [1, 1, 1]
const steel: SolidColor = [0.86, 0.88, 0.9]
const dark: SolidColor = [0.2, 0.21, 0.23]
const glass: SolidColor = [0.36, 0.47, 0.55]

/**
 * A transmission support as one mesh, its arms along x, so many can be drawn from one instanced layer turned to
 * `-axis`. `thickness` is the width of its members in metres: small on screen, a tower needs thicker ones to be seen.
 */
export function towerSolid(
  support: Pick<Support, 'design' | 'height' | 'attachments'>,
  { thickness = 0.35, detailed = true }: { thickness?: number; detailed?: boolean } = {},
): SolidMesh {
  const model = solidModel()
  const route = powerRoute([{ ...support, point: [0, 0], sag: undefined }])
  for (const { a, b, part, detail } of powerGeometry(route, [0], {
    detailed,
    project: (_, right, forward) => [right, forward],
  })) {
    if (part === 'insulator' && !detailed) continue
    const width = part === 'brace' ? thickness * 0.55 : part === 'insulator' ? thickness * 0.5 : thickness
    const color: SolidColor =
      part === 'insulator' ? [0.6, 0.83, 0.82] : detail === 'arm' ? [1, 0.97, 0.88] : part === 'brace' ? steel : white
    // Half the diagonal of a square of that width.
    model.tube(a, b, width * 0.707, width * 0.707, color, 4, false)
  }
  return model.mesh()
}

/** A cylinder one metre long towards +x with a radius of one metre: scale it to `[length, radius, radius]`. */
export function tubeSolid(sides = 12): SolidMesh {
  const model = solidModel()
  model.tube([0, 0, 0], [1, 0, 0], 1, 1, white, sides, true)
  return model.mesh()
}

/** A flare or chimney one metre high, a little narrower at the top, with a dark mouth. Scale it to its size. */
export function stackSolid(sides = 14): SolidMesh {
  const model = solidModel()
  model.tube([0, 0, 0], [0, 0, 0.9], 1, 0.8, white, sides)
  model.tube([0, 0, 0.9], [0, 0, 1], 0.84, 0.84, [0.75, 0.28, 0.22], sides)
  return model.mesh()
}

/** A four-rotor drone about a metre across, nose towards +y. */
export function droneSolid(): SolidMesh {
  const model = solidModel()
  model.box([0, 0, -0.07], [0.24, 0.42, 0.16], [0.95, 0.96, 0.97])
  model.box([0, 0.2, -0.13], [0.13, 0.12, 0.12], dark)
  for (const [x, y] of [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]) {
    model.tube([x * 0.08, y * 0.12, 0.02], [x * 0.4, y * 0.4, 0.06], 0.03, 0.025, [0.8, 0.82, 0.85], 5)
    model.tube([x * 0.4, y * 0.4, 0], [x * 0.4, y * 0.4, 0.12], 0.045, 0.04, dark, 8)
    model.tube([x * 0.4, y * 0.4, 0.12], [x * 0.4, y * 0.4, 0.135], 0.23, 0.23, [0.62, 0.78, 0.9], 18)
    model.tube([x * 0.12, y * 0.1, -0.07], [x * 0.17, y * 0.12, -0.24], 0.015, 0.015, dark, 4)
  }
  return model.mesh()
}

/** A crew pickup 5.4 m long, nose towards +y. */
export function pickupSolid(): SolidMesh {
  const model = solidModel()
  const body: SolidColor = [0.97, 0.97, 0.95]
  model.box([0, 0, 0.5], [1.95, 5.4, 0.62], body)
  model.box([0, 0.35, 1.12], [1.8, 2.1, 0.72], glass)
  model.box([0, 0.3, 1.84], [1.7, 1.8, 0.08], body)
  model.box([0, -1.75, 1.12], [1.7, 1.75, 0.04], dark)
  for (const side of [-1, 1]) {
    model.box([side * 0.92, -1.72, 1.12], [0.1, 1.9, 0.3], body)
    for (const y of [-1.65, 1.7])
      model.tube([side * 0.78, y, 0.42], [side * 1.04, y, 0.42], 0.42, 0.42, [0.12, 0.12, 0.13], 14)
  }
  model.box([0, -2.65, 1.12], [1.95, 0.1, 0.3], body)
  model.box([0, 0.3, 1.92], [1.1, 0.24, 0.14], [1, 0.66, 0.16])
  return model.mesh()
}

/** A tracked excavator about 9 m long with its bucket down in front, towards +y. */
export function excavatorSolid(): SolidMesh {
  const model = solidModel()
  const paint: SolidColor = [1, 0.74, 0.16]
  for (const side of [-1, 1]) {
    model.box([side * 1.15, 0, 0.12], [0.6, 3.9, 0.75], dark)
    for (const y of [-1.75, 1.75])
      model.tube([side * 0.85, y, 0.5], [side * 1.45, y, 0.5], 0.5, 0.5, [0.14, 0.14, 0.15], 12)
  }
  model.tube([0, 0, 0.85], [0, 0, 1.1], 0.8, 0.8, dark, 16)
  model.box([0, -0.5, 1.1], [2.5, 3.2, 1], paint)
  model.box([0, -1.75, 1.1], [2.5, 0.7, 1.25], [0.85, 0.6, 0.1])
  model.box([-0.75, 0.7, 1.1], [0.95, 1.4, 1.75], glass)
  model.box([-0.75, 0.7, 2.85], [1.05, 1.5, 0.1], paint)
  const [heel, elbow, wrist]: SolidPoint[] = [
    [0.35, 0.9, 1.8],
    [0.35, 4, 4.4],
    [0.35, 6, 1.5],
  ]
  model.tube(heel, elbow, 0.36, 0.28, paint, 4)
  model.tube(elbow, wrist, 0.26, 0.2, paint, 4)
  model.tube([0.35, 1.7, 1.5], [0.35, 3, 3.3], 0.1, 0.07, steel, 8)
  model.box([0.35, 5.8, 0.55], [1.2, 0.9, 0.95], [0.32, 0.33, 0.35], 0)
  return model.mesh()
}

/** Pixels a metre covers: how large something must be drawn to be seen on a map of a whole valley. */
export const metresPerPixel = (latitude: number, zoom: number) =>
  (78271.517 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom

/** How many times life size to draw something `metres` tall so that it stands at least `pixels` high. */
export const displayScale = (metres: number, pixels: number, latitude: number, zoom: number, most = Infinity) =>
  Math.min(most, Math.max(1, (pixels * metresPerPixel(latitude, zoom)) / metres))

export interface TubePiece {
  /** Where it starts, with its height. */
  position: SolidPoint
  /** Metres. */
  length: number
  /** Degrees for a deck.gl `getOrientation`, for a tube that lies along +x. */
  orientation: [pitch: number, yaw: number, roll: number]
  /** Metres along the line at its middle. */
  along: number
}

/**
 * A line as straight pieces of tube over the ground, `lift` metres above it. Pieces run a little into each other so
 * bends show no gap. Where `ground` knows no height yet there is no piece.
 */
export function tubePieces(
  line: readonly (readonly [number, number])[],
  ground: (point: [lng: number, lat: number]) => number | null | undefined,
  { step, lift = 0, overlap = 0 }: { step: number; lift?: number; overlap?: number },
): TubePiece[] {
  if (!(step > 0)) throw new RangeError('Invalid tube step')
  const points = densifyLine(line, step)
  const heights = points.map((point) => {
    const height = ground(point)
    return height == null || !Number.isFinite(height) ? null : height + lift
  })
  const pieces: TubePiece[] = []
  let along = 0
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]]
    const flat = metresBetween(a, b)
    const [from, to] = [heights[i - 1], heights[i]]
    if (from !== null && to !== null && flat > 0) {
      pieces.push({
        position: [a[0], a[1], from],
        length: Math.hypot(flat, to - from) + overlap,
        orientation: [(-Math.atan2(to - from, flat) * 180) / Math.PI, 90 - bearingTo(a, b), 0],
        along: along + flat / 2,
      })
    }
    along += flat
  }
  return pieces
}
