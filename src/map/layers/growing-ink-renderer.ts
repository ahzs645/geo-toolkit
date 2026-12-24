/**
 * Draws marks that grow with the map's zoom, on the GPU: the strokes of a growing hatch
 * (`growingHatchTile`) or stamps from a sheet of small drawings (trees, peaks). A tile of level n
 * holds its marks as they are at zoom n − 1 and at zoom n; every frame draws them at the camera's own
 * point between the two, in the vertex shader, so zooming never redraws, blurs or swaps anything.
 *
 * Tiles are asked for as the camera moves. While one is still being made, the level before it is
 * drawn in its place, complete, which is exactly how the tile starts; when it arrives it grows on
 * from there. So nothing goes missing and nothing jumps, however fast the zoom.
 */
import type * as MapLibreGL from 'maplibre-gl'
import {
  GROWING_STROKE_BYTES,
  GROWING_TILE_SIZE,
  inkBalance,
  type GrowingTileId,
} from '../../patterns/growing-hatch.js'

export type GrowingMarks = 'strokes' | 'stamps'

/** Marks of one tile in one buffer: `growingHatchTile`'s strokes, or stamps (`GROWING_STAMP_BYTES`). */
export interface GrowingMarksTile {
  data: ArrayBuffer
  count: number
}

/**
 * Bytes of one stamp, little-endian: 4 Int16 (where it stands, x then y; its size at the level's
 * start and at its end; all in 1/32 CSS pixel from the tile's corner), then 8 bytes: its cell in the
 * sheet, its share of the growth's timing, 1 to mirror it, its place in the tile (x and y, 1/256 of
 * a side), three spare. Stamps are drawn in order: write them north to south.
 */
export const GROWING_STAMP_BYTES = 16

/** Small drawings in equal square cells, row by row. */
export interface StampSheet {
  image: HTMLCanvasElement | ImageBitmap | OffscreenCanvas
  columns: number
  rows: number
  /** The point of a cell that stands on the ground, as shares of its side (default 0.5, 1). */
  anchor?: [number, number]
}

export interface GrowingInkStatus {
  /** Tiles in view asked for and not yet made. */
  drawing: number
  /** The last failure, until a tile is made after it. */
  error: string | null
}

export interface GrowingInkOptions {
  id: string
  marks: GrowingMarks
  /** Makes a tile; null where it holds nothing. Called a few at a time, nearest the centre first. */
  load: (tile: GrowingTileId) => Promise<GrowingMarksTile | null>
  color: string
  opacity: number
  sheet: StampSheet | null
  minLevel: number
  maxLevel: number
  /** Tiles made at once. */
  concurrency: number
  onStatus?: (status: GrowingInkStatus) => void
}

/** How long a tile that arrives late takes to grow into the level its neighbours show, ms. */
const SETTLE_MS = 320
/** Marks can stand this far outside their own tile, CSS pixels. */
const OVERHANG = 96
const MAX_TILES_KEPT = 220
const MAX_COVER = 140
const ATTEMPTS = 3

const PRELUDE = `#version 300 es
precision highp float;
uniform mat4 u_matrix;
uniform float u_growth;
uniform float u_scale;
uniform float u_ratio;
uniform vec4 u_clip;
float ease(float t) { t = clamp(t, 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float grown(float timing) { return ease((u_growth - 0.08 - 0.3 * timing) / 0.62); }
bool clipped(vec2 place) {
  return place.x < u_clip.x || place.y < u_clip.y || place.x >= u_clip.z || place.y >= u_clip.w;
}`

const STROKE_VERTEX = `${PRELUDE}
in vec4 a_a;
in vec4 a_b;
in vec4 a_c;
in vec4 a_meta;
in vec4 a_place;
uniform float u_balance;
out vec2 v_at;
out vec2 v_shape;
const float SEGMENTS = 4.0;
void main() {
  float e = ease(u_growth);
  bool fresh = a_meta.z > 127.0;
  bool thickens = !fresh && a_meta.z > 63.0;
  float g = fresh ? grown(a_meta.w / 256.0) : 1.0;
  float width = fresh ? a_meta.y * (0.35 + 0.65 * g)
    : thickens ? a_meta.y * grown(a_meta.w / 256.0) : mix(a_meta.x, a_meta.y, e);
  width *= u_balance / 64.0;
  if (g <= 0.0 || width < 0.02 || clipped(a_place.xy)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 p0 = mix(a_a.xy, a_b.zw, e) / 32.0;
  vec2 p1 = mix(a_a.zw, a_c.xy, e) / 32.0;
  vec2 p2 = mix(a_b.xy, a_c.zw, e) / 32.0;
  vec2 middle = 0.25 * p0 + 0.5 * p1 + 0.25 * p2;
  p0 = mix(middle, p0, g); p1 = mix(middle, p1, g); p2 = mix(middle, p2, g);
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  float t = float(gl_VertexID >> 1) / SEGMENTS;
  vec2 along = mix(p1 - p0, p2 - p1, t);
  float size = length(along);
  along = size > 1e-4 ? along / size : vec2(0.0, 1.0);
  float reach = (width * 0.5 + 0.75 / u_ratio) / u_scale;
  vec2 at = mix(mix(p0, p1, t), mix(p1, p2, t), t) + vec2(-along.y, along.x) * side * reach;
  float run = distance(p0, p2) * u_scale;
  float where = t * run;
  if (t == 0.0) { at -= along * reach; where = -reach * u_scale; }
  if (t == 1.0) { at += along * reach; where = run + reach * u_scale; }
  v_at = vec2(where, side * reach * u_scale);
  v_shape = vec2(run, width * 0.5);
  gl_Position = u_matrix * vec4(at, 0.0, 1.0);
}`

const STROKE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_at;
in vec2 v_shape;
uniform vec4 u_color;
uniform float u_ratio;
out vec4 color;
void main() {
  // A round-ended line: past either end the distance is to that end.
  float beyond = max(max(-v_at.x, v_at.x - v_shape.x), 0.0);
  float edge = v_shape.y - length(vec2(beyond, v_at.y));
  float cover = clamp(edge * u_ratio + 0.5, 0.0, 1.0) * min(1.0, 2.0 * v_shape.y * u_ratio);
  color = u_color * cover;
}`

const STAMP_VERTEX = `${PRELUDE}
in vec4 a_a;
in vec4 a_meta;
in vec4 a_place;
uniform vec2 u_viewport;
uniform vec4 u_sheet;
out vec2 v_uv;
void main() {
  float e = ease(u_growth);
  float size = (a_a.z == 0.0 ? a_a.w * grown(a_meta.y / 256.0) : mix(a_a.z, a_a.w, e)) / 32.0;
  if (size < 0.5 || clipped(vec2(a_meta.w, a_place.x))) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  vec4 at = u_matrix * vec4(a_a.xy / 32.0, 0.0, 1.0);
  vec2 offset = (corner - u_sheet.zw) * size;
  // Upright on the screen whichever way the map is turned.
  at.xy += vec2(offset.x, -offset.y) * 2.0 / u_viewport * at.w;
  gl_Position = at;
  float cell = a_meta.x;
  vec2 place = vec2(mod(cell, u_sheet.x), floor(cell / u_sheet.x));
  vec2 uv = vec2(a_meta.z > 0.5 ? 1.0 - corner.x : corner.x, corner.y);
  v_uv = (place + uv) / u_sheet.xy;
}`

const STAMP_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_image;
uniform float u_alpha;
out vec4 color;
void main() { color = texture(u_image, v_uv, -0.5) * u_alpha; }`

type Entry = {
  id: GrowingTileId
  state: 'loading' | 'ready' | 'failed'
  attempts: number
  retryAt: number
  tile: GrowingMarksTile | null
  vao: WebGLVertexArrayObject | null
  buffer: WebGLBuffer | null
  /** Growth on screen while the tile catches up with the zoom; null once it follows it. */
  shown: number | null
  /** Fade of a tile that had nothing before it. */
  alpha: number
  used: number
  drawn: boolean
}
type Program = { program: WebGLProgram; uniforms: Map<string, WebGLUniformLocation | null> }

const keyOf = ({ z, x, y }: GrowingTileId) => `${z}/${x}/${y}`

export function parseInkColor(hex: string): [number, number, number] {
  const value = /^#([0-9a-f]{6})$/i.exec(hex)
  const n = value ? parseInt(value[1], 16) : 0
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

/** The level a zoom draws and how far through it the zoom is. */
export function growingLevel(zoom: number, minLevel: number, maxLevel: number): { level: number; growth: number } {
  const level = Math.max(minLevel, Math.min(maxLevel, Math.ceil(zoom - 1e-6)))
  return { level, growth: Math.max(0, Math.min(1, zoom - (level - 1))) }
}

/** The tiles of a level that hold marks in view, nearest the centre first. `box` is in the unit square. */
export function growingCover(
  box: readonly [number, number, number, number],
  level: number,
  marginUnits: number,
  limit = MAX_COVER,
): GrowingTileId[] {
  const n = 2 ** level
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v * n)))
  const x0 = clamp(box[0] - marginUnits)
  const x1 = clamp(box[2] + marginUnits)
  const y0 = clamp(box[1] - marginUnits)
  const y1 = clamp(box[3] + marginUnits)
  const cx = ((box[0] + box[2]) / 2) * n - 0.5
  const cy = ((box[1] + box[3]) / 2) * n - 0.5
  // A tilted view can reach the horizon: look only as far as the limit could be spent.
  const reach = Math.ceil(Math.sqrt(limit)) + 1
  const out: (GrowingTileId & { d: number })[] = []
  for (let y = Math.max(y0, Math.floor(cy) - reach); y <= Math.min(y1, Math.ceil(cy) + reach); y++)
    for (let x = Math.max(x0, Math.floor(cx) - reach); x <= Math.min(x1, Math.ceil(cx) + reach); x++)
      out.push({ z: level, x, y, d: (x - cx) ** 2 + (y - cy) ** 2 })
  return out
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map(({ z, x, y }) => ({ z, x, y }))
}

export interface GrowingInkLayer extends MapLibreGL.CustomLayerInterface {
  /** Changes how the marks look; no tile is made again. */
  style(change: Partial<Pick<GrowingInkOptions, 'color' | 'opacity' | 'sheet' | 'onStatus'>>): void
  /** New marks: tiles are made again by `load`, and the old ones stay until each is replaced. */
  reload(load: GrowingInkOptions['load']): void
  /** For tests and measurements: tiles held, being made, and drawn in the last frame. */
  counts(): { ready: number; loading: number; drawn: number; fallback: number }
}

export function createGrowingInkLayer(options: GrowingInkOptions): GrowingInkLayer {
  const { marks, minLevel, maxLevel } = options
  let { load, color, opacity, sheet, onStatus } = options
  let map: MapLibreGL.Map | null = null
  let gl: WebGL2RenderingContext | null = null
  let program: Program | null = null
  let texture: WebGLTexture | null = null
  let textureOf: StampSheet | null = null
  let store = new Map<string, Entry>()
  /** The marks before the last `reload`, drawn until the new ones are in. */
  let previous: Map<string, Entry> | null = null
  let generation = 0
  let loading = 0
  let frame = 0
  let lastTime = 0
  let error: string | null = null
  let reported = ''
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let drawnCount = 0
  let fallbackCount = 0
  let stood = new Map<string, 'before' | 'after'>()
  /** The tiles whose ground the last frame left empty: only these fade in when they arrive. */
  let bare = new Set<string>()
  const matrix = new Float32Array(16)
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  function compile(context: WebGL2RenderingContext): Program {
    const make = (type: number, source: string) => {
      const shader = context.createShader(type)!
      context.shaderSource(shader, source)
      context.compileShader(shader)
      if (!context.getShaderParameter(shader, context.COMPILE_STATUS) && !context.isContextLost())
        throw new Error(context.getShaderInfoLog(shader) ?? 'The ink shader failed to compile.')
      return shader
    }
    const built = context.createProgram()!
    const vertex = make(context.VERTEX_SHADER, marks === 'strokes' ? STROKE_VERTEX : STAMP_VERTEX)
    const fragment = make(context.FRAGMENT_SHADER, marks === 'strokes' ? STROKE_FRAGMENT : STAMP_FRAGMENT)
    context.attachShader(built, vertex)
    context.attachShader(built, fragment)
    ;['a_a', 'a_b', 'a_c', 'a_meta', 'a_place'].forEach((name, i) => context.bindAttribLocation(built, i, name))
    context.linkProgram(built)
    if (!context.getProgramParameter(built, context.LINK_STATUS) && !context.isContextLost())
      throw new Error(context.getProgramInfoLog(built) ?? 'The ink shader failed to link.')
    context.deleteShader(vertex)
    context.deleteShader(fragment)
    return { program: built, uniforms: new Map() }
  }
  const uniform = (name: string) => {
    if (!program!.uniforms.has(name)) program!.uniforms.set(name, gl!.getUniformLocation(program!.program, name))
    return program!.uniforms.get(name)!
  }

  function upload(entry: Entry) {
    const context = gl!
    entry.vao = context.createVertexArray()
    entry.buffer = context.createBuffer()
    context.bindVertexArray(entry.vao)
    context.bindBuffer(context.ARRAY_BUFFER, entry.buffer)
    context.bufferData(context.ARRAY_BUFFER, entry.tile!.data, context.STATIC_DRAW)
    const strokes = marks === 'strokes'
    const stride = strokes ? GROWING_STROKE_BYTES : GROWING_STAMP_BYTES
    const attribute = (index: number, type: number, offset: number) => {
      context.enableVertexAttribArray(index)
      context.vertexAttribPointer(index, 4, type, false, stride, offset)
      context.vertexAttribDivisor(index, 1)
    }
    attribute(0, context.SHORT, 0)
    if (strokes) {
      attribute(1, context.SHORT, 8)
      attribute(2, context.SHORT, 16)
    }
    attribute(3, context.UNSIGNED_BYTE, strokes ? 24 : 8)
    attribute(4, context.UNSIGNED_BYTE, strokes ? 28 : 12)
    context.bindVertexArray(null)
    context.bindBuffer(context.ARRAY_BUFFER, null)
    // The GPU has it now.
    entry.tile = { data: new ArrayBuffer(0), count: entry.tile!.count }
  }
  function release(entry: Entry) {
    if (entry.vao) gl?.deleteVertexArray(entry.vao)
    if (entry.buffer) gl?.deleteBuffer(entry.buffer)
    entry.vao = null
    entry.buffer = null
  }

  /** Tiles to make, the most needed first; the last frame's list, so a tile left behind is never made. */
  let wanted: GrowingTileId[] = []
  const missing = (id: GrowingTileId) => {
    const entry = store.get(keyOf(id))
    return !entry || (entry.state === 'failed' && entry.attempts < ATTEMPTS && performance.now() >= entry.retryAt)
  }

  /** Starts tiles as places come free, without waiting for the next frame. */
  function pump() {
    while (loading < options.concurrency) {
      const id = wanted.shift()
      if (!id) return
      if (missing(id)) make(id)
    }
  }

  function make(id: GrowingTileId) {
    const key = keyOf(id)
    let entry = store.get(key)
    if (!entry) {
      entry = {
        id,
        state: 'loading',
        attempts: 0,
        retryAt: 0,
        tile: null,
        vao: null,
        buffer: null,
        shown: 0,
        alpha: 0,
        used: frame,
        drawn: false,
      }
      store.set(key, entry)
    }
    entry.state = 'loading'
    entry.attempts++
    loading++
    const mine = generation
    const target = entry
    load(id)
      .then(
        (tile) => {
          if (mine !== generation) return
          target.tile = tile && tile.count > 0 ? tile : null
          target.state = 'ready'
          error = null
        },
        (reason: unknown) => {
          if (mine !== generation) return
          target.state = 'failed'
          target.retryAt = performance.now() + 700 * target.attempts
          error = reason instanceof Error ? reason.message : String(reason)
          retryTimer ??= setTimeout(() => {
            retryTimer = null
            map?.triggerRepaint()
          }, 750 * target.attempts)
        },
      )
      .finally(() => {
        if (mine !== generation) return
        loading--
        pump()
        map?.triggerRepaint()
      })
  }

  function evict() {
    if (store.size <= MAX_TILES_KEPT) return
    const old = [...store.entries()]
      .filter(([, e]) => e.used < frame && e.state !== 'loading')
      .sort((a, b) => a[1].used - b[1].used)
    for (const [key, entry] of old.slice(0, store.size - MAX_TILES_KEPT)) {
      release(entry)
      store.delete(key)
    }
  }

  function report(waiting: number) {
    const key = `${waiting}|${error}`
    if (key === reported) return
    reported = key
    onStatus?.({ drawing: waiting, error })
  }

  function drawEntry(
    entry: Entry,
    main: ArrayLike<number>,
    zoom: number,
    growth: number,
    clip: readonly number[],
    alpha: number,
  ) {
    entry.used = frame
    if (!entry.tile || !entry.tile.count) return
    const context = gl!
    if (!entry.vao) upload(entry)
    const { z, x, y } = entry.id
    const side = 1 / 2 ** z
    const unit = side / GROWING_TILE_SIZE
    // The tile's own matrix, multiplied in double precision: at street zooms a Float32 matrix of the
    // whole world is off by pixels.
    for (let row = 0; row < 4; row++) {
      matrix[row] = main[row] * unit
      matrix[4 + row] = main[4 + row] * unit
      matrix[8 + row] = main[8 + row]
      matrix[12 + row] = main[row] * x * side + main[4 + row] * y * side + main[12 + row]
    }
    context.uniformMatrix4fv(uniform('u_matrix'), false, matrix)
    context.uniform1f(uniform('u_growth'), growth)
    context.uniform1f(uniform('u_scale'), 2 ** (zoom - z))
    context.uniform4f(uniform('u_clip'), clip[0], clip[1], clip[2], clip[3])
    if (marks === 'strokes') {
      const [r, g, b] = parseInkColor(color)
      const a = opacity * alpha
      context.uniform1f(uniform('u_balance'), inkBalance(growth))
      context.uniform4f(uniform('u_color'), r * a, g * a, b * a, a)
    } else context.uniform1f(uniform('u_alpha'), opacity * alpha)
    context.bindVertexArray(entry.vao)
    context.drawArraysInstanced(context.TRIANGLE_STRIP, 0, marks === 'strokes' ? 10 : 4, entry.tile.count)
    drawnCount++
  }

  const WHOLE = [0, 0, 256, 256] as const
  const ready = (from: Map<string, Entry> | null, id: GrowingTileId) => {
    const entry = from?.get(keyOf(id))
    return entry?.state === 'ready' ? entry : null
  }
  /** The nearest level before a missing tile, drawn complete over the tile's own ground. */
  function drawBefore(id: GrowingTileId, main: ArrayLike<number>, zoom: number): boolean {
    for (let up = 1; up <= 6 && id.z - up >= minLevel; up++) {
      const n = 2 ** up
      const ancestorId = { z: id.z - up, x: Math.floor(id.x / n), y: Math.floor(id.y / n) }
      const ancestor = ready(store, ancestorId) ?? ready(previous, ancestorId)
      if (!ancestor) continue
      const side = 256 / n
      const cx = (id.x - ancestorId.x * n) * side
      const cy = (id.y - ancestorId.y * n) * side
      drawEntry(ancestor, main, zoom, 1, [cx, cy, cx + side, cy + side], 1)
      fallbackCount++
      return true
    }
    return false
  }
  const childrenOf = ({ z, x, y }: GrowingTileId): GrowingTileId[] =>
    [0, 1, 2, 3].map((k) => ({ z: z + 1, x: x * 2 + (k & 1), y: y * 2 + (k >> 1) }))

  function setTexture() {
    const context = gl!
    if (!sheet) return
    if (textureOf !== sheet) {
      if (texture) context.deleteTexture(texture)
      texture = context.createTexture()
      textureOf = sheet
      context.activeTexture(context.TEXTURE0)
      context.bindTexture(context.TEXTURE_2D, texture)
      context.pixelStorei(context.UNPACK_FLIP_Y_WEBGL, false)
      context.pixelStorei(context.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      context.texImage2D(
        context.TEXTURE_2D,
        0,
        context.RGBA,
        context.RGBA,
        context.UNSIGNED_BYTE,
        sheet.image as TexImageSource,
      )
      context.generateMipmap(context.TEXTURE_2D)
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR_MIPMAP_LINEAR)
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR)
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE)
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE)
    }
    context.activeTexture(context.TEXTURE0)
    context.bindTexture(context.TEXTURE_2D, texture)
    context.uniform1i(uniform('u_image'), 0)
    const [ax, ay] = sheet.anchor ?? [0.5, 1]
    context.uniform4f(uniform('u_sheet'), sheet.columns, sheet.rows, ax, ay)
  }

  return {
    id: options.id,
    type: 'custom',
    renderingMode: '2d',
    onAdd(target, context) {
      map = target
      gl = context as WebGL2RenderingContext
      program = compile(gl)
    },
    onRemove() {
      for (const entry of store.values()) release(entry)
      for (const entry of previous?.values() ?? []) release(entry)
      if (texture) gl?.deleteTexture(texture)
      if (program) gl?.deleteProgram(program.program)
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = null
      generation++
      loading = 0
      wanted = []
      store = new Map()
      previous = null
      texture = null
      textureOf = null
      program = null
      gl = null
      map = null
    },
    render(_context, args) {
      if (!gl || !map || !program || (marks === 'stamps' && !sheet)) return
      const main = args.defaultProjectionData?.mainMatrix as ArrayLike<number> | undefined
      if (!main) return
      frame++
      const now = performance.now()
      const elapsed = Math.min(100, now - lastTime)
      lastTime = now
      drawnCount = 0
      fallbackCount = 0
      const zoom = map.getZoom()
      const { level, growth } = growingLevel(zoom, minLevel, maxLevel)
      const bounds = map.getBounds()
      const unitY = (lat: number) => {
        const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180)
        return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
      }
      const box = [
        (bounds.getWest() + 180) / 360,
        unitY(bounds.getNorth()),
        (bounds.getEast() + 180) / 360,
        unitY(bounds.getSouth()),
      ] as const
      const cover = growingCover(box, level, OVERHANG / (512 * 2 ** level))
      gl.useProgram(program.program)
      gl.disable(gl.DEPTH_TEST)
      gl.disable(gl.STENCIL_TEST)
      gl.disable(gl.CULL_FACE)
      gl.enable(gl.BLEND)
      gl.blendEquation(gl.FUNC_ADD)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      const canvas = map.getCanvas()
      const ratio = canvas.width / Math.max(1, canvas.clientWidth)
      gl.uniform1f(uniform('u_ratio'), ratio)
      if (marks === 'stamps') {
        gl.uniform2f(uniform('u_viewport'), canvas.width / ratio, canvas.height / ratio)
        setTexture()
      }

      let waiting = 0
      let moving = false
      const stand = new Map<string, 'before' | 'after'>()
      const empty = new Set<string>()
      // Stamps overlap southwards, so tiles are drawn north to south.
      const order = marks === 'stamps' ? [...cover].sort((a, b) => a.y - b.y || a.x - b.x) : cover
      for (const id of order) {
        const key = keyOf(id)
        const entry = store.get(key)
        if (entry?.state === 'ready') {
          if (!entry.drawn) {
            entry.drawn = true
            const was = stood.get(key)
            // From the level before it a tile starts at its beginning; from the level after, at its end.
            // One made ahead takes over ground that another level, or a previous set, has covered: it
            // stands whole at once, or crossing a zoom level would blank the view and fade it in again.
            const wasBare = bare.has(key) && !still
            entry.shown = was === 'after' ? 1 : was === 'before' || wasBare ? 0 : null
            entry.alpha = wasBare ? 0 : 1
          }
          if (entry.alpha < 1) entry.alpha = Math.min(1, entry.alpha + elapsed / (SETTLE_MS * 0.7))
          if (entry.shown !== null) {
            const step = elapsed / SETTLE_MS
            const gap = growth - entry.shown
            if (Math.abs(gap) <= step || still) entry.shown = null
            else entry.shown += Math.sign(gap) * step
          }
          if (entry.shown !== null || entry.alpha < 1) moving = true
          drawEntry(entry, main, zoom, entry.shown ?? growth, WHOLE, entry.alpha)
          continue
        }
        if (entry) entry.used = frame
        if (entry?.state !== 'failed' || entry.attempts < ATTEMPTS) waiting++
        const old = ready(previous, id)
        if (old) {
          drawEntry(old, main, zoom, growth, WHOLE, 1)
          continue
        }
        const children = childrenOf(id)
        if (children.some((child) => ready(store, child))) {
          for (const child of children) {
            const own = ready(store, child)
            if (own) drawEntry(own, main, zoom, 0, WHOLE, 1)
            else drawBefore(child, main, zoom)
          }
          stand.set(key, 'after')
        } else if (drawBefore(id, main, zoom)) stand.set(key, 'before')
        else empty.add(key)
      }
      stood = stand
      bare = empty
      gl.bindVertexArray(null)

      // What is in view first, then the level before it (a zoom out) and the level after (a zoom in).
      wanted = cover.filter(missing)
      if (level > minLevel) wanted.push(...growingCover(box, level - 1, 0).filter(missing))
      if (level < maxLevel && growth > 0.4) wanted.push(...growingCover(box, level + 1, 0, 48).filter(missing))
      pump()
      if (previous && waiting === 0) {
        for (const entry of previous.values()) release(entry)
        previous = null
      }
      evict()
      report(waiting)
      if (moving) map.triggerRepaint()
    },
    style(change) {
      if (change.color !== undefined) color = change.color
      if (change.opacity !== undefined) opacity = change.opacity
      if (change.sheet !== undefined) sheet = change.sheet
      if ('onStatus' in change) onStatus = change.onStatus
      map?.triggerRepaint()
    },
    reload(next) {
      load = next
      generation++
      loading = 0
      wanted = []
      // Reloaded again before the last finished: keep the most complete set, the older one.
      if (previous) for (const entry of store.values()) release(entry)
      else previous = store
      store = new Map()
      map?.triggerRepaint()
    },
    counts: () => ({
      ready: [...store.values()].filter((e) => e.state === 'ready').length,
      loading,
      drawn: drawnCount,
      fallback: fallbackCount,
    }),
  }
}
