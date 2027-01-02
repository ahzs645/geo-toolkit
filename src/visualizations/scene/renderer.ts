import { sceneLighting } from './lighting.js'
import { coveredWalls } from './walls.js'
import { voxelSurface } from './surface.js'
import { batchSize, sceneProgram, sceneTextureRows } from './shader.js'
import { pixelsPerMetre, sceneView, type SceneView } from './camera.js'
import { pointSpacing, type SpacingGrid } from './spacing.js'
import type { PointSceneProps, SceneGeometry, SceneTile } from './types.js'

const maxPickRadius = 24
/** At most a 49×49 readback even on high density screens. A zero tolerance preserves raster gaps. */
export function pickRadiusPixels(radius: number | undefined, touch: boolean, density: number) {
  const css = radius !== undefined && Number.isFinite(radius) && radius >= 0 ? Math.min(12, radius) : touch ? 10 : 4
  return Math.min(maxPickRadius, Math.ceil(css * density))
}

// Each instance draws a row of the two data textures as boxes. Batching avoids a separate
// driver instance per cell, which matters on software GL. Reflect the three visible faces
// toward the eye so even a fully solid, opaque column needs only six triangles.
// Each group of four rows defines one face's XYZ corners and multiplier for its colour.
const faceVertices = [
  [0.5, -0.5, -0.5, 0.83],
  [0.5, 0.5, -0.5, 0.83],
  [0.5, -0.5, 0.5, 0.83],
  [0.5, 0.5, 0.5, 0.83],
  [-0.5, 0.5, -0.5, 0.68],
  [-0.5, 0.5, 0.5, 0.68],
  [0.5, 0.5, -0.5, 0.68],
  [0.5, 0.5, 0.5, 0.68],
  [-0.5, -0.5, 0.5, 1],
  [0.5, -0.5, 0.5, 1],
  [-0.5, 0.5, 0.5, 1],
  [0.5, 0.5, 0.5, 1],
].flat()
const corners = Float32Array.from(
  { length: batchSize * faceVertices.length },
  (_, i) => faceVertices[i % faceVertices.length],
)
const faceIndices = [0, 1, 3, 0, 3, 2]
const indices = Uint16Array.from({ length: batchSize * 18 }, (_, i) => faceIndices[i % 6] + Math.floor(i / 6) * 4)

export const pointPreviewLimit = 16000
/** Points that fill their gaps would jump to a larger size with so few, so more of them stay. */
export const filledPreviewLimit = 6 * pointPreviewLimit

/** A point this many times as wide as its distance to the next covers nearly all of what is behind it. */
const OVERLAP = 1.7
/** The widest that a point grows to fill a gap, in CSS pixels. */
const WIDEST = 36
/** One in so many points of a tile is drawn during a gesture. A vertex array steps 255 bytes at the most. */
const TILE_PREVIEW = 21
const FILLED_TILE_PREVIEW = 4

/** Whether a scene has so many points that only some are drawn during a gesture. */
export function isDense({
  positions,
  voxelSize,
  overlayPoints,
  tiles,
  fillGaps,
}: Pick<PointSceneProps, 'positions' | 'voxelSize' | 'overlayPoints' | 'tiles' | 'fillGaps'>) {
  const limit = 3 * (fillGaps ? filledPreviewLimit : pointPreviewLimit)
  return (
    positions.length > (voxelSize ? 3 * 4000 : limit) ||
    (overlayPoints?.positions.length ?? 0) > limit ||
    (tiles?.reduce((sum, tile) => sum + tile.positions.length, 0) ?? 0) > limit
  )
}

/** What a painter needs to know of a scene. The camera is in the view. */
export type PaintedScene = Omit<PointSceneProps, 'camera' | 'onCameraChange' | 'label' | 'fieldOfView'> & {
  relief?: SceneRelief
}

/** One repeatable sample per interval of the original attribute buffers. Vary the phase on regular grids. */
export function previewIndices(count: number, limit = pointPreviewLimit) {
  const shown = Math.min(count, limit)
  return Uint32Array.from({ length: shown }, (_, i) => {
    const lo = Math.floor((i * count) / shown)
    const hi = Math.floor(((i + 1) * count) / shown)
    return lo + Math.floor(((hi - lo) * ((i * 4051) % 8192)) / 8192)
  })
}

/** A primitive's vertices all carry the same integer ID. Reserve zero for occluders and empty pixels. */
export function primitiveIds(pickIndices: Int32Array, vertices: number) {
  const ids = new Uint32Array(pickIndices.length * vertices)
  for (let i = 0; i < pickIndices.length; i++) {
    const id = pickIndices[i] + 1
    if (id < 0) throw Error('Pick indices must be non-negative or -1.')
    for (let j = 0; j < vertices; j++) ids[i * vertices + j] = id
  }
  return ids
}

/** IDs are one-based and encoded little-endian. The depth test already resolved overlapping glyphs. */
export function nearestId(pixels: Uint8Array, radius: number): number | null {
  let best = radius * radius + 1,
    hit: number | null = null
  let i = 0
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++, i += 4) {
      const d = x * x + y * y
      if (d >= best) continue
      const id = pixels[i] + 256 * pixels[i + 1] + 65536 * pixels[i + 2] + 16777216 * pixels[i + 3]
      if (id !== 0) {
        hit = id - 1
        best = d
      }
    }
  }
  return hit
}

/** Ground heights on a grid, row by row from the south-west corner. What is drawn stands on it. */
export interface SceneRelief {
  /** Metres. Replace the array when they change. */
  heights: Float32Array
  columns: number
  rows: number
  /** Where the first and last cells' centres are, in local metres: west, south, east, north. */
  box: readonly [number, number, number, number]
}

export function sceneRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, depth: true })
  if (!gl) throw Error('This 3D view needs WebGL 2. Enable hardware acceleration or try another browser.')
  const painter = scenePainter(gl)
  const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE))
  return {
    render(props: PointSceneProps, preview = false) {
      const width = canvas.clientWidth,
        height = canvas.clientHeight
      if (!width || !height || gl.isContextLost()) return null
      const density = Math.min(
        window.devicePixelRatio || 1,
        2,
        maxSize / Math.max(width, height),
        Math.sqrt(8_000_000 / (width * height)),
      )
      const w = Math.max(1, Math.round(width * density)),
        h = Math.max(1, Math.round(height * density))
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      const view = sceneView(props, width, height)
      gl.viewport(0, 0, w, h)
      painter.render(props, view, preview)
      return view
    },
    pick: painter.pick,
    release: painter.release,
  }
}

/**
 * Draws a scene from any view. With `onMap` the context belongs to a map: it is asked for only while the map draws, sets
 * all the state it relies on, and leaves what the map has drawn in place.
 */
export function scenePainter(gl: WebGL2RenderingContext, onMap = false) {
  const canvas = gl.canvas
  const cleanup: (() => void)[] = []
  const release = () => {
    if (!onMap) {
      gl.bindVertexArray(null)
      gl.useProgram(null)
    }
    for (const remove of cleanup.splice(0).reverse()) remove()
  }
  function retain<T>(resource: T | null, free: (value: T) => void) {
    if (!resource) throw Error('Could not allocate WebGL resources for this view.')
    cleanup.push(() => free(resource))
    return resource
  }
  try {
    const program = retain(sceneProgram(gl), (p) => gl.deleteProgram(p))
    const uniform = (name: string) => gl.getUniformLocation(program, name)
    const uniforms = {
      projection: uniform('projection'),
      origin: uniform('origin'),
      faces: uniform('faces'),
      diameter: uniform('diameter'),
      voxelSize: uniform('voxelSize'),
      round: uniform('roundPoints'),
      rounded: uniform('rounded'),
      thinned: uniform('thinned'),
      kind: uniform('kind'),
      picking: uniform('picking'),
      behind: uniform('behind'),
      selected: uniform('selected'),
      previewStride: uniform('previewStride'),
      eye: uniform('eye'),
      onRelief: uniform('onRelief'),
      reliefFrame: uniform('reliefFrame'),
      grow: uniform('grow'),
      spacingLow: uniform('spacingLow'),
      spacingScale: uniform('spacingScale'),
      firstId: uniform('firstId'),
    }
    const maxPoint = (gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]
    const vao = retain(gl.createVertexArray(), (a) => gl.deleteVertexArray(a))
    const buffer = () => retain(gl.createBuffer(), (b) => gl.deleteBuffer(b))
    gl.bindVertexArray(vao)
    const boxElements = buffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boxElements)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer())
    gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW)
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0)
    const noId = () => gl.vertexAttribI4ui(3, 0, 0, 0, 0)
    noId()
    gl.useProgram(program)
    gl.uniform4fv(uniform('exposedCorners[0]'), faceVertices)
    const textures: [unit: number, texture: WebGLTexture][] = []
    const bindTexture = (unit: number, name: string) => {
      const texture = retain(gl.createTexture(), (t) => gl.deleteTexture(t))
      textures.push([unit, texture])
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.uniform1i(uniform(name), unit)
    }
    bindTexture(0, 'centres')
    bindTexture(1, 'colors')
    bindTexture(2, 'walls')
    // The lighting uses units 3 and 4.
    bindTexture(5, 'relief')
    const density = retain(gl.createTexture(), (t) => gl.deleteTexture(t))
    const bindDensity = () => {
      gl.activeTexture(gl.TEXTURE6)
      gl.bindTexture(gl.TEXTURE_3D, density)
    }
    bindDensity()
    gl.uniform1i(uniform('spacing'), 6)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R])
      gl.texParameteri(gl.TEXTURE_3D, side, gl.CLAMP_TO_EDGE)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 4, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array(4))
    let measure: ReturnType<typeof pointSpacing> | undefined
    let lastSpacing: SpacingGrid | undefined
    const growPoints = (props: PaintedScene, view: SceneView, ratio: number) => {
      if (!props.fillGaps) {
        gl.uniform3f(uniforms.grow, 0, 0, 0)
        measure = undefined
        return
      }
      measure ??= pointSpacing()
      const sets = [
        ...(props.voxelSize ? [] : [props.positions]),
        ...(props.overlayPoints ? [props.overlayPoints.positions] : []),
        ...(props.tiles ?? []).map((tile) => tile.positions),
      ]
      const grid = measure(props.bounds, sets)
      if (grid !== lastSpacing) {
        bindDensity()
        const [width, height, depth] = grid.size
        // A map leaves this on after an image, and it is not allowed for a texture with depth.
        const premultiplied = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) as boolean
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, width, height, depth, 0, gl.RED, gl.UNSIGNED_BYTE, grid.values)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiplied)
        lastSpacing = grid
      }
      gl.uniform3fv(uniforms.spacingLow, grid.low)
      gl.uniform3fv(uniforms.spacingScale, grid.scale)
      const scale = Math.min(4, Math.max(0.25, props.fillScale || 1))
      gl.uniform1i(uniforms.rounded, +(props.fillGaps !== 'flat'))
      gl.uniform3f(
        uniforms.grow,
        OVERLAP * scale * grid.cell,
        pixelsPerMetre(view) * ratio,
        Math.min(maxPoint, WIDEST * ratio),
      )
    }
    let lastRelief: Float32Array | undefined
    const standOn = (relief: SceneRelief | undefined) => {
      gl.uniform1i(uniforms.onRelief, +!!relief)
      if (!relief) return
      const { heights, columns, rows, box } = relief
      if (heights.length !== columns * rows || columns < 2 || rows < 2 || !heights.every(Number.isFinite))
        throw Error('Provide one finite ground height per cell, on two rows and columns at least.')
      const [west, south, east, north] = box
      gl.uniform4f(uniforms.reliefFrame, west, south, (columns - 1) / (east - west), (rows - 1) / (north - south))
      if (heights === lastRelief) return
      gl.activeTexture(gl.TEXTURE5)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, columns, rows, 0, gl.RED, gl.FLOAT, heights)
      lastRelief = heights
    }
    const ownState = () => {
      for (const [unit, texture] of textures) {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, texture)
      }
      bindDensity()
      for (const feature of [gl.BLEND, gl.CULL_FACE, gl.STENCIL_TEST, gl.DITHER]) gl.disable(feature)
      gl.colorMask(true, true, true, true)
      gl.depthMask(true)
      gl.depthFunc(gl.LEQUAL)
      gl.clearColor(0, 0, 0, 0)
      gl.clearDepth(1)
      noId()
    }
    const useWalls = uniform('useWalls')
    let lastSize: number | undefined
    let surface: ReturnType<typeof voxelSurface> | undefined
    let exposed: WebGLBuffer | undefined
    let previousFaces: Uint32Array | undefined
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    let lastPosition: Float32Array | undefined, lastHeight: Float32Array | undefined, lastColor: Uint8Array | undefined
    const upload = ({ positions, colors, columnHeights, voxelSize }: PaintedScene) => {
      const count = positions.length / 3
      if (!Number.isInteger(count) || positions.length !== colors.length)
        throw Error('Provide one XYZ and one RGB triplet per point.')
      const rows = sceneTextureRows(count, maxTextureSize)
      if (columnHeights && (!voxelSize || columnHeights.length !== count))
        throw Error('Columns need a voxel size and one height per centre.')
      if (positions !== lastPosition || columnHeights !== lastHeight || voxelSize !== lastSize) {
        // An error that something else on the map left behind is not about this upload.
        if (onMap) gl.getError()
        surface = undefined
        if (exposed && previousFaces) {
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, exposed)
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, 0, gl.STATIC_DRAW)
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boxElements)
          previousFaces = undefined
        }
        // A texel holds XYZ and optional column height. Negative heights mark the unused tail of a batch.
        const data = new Float32Array(rows * batchSize * 4)
        for (let i = 0; i < count; i++) {
          const x = positions[3 * i],
            y = positions[3 * i + 1],
            z = positions[3 * i + 2],
            h = columnHeights?.[i] ?? 0
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
            throw Error('Scene coordinates must be finite.')
          if (columnHeights && (!Number.isFinite(h) || h <= 0))
            throw Error('Column heights must be positive and finite.')
          data[i * 4] = x
          data[i * 4 + 1] = y
          data[i * 4 + 2] = z
          data[i * 4 + 3] = h
        }
        data.fill(-1, count * 4)
        gl.activeTexture(gl.TEXTURE0)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, batchSize, rows, 0, gl.RGBA, gl.FLOAT, data)
        if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL could not load the scene coordinates.')
        // Remove hidden column walls from the fill workload. Points, voxels and sparse inputs bypass this.
        const walls =
          voxelSize && columnHeights && count > 256
            ? coveredWalls(positions, columnHeights, voxelSize, rows * batchSize)
            : null
        gl.uniform1i(useWalls, +!!walls)
        gl.activeTexture(gl.TEXTURE2)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA32F,
          walls ? batchSize : 1,
          walls ? rows : 1,
          0,
          gl.RGBA,
          gl.FLOAT,
          walls,
        )
        if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL could not prepare the column sides.')
        lastSize = voxelSize
        lastPosition = positions
        lastHeight = columnHeights
      }
      if (colors !== lastColor) {
        const data = new Uint8Array(rows * batchSize * 3)
        data.set(colors)
        gl.activeTexture(gl.TEXTURE1)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, batchSize, rows, 0, gl.RGB, gl.UNSIGNED_BYTE, data)
        if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL could not load the scene colours.')
        lastColor = colors
      }
      return { count, rows }
    }

    // A tiny pick target reuses the exact scene draw, with an offset viewport instead of a full-size ID texture.
    const pickSize = maxPickRadius * 2 + 1
    const target = retain(gl.createFramebuffer(), (f) => gl.deleteFramebuffer(f))
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    for (const [attachment, format] of [
      [gl.COLOR_ATTACHMENT0, gl.RGBA8],
      [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24],
    ]) {
      const renderbuffer = retain(gl.createRenderbuffer(), (r) => gl.deleteRenderbuffer(r))
      gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer)
      gl.renderbufferStorage(gl.RENDERBUFFER, format, pickSize, pickSize)
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, renderbuffer)
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('WebGL could not prepare point selection.')
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    ownState()

    type VertexData = Float32Array | Uint8Array | Uint32Array
    const attribute = (slot: number) => {
      const gpu = buffer()
      let previous: VertexData | undefined
      return (data?: VertexData) => {
        if (!data && !previous) return
        gl.bindBuffer(gl.ARRAY_BUFFER, gpu)
        if (data !== previous) {
          if (data instanceof Float32Array) {
            for (let i = 0; i < data.length; i++) {
              if (!Number.isFinite(data[i])) throw Error('Scene coordinates and heights must be finite.')
            }
          }
          if (data) gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
          else gl.bufferData(gl.ARRAY_BUFFER, 0, gl.STATIC_DRAW)
          if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL could not load the geometry. Try fewer points.')
          previous = data
        }
        if (data instanceof Uint32Array) gl.vertexAttribIPointer(slot, 1, gl.UNSIGNED_INT, 0, 0)
        else if (data) gl.vertexAttribPointer(slot, 3, slot === 1 ? gl.UNSIGNED_BYTE : gl.FLOAT, slot === 1, 0, 0)
      }
    }
    const geometry = (vertices: number) => {
      const position = attribute(0),
        color = attribute(1),
        id = attribute(3)
      let lastIndices: Int32Array | undefined
      let ids: Uint32Array | undefined
      return (data?: SceneGeometry) => {
        if (data && (data.positions.length % (3 * vertices) || data.positions.length !== data.colors.length))
          throw Error('Provide one XYZ and one RGB triplet per vertex, grouped into complete primitives.')
        if (data?.pickIndices && data.pickIndices.length !== data.positions.length / (3 * vertices))
          throw Error('Provide one pick index per overlay point, line segment or triangle.')
        if (data?.pickIndices !== lastIndices) {
          ids = data?.pickIndices && primitiveIds(data.pickIndices, vertices)
          lastIndices = data?.pickIndices
        }
        position(data?.positions)
        color(data?.colors)
        id(ids)
        if (ids) gl.enableVertexAttribArray(3)
        else gl.disableVertexAttribArray(3)
        return (data?.positions.length ?? 0) / 3
      }
    }
    const lines = geometry(2),
      triangles = geometry(3)
    let points: ReturnType<typeof geometry> | undefined
    let sampleElements: WebGLBuffer | undefined
    let sampledCount = 0
    let sampledMost = 0
    const tileBuffers = new Map<Float32Array, { position: WebGLBuffer; color: WebGLBuffer; colors?: Uint8Array }>()
    const dropTile = (positions: Float32Array) => {
      const held = tileBuffers.get(positions)
      if (!held) return
      gl.deleteBuffer(held.position)
      gl.deleteBuffer(held.color)
      tileBuffers.delete(positions)
    }
    cleanup.push(() => [...tileBuffers.keys()].forEach(dropTile))
    /** Each tile keeps its own buffers for as long as it is drawn. New colours leave the positions alone. */
    const holdTile = ({ positions, colors }: SceneTile) => {
      let held = tileBuffers.get(positions)
      if (!held) {
        if (positions.length % 3 || positions.length !== colors.length)
          throw Error('Provide one XYZ and one RGB triplet per point of a tile.')
        if (!positions.every(Number.isFinite)) throw Error('Scene coordinates must be finite.')
        const position = gl.createBuffer(),
          color = gl.createBuffer()
        if (!position || !color) throw Error('WebGL could not load more of the cloud.')
        held = { position, color }
        tileBuffers.set(positions, held)
        gl.bindBuffer(gl.ARRAY_BUFFER, position)
        gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW)
      }
      if (held.colors !== colors) {
        gl.bindBuffer(gl.ARRAY_BUFFER, held.color)
        gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW)
        held.colors = colors
      }
      return held
    }
    const drawTiles = (tiles: readonly SceneTile[], step: number) => {
      const wanted = new Set(tiles.map((tile) => tile.positions))
      for (const positions of tileBuffers.keys()) if (!wanted.has(positions)) dropTile(positions)
      if (!tiles.length) return
      gl.enableVertexAttribArray(0)
      gl.enableVertexAttribArray(1)
      gl.uniform1i(uniforms.kind, 7)
      for (const tile of tiles) {
        const count = Math.ceil(tile.positions.length / 3 / step)
        if (!count) continue
        const { position, color } = holdTile(tile)
        gl.bindBuffer(gl.ARRAY_BUFFER, position)
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12 * step, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, color)
        gl.vertexAttribPointer(1, 3, gl.UNSIGNED_BYTE, true, 3 * step, 0)
        gl.uniform1ui(uniforms.firstId, tile.firstIndex + 1)
        gl.drawArrays(gl.POINTS, 0, count)
      }
      gl.disableVertexAttribArray(0)
      gl.disableVertexAttribArray(1)
    }
    const drawSurface = (props: PaintedScene, view: SceneView, size: number) => {
      if (surface === undefined) surface = props.columnHeights ? null : voxelSurface(props.positions, size)
      const visible = surface?.(view.matrix, props.bounds)
      if (!visible) return false
      if (!exposed) {
        const handle = gl.createBuffer()
        if (!handle) {
          surface = null
          return false
        }
        exposed = retain(handle, (b) => gl.deleteBuffer(b))
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, exposed)
      try {
        if (previousFaces !== visible) {
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, visible, gl.STATIC_DRAW)
          // The original instanced path needs no per-face storage. Keep it
          // available on devices that cannot allocate the extra index buffer.
          if (gl.getError() !== gl.NO_ERROR) {
            surface = null
            return false
          }
          previousFaces = visible
        }
        gl.uniform1i(uniforms.kind, 6)
        gl.drawElements(gl.TRIANGLES, visible.length, gl.UNSIGNED_INT, 0)
        return true
      } finally {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boxElements)
      }
    }
    const draw = (props: PaintedScene, view: SceneView, picking: boolean, preview = false, clear = true) => {
      const voxel = props.voxelSize ?? 0
      const most = props.fillGaps ? filledPreviewLimit : pointPreviewLimit
      const ratio = canvas.width / view.width
      const diameter = Math.max(1, Math.min(maxPoint, view.diameter * ratio))
      gl.bindVertexArray(vao)
      gl.useProgram(program)
      if (clear) gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.enable(gl.DEPTH_TEST)
      gl.uniformMatrix4fv(uniforms.projection, false, view.matrix)
      gl.uniform3fv(uniforms.origin, view.origin)
      gl.uniform3fv(uniforms.faces, view.faces)
      gl.uniform4f(uniforms.eye, ...(view.viewpoint ?? [0, 0, 0]), view.viewpoint ? 1 : 0)
      standOn(props.relief)
      growPoints(props, view, ratio)
      gl.uniform1f(uniforms.thinned, 1)
      gl.uniform1f(uniforms.voxelSize, voxel)
      gl.uniform1f(uniforms.diameter, diameter)
      gl.uniform1i(uniforms.picking, +picking)
      gl.uniform1i(uniforms.round, +(props.shape !== 'square'))
      gl.uniform1i(uniforms.kind, 2)
      gl.disableVertexAttribArray(2)
      gl.enableVertexAttribArray(0)
      gl.enableVertexAttribArray(1)
      const mesh = triangles(props.triangles)
      if (mesh) {
        gl.uniform1f(uniforms.behind, 1)
        gl.drawArrays(gl.TRIANGLES, 0, mesh)
        gl.uniform1f(uniforms.behind, 0)
      }
      const segments = lines(props.lines)
      // Exact surface inspection should see the cell below a decorative guide line.
      if (segments && !(picking && props.pickRadius === 0 && !props.lines?.pickIndices))
        gl.drawArrays(gl.LINES, 0, segments)
      gl.disableVertexAttribArray(0)
      gl.disableVertexAttribArray(1)
      gl.disableVertexAttribArray(3)
      const { count, rows } = upload(props)
      const selected = props.selected ?? -1
      const valid = Number.isInteger(selected) && selected >= 0 && selected < count
      gl.uniform1ui(uniforms.selected, valid ? selected + 1 : 0)
      if (preview && count > (voxel ? 4000 : most)) {
        const shown = Math.min(count, voxel ? pointPreviewLimit : most)
        gl.uniform1i(uniforms.kind, 4)
        gl.uniform1f(uniforms.previewStride, count / shown)
        gl.uniform1f(uniforms.thinned, Math.sqrt(count / shown))
        gl.uniform1f(uniforms.diameter, Math.min(maxPoint, Math.max(2 * ratio, Math.min(5 * ratio, diameter * 1.5))))
        gl.drawArrays(gl.POINTS, 0, shown)
        gl.uniform1f(uniforms.thinned, 1)
      } else if (voxel && count) {
        if (view.viewpoint || !drawSurface(props, view, voxel)) {
          gl.uniform1i(uniforms.kind, 1)
          gl.enableVertexAttribArray(2)
          gl.drawElementsInstanced(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0, rows)
          gl.disableVertexAttribArray(2)
        }
      } else if (count) {
        gl.uniform1i(uniforms.kind, 0)
        gl.drawArrays(gl.POINTS, 0, count)
      }
      // Share depth with the primary layer. Keep static point attributes on the GPU while
      // the camera or the column heights change, and release their contents when removed.
      if (props.overlayPoints || points) {
        points ??= geometry(1)
        const extra = points(props.overlayPoints)
        if (extra) {
          gl.enableVertexAttribArray(0)
          gl.enableVertexAttribArray(1)
          gl.uniform1i(uniforms.kind, 5)
          gl.uniform1f(uniforms.diameter, diameter)
          if (preview && extra > most) {
            sampleElements ??= buffer()
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sampleElements)
            if (sampledCount !== extra || sampledMost !== most) {
              gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, previewIndices(extra, most), gl.STATIC_DRAW)
              sampledCount = extra
              sampledMost = most
            }
            gl.uniform1f(uniforms.thinned, Math.sqrt(extra / most))
            gl.drawElements(gl.POINTS, most, gl.UNSIGNED_INT, 0)
            gl.uniform1f(uniforms.thinned, 1)
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boxElements)
          } else gl.drawArrays(gl.POINTS, 0, extra)
          gl.disableVertexAttribArray(0)
          gl.disableVertexAttribArray(1)
        }
        gl.disableVertexAttribArray(3)
      }
      if (props.tiles || tileBuffers.size) {
        gl.uniform1f(
          uniforms.diameter,
          preview ? Math.min(maxPoint, Math.max(2 * ratio, Math.min(5 * ratio, diameter * 1.5))) : diameter,
        )
        const step = preview ? (props.fillGaps ? FILLED_TILE_PREVIEW : TILE_PREVIEW) : 1
        gl.uniform1f(uniforms.thinned, Math.sqrt(step))
        drawTiles(props.tiles ?? [], step)
      }
      if (valid && !picking) {
        gl.disable(gl.DEPTH_TEST)
        gl.uniform1i(uniforms.kind, 3)
        gl.uniform1f(uniforms.diameter, Math.min(maxPoint, Math.max(16 * ratio, diameter + 7 * ratio)))
        gl.drawArrays(gl.POINTS, selected, 1)
      }
    }
    let lighting: ReturnType<typeof sceneLighting> | undefined
    cleanup.push(() => lighting?.release())
    /**
     * The value of an attribute without an array belongs to the context, not to a vertex array. Left as an integer it
     * stops the map's own shaders from drawing.
     */
    const giveBack = () => gl.vertexAttrib4f(3, 0, 0, 0, 1)
    const render = (props: PaintedScene, view: SceneView, preview = false) => {
      if (onMap) ownState()
      try {
        const lit = props.eyeDomeLighting && props.edlStrength !== 0
        if (!lit && lighting) {
          lighting.release()
          lighting = undefined
        }
        // Points that fill their gaps keep their look during a gesture.
        if (lit && (!preview || props.fillGaps)) {
          lighting ??= sceneLighting(gl, onMap)
          lighting.render(
            () => draw(props, view, false, preview),
            canvas.width / view.width,
            view.pixelsPerDepth,
            props.edlStrength,
            props.edlRadius,
            view.perspective,
            props.edlStyle === 'outline',
          )
        } else draw(props, view, false, preview, !onMap)
      } finally {
        if (onMap) giveBack()
      }
    }
    const pick = (props: PaintedScene, view: SceneView, x: number, y: number, touch: boolean) => {
      if (gl.isContextLost() || x < 0 || y < 0 || x >= view.width || y >= view.height) return null
      const ratio = canvas.width / view.width
      const radius = pickRadiusPixels(props.pickRadius, touch, ratio),
        side = radius * 2 + 1
      const pixels = new Uint8Array(side * side * 4)
      const px = Math.floor(x * ratio),
        py = canvas.height - 1 - Math.floor((y * canvas.height) / view.height)
      if (onMap) ownState()
      gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      try {
        gl.viewport(radius - px, radius - py, canvas.width, canvas.height)
        draw(props, view, true)
        gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        return nearestId(pixels, radius)
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.viewport(0, 0, canvas.width, canvas.height)
        if (onMap) giveBack()
      }
    }
    return { render, pick, release }
  } catch (error) {
    release()
    throw error
  }
}
