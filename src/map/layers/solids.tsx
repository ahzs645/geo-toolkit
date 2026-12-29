import { useEffect, useId, useMemo, useRef } from 'react'
import type * as MapLibreGL from 'maplibre-gl'
import { useMap, dispatchMobileMapFeatureClick } from '../map-context.js'
import { groundChanges } from '../map-ground.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { mapSize } from '../map-size.js'
import { featureClickEvent } from './feature-click.js'
import { isClickOutranked, registerHoverLayer } from './hover-arbiter.js'
import {
  DOT_STRIDE,
  FACE_STRIDE,
  metresPerUnit,
  PIECE_STRIDE,
  pickSolid,
  SolidsMesh,
  type MapSolid,
  type ProjectSolid,
  type SolidsPlacing,
} from './solids-mesh.js'
import type { MapFeatureClickHandler } from './types.js'

export type { MapSolid, SolidsPlacing } from './solids-mesh.js'
export type MapSolidLayerProps = SolidsPlacing & {
  solids: readonly MapSolid[]
  /** Where the light comes from, in degrees: clockwise from north, and up from the horizon. Default 315 and 45. */
  light?: { azimuth: number; altitude: number }
  visible?: boolean
  /** Give it a place over everything that lies on the ground, which is drawn in one go. */
  layerOrder?: number
  minZoom?: number
  maxZoom?: number
  pickPriority?: number
  onFeatureClick?: MapFeatureClickHandler
}

const PLACE = `
#ifdef GLOBE
vec4 place(vec3 at) { return projectTileFor3D(at.xy + origin, at.z); }
#else
vec4 place(vec3 at) { return matrix * vec4(at, 1.0); }
#endif`
const FACES = `
in vec3 at; in vec4 normal; in vec4 color;
out vec4 shade;
void main() {
  gl_Position = place(at);
  float lit = dot(normal.xyz, light);
  // A wall shows the side that is towards the camera, whichever way its ring goes round.
  if (normal.w > 0.0 && dot(normal.xy, eye) < 0.0) lit = -lit;
  shade = vec4(min(color.rgb * (0.76 + 0.28 * lit), 1.0), 1.0) * color.a;
}`
const PIECES = `
in vec3 from; in vec3 to; in vec4 color; in float width;
out vec4 shade; out float across; out float reach;
void main() {
  vec4 a = place(from), b = place(to);
  float near = 0.0001;
  if (a.w < near && b.w < near) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (a.w < near) a = mix(b, a, (b.w - near) / (b.w - a.w));
  if (b.w < near) b = mix(a, b, (a.w - near) / (a.w - b.w));
  vec2 along = (b.xy / b.w - a.xy / a.w) * viewport;
  float size = length(along);
  along = size > 0.0 ? along / size : vec2(1.0, 0.0);
  vec4 end = (gl_VertexID & 1) == 0 ? a : b;
  float side = (gl_VertexID & 2) == 0 ? -1.0 : 1.0;
  reach = width * ratio * 0.5;
  across = side * (reach + 1.0);
  end.xy += vec2(-along.y, along.x) * across * 2.0 / viewport * end.w;
  // An edge lies on the faces that it belongs to.
  end.z -= 0.00002 * end.w;
  gl_Position = end;
  shade = vec4(color.rgb, 1.0) * color.a;
}`
const DOTS = `
in vec3 at; in vec4 color; in vec4 ring; in vec2 size;
out vec4 inner; out vec4 outer; out vec2 spot; out float radius; out float band;
void main() {
  vec4 middle = place(at);
  spot = vec2((gl_VertexID & 1) == 0 ? -1.0 : 1.0, (gl_VertexID & 2) == 0 ? -1.0 : 1.0);
  radius = size.x * ratio * 0.5;
  band = size.y * ratio;
  spot *= radius + band + 1.0;
  middle.xy += spot * 2.0 / viewport * middle.w;
  middle.z -= 0.0001 * middle.w;
  gl_Position = middle;
  inner = vec4(color.rgb, 1.0) * color.a;
  outer = vec4(ring.rgb, 1.0) * ring.a;
}`
const PAINT = {
  faces: `in vec4 shade; void main() { if (shade.a == 0.0) discard; result = shade; }`,
  pieces: `in vec4 shade; in float across; in float reach;
void main() { result = shade * clamp(reach + 0.5 - abs(across), 0.0, 1.0); if (result.a < 0.02) discard; }`,
  dots: `in vec4 inner; in vec4 outer; in vec2 spot; in float radius; in float band;
void main() {
  float away = length(spot);
  result = mix(inner, outer, band > 0.0 ? clamp(away - radius + 0.5, 0.0, 1.0) : 0.0) * clamp(radius + band + 0.5 - away, 0.0, 1.0);
  if (result.a < 0.02) discard;
}`,
}
const UNIFORMS = `uniform mat4 matrix; uniform vec2 origin; uniform vec2 viewport; uniform float ratio; uniform vec3 light; uniform vec2 eye;`
type Kind = keyof typeof PAINT
const kinds: Kind[] = ['faces', 'pieces', 'dots']
const sources: Record<Kind, string> = { faces: FACES, pieces: PIECES, dots: DOTS }
type Attribute = [name: string, size: number, type: 'FLOAT' | 'BYTE' | 'UNSIGNED_BYTE', offset: number]
const attributes: Record<Kind, { stride: number; each: number; list: Attribute[] }> = {
  faces: {
    stride: FACE_STRIDE,
    each: 0,
    list: [
      ['at', 3, 'FLOAT', 0],
      ['normal', 4, 'BYTE', 12],
      ['color', 4, 'UNSIGNED_BYTE', 16],
    ],
  },
  pieces: {
    stride: PIECE_STRIDE,
    each: 1,
    list: [
      ['from', 3, 'FLOAT', 0],
      ['to', 3, 'FLOAT', 12],
      ['color', 4, 'UNSIGNED_BYTE', 24],
      ['width', 1, 'FLOAT', 28],
    ],
  },
  dots: {
    stride: DOT_STRIDE,
    each: 1,
    list: [
      ['at', 3, 'FLOAT', 0],
      ['color', 4, 'UNSIGNED_BYTE', 12],
      ['ring', 4, 'UNSIGNED_BYTE', 16],
      ['size', 2, 'FLOAT', 20],
    ],
  },
}

type Program = {
  program: WebGLProgram
  uniform: Record<string, WebGLUniformLocation | null>
  array: WebGLVertexArrayObject
}
/** The matrices of a frame as this layer uses them: heights in metres, places from the origin of the mesh. */
type Frame = { flat: Float64Array; globe: Float64Array | null; transition: number }
const RADIUS = 6371008.8

/** MapLibre's Mercator matrix with metres for heights and an origin put into it in double precision. */
function fromOrigin(matrix: ArrayLike<number>, [x, y]: readonly [number, number], unit: number) {
  const m = Float64Array.from(matrix)
  for (let row = 0; row < 4; row++) {
    m[12 + row] += m[row] * x + m[4 + row] * y
    m[8 + row] /= unit
  }
  return m
}
/** The same projection as the shaders', for finding what was clicked. */
function projector({ flat, globe, transition }: Frame, [x0, y0]: readonly [number, number]): ProjectSolid {
  const times = (m: Float64Array, x: number, y: number, z: number, row: number) =>
    m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row]
  return (x, y, z, out) => {
    for (let row = 0; row < 4; row++) out[row] = times(flat, x, y, z, row)
    if (!globe) return
    const lng = (x + x0) * 2 * Math.PI + Math.PI
    const t = Math.exp(Math.PI - (y + y0) * 2 * Math.PI)
    const up = 1 + z / RADIUS
    const cos = ((2 * t) / (t * t + 1)) * up
    const [gx, gy, gz] = [Math.sin(lng) * cos, ((t * t - 1) / (t * t + 1)) * up, Math.cos(lng) * cos]
    for (let row = 0; row < 4; row++) out[row] += (times(globe, gx, gy, gz, row) - out[row]) * transition
  }
}

/**
 * Features that stand in a scene: raised over the ground or the sea, and extruded to upright lines, walls and blocks.
 * What it draws is hidden by hills and hides what is behind it. On the ground they follow the terrain as the map has
 * it, so they move with its exaggeration and get finer with its tiles. For features that lie on the ground use the
 * other layers: MapLibre drapes them.
 */
export function MapSolidLayer(props: MapSolidLayerProps) {
  const { solids, base, extrusion, light, visible = true, layerOrder, minZoom = 0, maxZoom = 24 } = props
  const { map, isLoaded } = useMap()
  const id = 'solids-' + useId().replace(/:/g, '')
  const settings = useRef(props)
  useEffect(() => {
    settings.current = props
  })
  const mesh = useMemo(() => new SolidsMesh(solids, { base, extrusion }), [solids, base, extrusion])
  const now = useRef<{ mesh: SolidsMesh; dirty: 'all' | [from: number, to: number] | null }>({ mesh, dirty: 'all' })
  const frame = useRef<Frame | null>(null)
  const begin = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!map || !isLoaded) return
    const programs = new Map<string, Program | null>()
    const buffers = {} as Record<Kind, WebGLBuffer>

    const programFor = (gl: WebGL2RenderingContext, kind: Kind, globe: { prelude: string; define: string } | null) => {
      const key = kind + (globe ? '-globe' : '')
      if (programs.has(key)) return programs.get(key)!
      const compile = (type: number, source: string) => {
        const shader = gl.createShader(type)!
        gl.shaderSource(shader, source)
        gl.compileShader(shader)
        return shader
      }
      const program = gl.createProgram()!
      const vertex = `#version 300 es\nprecision highp float;\n${globe ? `${globe.prelude}\n${globe.define}\n` : ''}${UNIFORMS}${PLACE}${sources[kind]}`
      const shaders = [
        compile(gl.VERTEX_SHADER, vertex),
        compile(gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float;\nout vec4 result;\n${PAINT[kind]}`),
      ]
      for (const shader of shaders) gl.attachShader(program, shader)
      gl.linkProgram(program)
      const failed = !gl.getProgramParameter(program, gl.LINK_STATUS)
      if (failed)
        console.error('MapSolidLayer: ' + (gl.getProgramInfoLog(program) || shaders.map((s) => gl.getShaderInfoLog(s))))
      for (const shader of shaders) gl.deleteShader(shader)
      if (failed) {
        programs.set(key, null)
        return null
      }
      const array = gl.createVertexArray()!
      gl.bindVertexArray(array)
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[kind])
      const { stride, each, list } = attributes[kind]
      for (const [name, size, type, offset] of list) {
        const at = gl.getAttribLocation(program, name)
        if (at < 0) continue
        gl.enableVertexAttribArray(at)
        gl.vertexAttribPointer(at, size, gl[type], type !== 'FLOAT', stride, offset)
        gl.vertexAttribDivisor(at, each)
      }
      gl.bindVertexArray(null)
      const uniform = Object.fromEntries(
        [
          'matrix',
          'origin',
          'viewport',
          'ratio',
          'light',
          'eye',
          'u_projection_matrix',
          'u_projection_fallback_matrix',
          'u_projection_tile_mercator_coords',
          'u_projection_clipping_plane',
          'u_projection_transition',
        ].map((name) => [name, gl.getUniformLocation(program, name)]),
      )
      const made = { program, uniform, array }
      programs.set(key, made)
      return made
    }

    const layer: MapLibreGL.CustomLayerInterface = {
      id,
      type: 'custom',
      renderingMode: '3d',
      onAdd(_, context) {
        const gl = context as WebGL2RenderingContext
        for (const kind of kinds) buffers[kind] = gl.createBuffer()!
        now.current.dirty = 'all'
      },
      render(context, { defaultProjectionData: data, shaderData }) {
        const { visible = true, minZoom = 0, maxZoom = 24, light = { azimuth: 315, altitude: 45 } } = settings.current
        const gl = context as WebGL2RenderingContext
        const { mesh, dirty } = now.current
        if (dirty) {
          for (const kind of kinds) {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffers[kind])
            if (dirty === 'all') gl.bufferData(gl.ARRAY_BUFFER, mesh[kind], gl.DYNAMIC_DRAW)
            else {
              const [start, end] = mesh.range(kind, ...dirty)
              if (end > start) gl.bufferSubData(gl.ARRAY_BUFFER, start, new Uint8Array(mesh[kind], start, end - start))
            }
          }
          now.current.dirty = null
        }
        const zoom = map.getZoom()
        const { lat } = map.getCenter()
        const unit = metresPerUnit(lat)
        const round = data.projectionTransition > 0 && shaderData.variantName !== 'mercator'
        const flat = fromOrigin(round ? data.fallbackMatrix : data.mainMatrix, mesh.origin, unit)
        frame.current = {
          flat,
          globe: round ? Float64Array.from(data.mainMatrix) : null,
          transition: round ? data.projectionTransition : 0,
        }
        if (!visible || zoom < minZoom || zoom >= maxZoom) return
        const globe = round ? { prelude: shaderData.vertexShaderPrelude, define: shaderData.define } : null
        const [azimuth, altitude] = [light.azimuth, light.altitude].map((v) => (v * Math.PI) / 180)
        const bearing = (map.getBearing() * Math.PI) / 180
        const ratio = gl.drawingBufferWidth / Math.max(1, mapSize(map).width)
        const fallback = round ? fromOrigin(data.fallbackMatrix, [0, 0], unit) : null
        const start = (kind: Kind) => {
          const made = programFor(gl, kind, globe)
          if (!made) return false
          const { program, uniform, array } = made
          gl.useProgram(program)
          gl.bindVertexArray(array)
          gl.uniformMatrix4fv(uniform.matrix, false, Float32Array.from(flat))
          gl.uniform2f(uniform.origin, ...mesh.origin)
          gl.uniform2f(uniform.viewport, gl.drawingBufferWidth, gl.drawingBufferHeight)
          gl.uniform1f(uniform.ratio, ratio)
          gl.uniform3f(
            uniform.light,
            Math.sin(azimuth) * Math.cos(altitude),
            Math.cos(azimuth) * Math.cos(altitude),
            Math.sin(altitude),
          )
          gl.uniform2f(uniform.eye, -Math.sin(bearing), -Math.cos(bearing))
          if (fallback) {
            gl.uniformMatrix4fv(uniform.u_projection_matrix, false, Float32Array.from(data.mainMatrix))
            gl.uniformMatrix4fv(uniform.u_projection_fallback_matrix, false, Float32Array.from(fallback))
            gl.uniform4f(uniform.u_projection_tile_mercator_coords, 0, 0, 1, 1)
            gl.uniform4f(uniform.u_projection_clipping_plane, ...data.clippingPlane)
            gl.uniform1f(uniform.u_projection_transition, data.projectionTransition)
          }
          return true
        }
        gl.disable(gl.CULL_FACE)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        if (mesh.faceCount && start('faces')) {
          gl.enable(gl.POLYGON_OFFSET_FILL)
          gl.polygonOffset(1, 1)
          // Depth first, so that through a clear block the ground is seen and not the block's own far walls.
          gl.colorMask(false, false, false, false)
          gl.drawArrays(gl.TRIANGLES, 0, mesh.faceCount)
          gl.colorMask(true, true, true, true)
          gl.drawArrays(gl.TRIANGLES, 0, mesh.faceCount)
          gl.disable(gl.POLYGON_OFFSET_FILL)
        }
        if (mesh.pieceCount && start('pieces')) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, mesh.pieceCount)
        if (mesh.dotCount && start('dots')) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, mesh.dotCount)
        gl.bindVertexArray(null)
      },
      onRemove(_, context) {
        const gl = context as WebGL2RenderingContext
        for (const made of programs.values()) {
          if (!made) continue
          gl.deleteProgram(made.program)
          gl.deleteVertexArray(made.array)
        }
        programs.clear()
        for (const kind of kinds) gl.deleteBuffer(buffers[kind])
      },
    }
    map.addLayer(layer)

    let last: { x: number; y: number; frame: Frame | null; found: string | null } | null = null
    const at = (point: MapLibreGL.PointLike): string | null => {
      const { visible = true, minZoom = 0, maxZoom = 24 } = settings.current
      if (!frame.current || !visible || map.getZoom() < minZoom || map.getZoom() >= maxZoom) return null
      const [x, y] = Array.isArray(point) ? point : [point.x, point.y]
      // The layers under it ask as well, for the same click.
      if (last && last.x === x && last.y === y && last.frame === frame.current) return last.found
      const { width, height } = mapSize(map)
      const { mesh } = now.current
      const pixel = [2 / width, 2 / height] as const
      const found = pickSolid(mesh, projector(frame.current, mesh.origin), x * pixel[0] - 1, 1 - y * pixel[1], pixel)
      last = { x, y, frame: frame.current, found: found < 0 ? null : mesh.solids[found].id }
      return last.found
    }
    const click = (event: MapLibreGL.MapMouseEvent) => {
      if (!settings.current.onFeatureClick || isClickOutranked(map, event.point, id)) return
      const found = at(event.point)
      if (found === null) return
      event.preventDefault()
      event.originalEvent?.preventDefault()
      dispatchMobileMapFeatureClick(map)
      settings.current.onFeatureClick(found, featureClickEvent(event), { id: found })
    }
    map.on('click', click)
    const unregister = registerHoverLayer(map, id, () => false, {
      clickable: () => !!settings.current.onFeatureClick,
      priority: () => settings.current.pickPriority ?? 0,
      hit: (point) => at(point) !== null,
    })

    // The ground comes in with its tiles and gets finer: what stands on it follows, a part of the layer at a time.
    let next = 0
    let timer = 0
    const follow = () => {
      timer = 0
      const { mesh } = now.current
      if (mesh.placing.base === 'sea') return
      const terrain = !!map.getTerrain()
      const view = map.getBounds()
      const [west, south, east, north] = [view.getWest(), view.getSouth(), view.getEast(), view.getNorth()]
      const ground = (lng: number, lat: number) => (terrain ? map.queryTerrainElevation([lng, lat]) : 0)
      const until = performance.now() + 12
      let [from, to] = [-1, -1]
      for (; next < mesh.solids.length; next++) {
        if ((next & 31) === 0 && performance.now() > until) break
        const [w, s, e, n] = mesh.bounds.subarray(next * 4, next * 4 + 4)
        if (w > east || e < west || s > north || n < south || !mesh.setGround(next, ground)) continue
        if (from < 0) from = next
        to = next
      }
      if (from >= 0) {
        const { dirty } = now.current
        if (dirty !== 'all') now.current.dirty = dirty ? [Math.min(dirty[0], from), Math.max(dirty[1], to)] : [from, to]
        map.triggerRepaint()
      }
      if (next < mesh.solids.length) timer = window.setTimeout(follow)
      else next = 0
    }
    const start = () => {
      clearTimeout(timer)
      next = 0
      follow()
    }
    // Moving something on the ground repaints the map, which is then idle again with the same ground in the same view.
    const groundChanged = groundChanges(map)
    let seen = ''
    const settled = () => {
      const view = map.getBounds().toArray().join()
      const same = !groundChanged() && view === seen
      seen = view
      if (!same) start()
    }
    begin.current = start
    start()
    map.on('idle', settled)
    map.on('terrain', start)
    const release = registerMapLayerOrder(map, [id], layerOrder)
    return () => {
      begin.current = null
      clearTimeout(timer)
      release()
      unregister()
      try {
        map.off('click', click)
        map.off('idle', settled)
        map.off('terrain', start)
        if (map.getStyle() && map.getLayer(id)) map.removeLayer(id)
      } catch {
        // Map already destroyed during unmount.
      }
    }
  }, [map, isLoaded, id, layerOrder])

  useEffect(() => {
    if (now.current.mesh === mesh) return
    now.current = { mesh, dirty: 'all' }
    begin.current?.()
    map?.triggerRepaint()
  }, [map, mesh])
  const { azimuth, altitude } = light ?? {}
  useEffect(() => {
    map?.triggerRepaint()
  }, [map, azimuth, altitude, visible, minZoom, maxZoom])
  return null
}
