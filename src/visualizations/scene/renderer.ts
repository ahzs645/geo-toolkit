import { groundLayer } from './ground.js'
import { sceneLighting } from './lighting.js'
import { coveredWalls } from './walls.js'
import { voxelSurface } from './surface.js'
import { batchSize, sceneProgram, sceneTextureRows } from './shader.js'
import { sceneView, type SceneView } from './camera.js'
import type { PointSceneProps, SceneGeometry } from './types.js'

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

/** One repeatable sample per interval of the original attribute buffers. Vary the phase on regular grids. */
export function previewIndices(count: number) {
  const shown = Math.min(count, pointPreviewLimit)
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

export function sceneRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, depth: true })
  if (!gl) throw Error('This 3D view needs WebGL 2. Enable hardware acceleration or try another browser.')
  const cleanup: (() => void)[] = []
  const release = () => {
    gl.bindVertexArray(null)
    gl.useProgram(null)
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
      kind: uniform('kind'),
      picking: uniform('picking'),
      selected: uniform('selected'),
      previewStride: uniform('previewStride'),
    }
    const maxSize = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE))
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
    gl.vertexAttribI4ui(3, 0, 0, 0, 0)
    gl.useProgram(program)
    gl.uniform4fv(uniform('exposedCorners[0]'), faceVertices)
    const bindTexture = (unit: number, name: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(
        gl.TEXTURE_2D,
        retain(gl.createTexture(), (t) => gl.deleteTexture(t)),
      )
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.uniform1i(uniform(name), unit)
    }
    bindTexture(0, 'centres')
    bindTexture(1, 'colors')
    bindTexture(2, 'walls')
    const useWalls = uniform('useWalls')
    let lastSize: number | undefined
    let surface: ReturnType<typeof voxelSurface> | undefined
    let exposed: WebGLBuffer | undefined
    let previousFaces: Uint32Array | undefined
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    let lastPosition: Float32Array | undefined, lastHeight: Float32Array | undefined, lastColor: Uint8Array | undefined
    const upload = ({ positions, colors, columnHeights, voxelSize }: PointSceneProps) => {
      const count = positions.length / 3
      if (!Number.isInteger(count) || positions.length !== colors.length)
        throw Error('Provide one XYZ and one RGB triplet per point.')
      const rows = sceneTextureRows(count, maxTextureSize)
      if (columnHeights && (!voxelSize || columnHeights.length !== count))
        throw Error('Columns need a voxel size and one height per centre.')
      if (positions !== lastPosition || columnHeights !== lastHeight || voxelSize !== lastSize) {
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
    gl.disable(gl.DITHER)
    gl.depthFunc(gl.LEQUAL)
    gl.clearColor(0, 0, 0, 0)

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
    const drawSurface = (props: PointSceneProps, view: SceneView, size: number) => {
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
    let ground: ReturnType<typeof groundLayer> | undefined
    cleanup.push(() => ground?.release())
    const draw = (props: PointSceneProps, view: SceneView, picking: boolean, preview = false, lit = false) => {
      const voxel = props.voxelSize ?? 0
      const ratio = canvas.width / view.width
      const diameter = Math.max(1, Math.min(maxPoint, view.diameter * ratio))
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
      gl.enable(gl.DEPTH_TEST)
      if (props.ground?.positions.length) {
        ground ??= groundLayer(gl)
        const mode = picking ? 'picking' : lit ? 'lit' : 'plain'
        ground.draw(props.ground, props.groundHeight ?? 0, props.bounds, view, mode)
      } else if (ground) {
        // An image and its mipmaps are the largest thing on the GPU. Do not keep a hidden one.
        ground.release()
        ground = undefined
      }
      gl.bindVertexArray(vao)
      gl.useProgram(program)
      gl.uniformMatrix4fv(uniforms.projection, false, view.matrix)
      gl.uniform3fv(uniforms.origin, view.origin)
      gl.uniform3fv(uniforms.faces, view.faces)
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
        gl.enable(gl.POLYGON_OFFSET_FILL)
        gl.polygonOffset(1, 1)
        gl.drawArrays(gl.TRIANGLES, 0, mesh)
        gl.disable(gl.POLYGON_OFFSET_FILL)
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
      if (preview && count > (voxel ? 4000 : pointPreviewLimit)) {
        const shown = Math.min(count, pointPreviewLimit)
        gl.uniform1i(uniforms.kind, 4)
        gl.uniform1f(uniforms.previewStride, count / shown)
        gl.uniform1f(uniforms.diameter, Math.min(maxPoint, Math.max(2 * ratio, Math.min(5 * ratio, diameter * 1.5))))
        gl.drawArrays(gl.POINTS, 0, shown)
      } else if (voxel && count) {
        if (!drawSurface(props, view, voxel)) {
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
          if (preview && extra > pointPreviewLimit) {
            sampleElements ??= buffer()
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sampleElements)
            if (sampledCount !== extra) {
              gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, previewIndices(extra), gl.STATIC_DRAW)
              sampledCount = extra
            }
            gl.drawElements(gl.POINTS, pointPreviewLimit, gl.UNSIGNED_INT, 0)
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, boxElements)
          } else gl.drawArrays(gl.POINTS, 0, extra)
          gl.disableVertexAttribArray(0)
          gl.disableVertexAttribArray(1)
        }
        gl.disableVertexAttribArray(3)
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
    const render = (props: PointSceneProps, preview = false) => {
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
      const lit = props.eyeDomeLighting && props.edlStrength !== 0
      if (!lit && lighting) {
        lighting.release()
        lighting = undefined
      }
      if (lit && !preview) {
        lighting ??= sceneLighting(gl)
        lighting.render(
          () => draw(props, view, false, false, true),
          w / width,
          view.pixelsPerDepth,
          props.edlStrength,
          props.edlRadius,
          view.perspective,
        )
      } else draw(props, view, false, preview)
      return view
    }
    const pick = (props: PointSceneProps, view: SceneView, x: number, y: number, touch: boolean) => {
      if (gl.isContextLost() || x < 0 || y < 0 || x >= view.width || y >= view.height) return null
      const ratio = canvas.width / view.width
      const radius = pickRadiusPixels(props.pickRadius, touch, ratio),
        side = radius * 2 + 1
      const pixels = new Uint8Array(side * side * 4)
      const px = Math.floor(x * ratio),
        py = canvas.height - 1 - Math.floor((y * canvas.height) / view.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target)
      try {
        gl.viewport(radius - px, radius - py, canvas.width, canvas.height)
        draw(props, view, true)
        gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
        return nearestId(pixels, radius)
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.viewport(0, 0, canvas.width, canvas.height)
      }
    }
    return { render, pick, release }
  } catch (error) {
    release()
    throw error
  }
}
