import { pointPainter, pointTiles, type PointCloud, type PointPaint } from '../../point-clouds/index.js'

const EARTH = 40_075_016.6856
export const mercator = ([lng, lat]: [number, number]): [number, number] => [
  (lng + 180) / 360,
  0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI),
]
export type PointDrawing = {
  cloud: PointCloud
  /** From the cloud's coordinates to longitude and latitude. */
  toLngLat: (x: number, y: number) => [number, number]
  /** Metres in one unit of height. */
  zMetres: number
  paint: PointPaint
  /** Which points are drawn; all without it. */
  passes?: (i: number) => boolean
  /** The most points drawn at once. */
  limit: number
}
type Tile = {
  /** Its corners from the origin, in web Mercator: south-west, south-east, north-west, north-east. */
  corners: Float64Array
  from: number
  to: number
  /** How many points pass. */
  passing: number
}
/** What a frame needs to know of the view. `matrix` takes web Mercator (0 to 1 across the world) and its heights to the screen. */
export type PointView = { matrix: Float64Array; zFactor: number; base: number }

/**
 * The plan of a drawing: squares, how many of their points show, and the numbers for the graphics card. A square's
 * points are drawn from the start of its random order, the same share in each, so the picture thins evenly.
 */
export class PointPlan {
  readonly origin: [number, number]
  readonly tiles: Tile[]
  /** Heights in metres. */
  readonly low: number
  readonly high: number
  /** Web Mercator in one metre up, where the cloud is. */
  readonly perMetre: number
  readonly drawing: PointDrawing
  private paintInto: ReturnType<typeof pointPainter>
  constructor(drawing: PointDrawing) {
    this.drawing = drawing
    const { cloud, toLngLat, zMetres, passes } = drawing
    const { x, y, columns, rows, side, order, starts } = pointTiles(cloud)
    const { scale, offset, z } = cloud
    const at = (i: number, j: number) => mercator(toLngLat((x + i * side) * scale[0] + offset[0], (y + j * side) * scale[1] + offset[1])) // prettier-ignore
    this.origin = at(columns / 2, rows / 2)
    const [, lat] = toLngLat((x + (columns / 2) * side) * scale[0] + offset[0], (y + (rows / 2) * side) * scale[1] + offset[1]) // prettier-ignore
    this.perMetre = 1 / (EARTH * Math.cos((lat * Math.PI) / 180))
    this.tiles = []
    let [low, high] = [Infinity, -Infinity]
    for (let i = 0; i < cloud.count; i++) {
      if (z[i] < low) low = z[i]
      if (z[i] > high) high = z[i]
    }
    this.low = (low * scale[2] + offset[2]) * zMetres
    this.high = (high * scale[2] + offset[2]) * zMetres
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < columns; i++) {
        const [from, to] = [starts[j * columns + i], starts[j * columns + i + 1]]
        let passing = to - from
        if (passes) for (let n = from; n < to; n++) if (!passes(order[n])) passing--
        if (!passing) continue
        const corners = new Float64Array(8)
        for (const [n, [a, b]] of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]].entries()) corners.set(at(a, b).map((v, axis) => v - this.origin[axis]), n * 2) // prettier-ignore
        this.tiles.push({ corners, from, to, passing })
      }
    this.paintInto = pointPainter(cloud, drawing.paint)
  }
  /** Whether any of a tile's box can be on the screen. */
  private visible({ corners }: Tile, { matrix: m, zFactor, base }: PointView) {
    const out = [0, 0, 0, 0, 0]
    for (let n = 0; n < 8; n++) {
      const [x, y] = [corners[(n & 3) * 2], corners[(n & 3) * 2 + 1]]
      const z = ((n & 4 ? this.high : this.low) - base) * zFactor
      const [px, py, , w] = [0, 1, 2, 3].map((row) => m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row])
      if (px < -w) out[0]++
      if (px > w) out[1]++
      if (py < -w) out[2]++
      if (py > w) out[3]++
      if (w <= 0) out[4]++
    }
    return out.every((n) => n < 8)
  }
  /** The tiles in view, and how many points of each to draw. */
  choose(view: PointView): { tiles: { tile: Tile; points: number }[]; shown: number; inView: number } {
    const tiles = this.tiles.filter((tile) => this.visible(tile, view))
    const inView = tiles.reduce((so, tile) => so + tile.passing, 0)
    const share = inView > this.drawing.limit ? this.drawing.limit / inView : 1
    const chosen = tiles.map((tile) => ({ tile, points: Math.ceil(tile.passing * share) }))
    return { tiles: chosen, shown: chosen.reduce((so, c) => so + c.points, 0), inView }
  }
  /** The first `points` of a tile that pass: 16 bytes each, place (web Mercator from the origin), height in metres, colour. */
  fill({ corners, from, to }: Tile, points: number): ArrayBuffer {
    const { cloud, passes, zMetres } = this.drawing
    const tiles = pointTiles(cloud)
    const { x, y, z, scale, offset } = cloud
    const data = new ArrayBuffer(points * 16)
    const [numbers, colours] = [new Float32Array(data), new Uint8Array(data)]
    const first = tiles.order[from]
    // The tile's own corner in whole numbers, from any point of it.
    const left = tiles.x + Math.floor((x[first] - tiles.x) / tiles.side) * tiles.side
    const lower = tiles.y + Math.floor((y[first] - tiles.y) / tiles.side) * tiles.side
    for (let n = from, done = 0; n < to && done < points; n++) {
      const i = tiles.order[n]
      if (passes && !passes(i)) continue
      const u = (x[i] - left) / tiles.side
      const v = (y[i] - lower) / tiles.side
      // Between its corners a tile is as good as flat: it is a few hundred metres wide.
      for (let axis = 0; axis < 2; axis++)
        numbers[done * 4 + axis] = (corners[axis] * (1 - u) + corners[2 + axis] * u) * (1 - v) + (corners[4 + axis] * (1 - u) + corners[6 + axis] * u) * v // prettier-ignore
      numbers[done * 4 + 2] = (z[i] * scale[2] + offset[2]) * zMetres
      this.paintInto(i, colours, done * 16 + 12)
      colours[done * 16 + 15] = 255
      done++
    }
    return data
  }
}
export type PointTile = Tile

const VERTEX = `#version 300 es
in vec3 place;
in vec4 color;
uniform mat4 matrix;
uniform float size;
uniform vec2 heights;
uniform bool flat2d;
uniform float base;
out vec4 shade;
void main() {
  gl_Position = matrix * vec4(place.xy, flat2d ? 0.0 : place.z - base, 1.0);
  // From straight above, the highest point is the one that shows.
  if (flat2d) gl_Position.z = (0.9 - 1.8 * clamp((place.z - heights.x) / max(heights.y - heights.x, 1e-3), 0.0, 1.0)) * gl_Position.w;
  gl_PointSize = size;
  shade = color;
}`
const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 shade;
uniform float opacity;
out vec4 result;
void main() { result = vec4(shade.rgb * opacity, opacity); }`

export type PointFrame = {
  /** `defaultProjectionData.mainMatrix` of a custom layer. */
  matrix: ArrayLike<number>
  /** What heights are multiplied by over the map's terrain; null where it has none. */
  terrain: number | null
  /** Metres added to the heights over terrain. */
  offset?: number
  pitch: number
  /** Pixels of the drawing buffer. */
  size: number
  opacity: number
}
type Loaded = { array: WebGLVertexArrayObject; buffer: WebGLBuffer; points: number; used: number }

/** Draws a plan in the context of a MapLibre map. Buffers are made as squares come into view, and the ones longest out of it go first. */
export class PointRenderer {
  private program: WebGLProgram | null = null
  private uniform: Record<string, WebGLUniformLocation | null> = {}
  private loaded = new Map<Tile, Loaded>()
  private frame = 0
  private plan: PointPlan | null = null
  private gl: WebGL2RenderingContext
  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl
    const program = gl.createProgram()
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    } // prettier-ignore
    gl.bindAttribLocation(program, 0, 'place')
    gl.bindAttribLocation(program, 1, 'color')
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('MapPointCloud: ' + gl.getProgramInfoLog(program))
      return
    }
    this.program = program
    for (const name of ['matrix', 'size', 'heights', 'flat2d', 'base', 'opacity'])
      this.uniform[name] = gl.getUniformLocation(program, name)
  }
  show(plan: PointPlan | null) {
    if (plan === this.plan) return
    this.clear()
    this.plan = plan
  }
  /** Returns what it drew, and whether more of it is still to come: a frame loads only so many points. */
  draw({ matrix, terrain, offset = 0, pitch, size, opacity }: PointFrame): {
    shown: number
    inView: number
    more: boolean
  } {
    const { gl, plan, program, uniform } = this
    if (!plan || !program) return { shown: 0, inView: 0, more: false }
    // Over a map with terrain, heights are above the sea as the terrain's are. A tilted map without it is flat, and the
    // cloud stands on it with its lowest point; straight from above a flat map has no heights, so points are in place.
    const flat = terrain === null && pitch < 0.01
    const zFactor = flat ? 0 : plan.perMetre * (terrain ?? 1)
    const base = terrain === null ? plan.low : -offset
    const m = Float64Array.from(matrix)
    for (let row = 0; row < 4; row++) m[12 + row] += m[row] * plan.origin[0] + m[4 + row] * plan.origin[1]
    const chosen = plan.choose({ matrix: m, zFactor, base })
    this.frame++
    for (let row = 0; row < 4; row++) m[8 + row] *= zFactor
    gl.useProgram(program)
    gl.uniformMatrix4fv(uniform.matrix, false, Float32Array.from(m))
    gl.uniform1f(uniform.size, size)
    gl.uniform2f(uniform.heights, plan.low, plan.high)
    gl.uniform1i(uniform.flat2d, flat ? 1 : 0)
    gl.uniform1f(uniform.base, base)
    gl.uniform1f(uniform.opacity, opacity)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.depthMask(true)
    // On a flat map the depths only order this layer's own points.
    if (flat) gl.clear(gl.DEPTH_BUFFER_BIT)
    if (opacity < 1) {
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    } else gl.disable(gl.BLEND)
    let budget = 400_000
    let shown = 0
    let more = false
    for (const { tile, points } of chosen.tiles) {
      let ready = this.loaded.get(tile)
      if ((!ready || ready.points < points) && budget > 0) {
        // Some to spare, so that a small step closer needs nothing new.
        const wanted = Math.min(tile.passing, Math.ceil(points * 1.5))
        budget -= wanted
        this.drop(tile)
        ready = this.load(tile, wanted)
      }
      const now = Math.min(points, ready?.points ?? 0)
      if (now < points) more = true
      if (!ready || !now) continue
      ready.used = this.frame
      gl.bindVertexArray(ready.array)
      gl.drawArrays(gl.POINTS, 0, now)
      shown += now
    }
    gl.bindVertexArray(null)
    if (flat) gl.clear(gl.DEPTH_BUFFER_BIT)
    this.trim()
    return { shown, inView: chosen.inView, more }
  }
  private load(tile: Tile, points: number): Loaded {
    const { gl } = this
    const [array, buffer] = [gl.createVertexArray(), gl.createBuffer()]
    gl.bindVertexArray(array)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, this.plan!.fill(tile, points), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 16, 12)
    const made = { array, buffer, points, used: this.frame }
    this.loaded.set(tile, made)
    return made
  }
  private drop(tile: Tile) {
    const old = this.loaded.get(tile)
    if (!old) return
    this.gl.deleteVertexArray(old.array)
    this.gl.deleteBuffer(old.buffer)
    this.loaded.delete(tile)
  }
  /** Keeps at most about four pictures' worth of points on the graphics card. */
  private trim() {
    let points = 0
    for (const { points: n } of this.loaded.values()) points += n
    const most = Math.max(2_000_000, this.plan!.drawing.limit * 4)
    if (points <= most) return
    for (const [tile, { used, points: n }] of [...this.loaded].sort(([, a], [, b]) => a.used - b.used)) {
      if (points <= most || used === this.frame) return
      this.drop(tile)
      points -= n
    }
  }
  private clear() {
    for (const tile of [...this.loaded.keys()]) this.drop(tile)
  }
  destroy() {
    this.clear()
    this.gl.deleteProgram(this.program)
    this.program = null
  }
}
