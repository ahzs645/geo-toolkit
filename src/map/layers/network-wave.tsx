'use client'

import { useEffect, useId, useRef } from 'react'
import type { CustomLayerInterface, CustomRenderMethodInput } from 'maplibre-gl'
import type { NetworkWave } from '../../calculations/road-search.js'
import { useMediaQuery } from '../../workspace/useMediaQuery.js'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { mapSize } from '../map-size.js'

export interface MapNetworkWaveProps {
  /** The roads and when each is reached. A new object starts the wave again; null clears the layer. */
  wave: NetworkWave | null
  /** Milliseconds from the sources to time 1. Default 2400. */
  durationMs?: number
  /** Milliseconds to fade out once `leaving` is set. Default 700. */
  fadeMs?: number
  /** Fade away: what the wave was looking for has been found. */
  leaving?: boolean
  /** CSS pixels. Default 1.6. */
  width?: number
  /** A `#rrggbb` colour. */
  color?: string
  /** The front's colour, `#rrggbb`. Default `color`. */
  headColor?: string
  /** How strongly roads the front has passed stay drawn, 0 to 1. Default 0.42. */
  trailOpacity?: number
  /** The front has reached time 1. Called once a wave, at once when the viewer asks for reduced motion. */
  onArrive?: () => void
  layerOrder?: number
}

const VERTEX = `#version 300 es
in vec2 corner;
in vec4 ends;
in vec2 reached;
uniform mat4 matrix;
uniform vec2 viewport;
uniform float halfWidth;
out float when;
out float across;
void main() {
  vec4 a = matrix * vec4(ends.xy, 0.0, 1.0);
  vec4 b = matrix * vec4(ends.zw, 0.0, 1.0);
  when = mix(reached.x, reached.y, corner.x);
  across = corner.y;
  if (a.w <= 0.0 || b.w <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 along = (b.xy / b.w - a.xy / a.w) * viewport;
  float size = length(along);
  vec2 way = size > 0.0 ? along / size : vec2(1.0, 0.0);
  vec4 at = mix(a, b, corner.x);
  // A pixel wider than the line each side, for its soft edge.
  at.xy += vec2(-way.y, way.x) * corner.y * (halfWidth + 1.0) * 2.0 / viewport * at.w;
  gl_Position = at;
}`

const FRAGMENT = `#version 300 es
precision highp float;
in float when;
in float across;
uniform float front;
uniform float halfWidth;
uniform float trail;
uniform float fade;
uniform vec3 color;
uniform vec3 headColor;
out vec4 result;
void main() {
  float age = front - when;
  if (age < 0.0) discard;
  float head = exp(-age * 16.0);
  float edge = clamp(halfWidth + 0.5 - abs(across) * (halfWidth + 1.0), 0.0, 1.0);
  float alpha = mix(trail, 1.0, head) * edge * fade;
  result = vec4(mix(color, headColor, head) * alpha, alpha);
}`

const rgb = (hex: string) =>
  [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number]

/**
 * Pieces as the layer draws them: web Mercator (0 to 1 across the world) from an origin near them, so
 * 32-bit numbers still place them to a fraction of a pixel up close.
 */
export function waveInstances(wave: NetworkWave): { origin: [number, number]; data: Float32Array } {
  const count = wave.times.length / 2
  const x = (lon: number) => (lon + 180) / 360
  const y = (lat: number) => 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)
  const origin: [number, number] = count ? [x(wave.positions[0]), y(wave.positions[1])] : [0, 0]
  const data = new Float32Array(count * 6)
  for (let i = 0; i < count; i++) {
    data[i * 6] = x(wave.positions[i * 4]) - origin[0]
    data[i * 6 + 1] = y(wave.positions[i * 4 + 1]) - origin[1]
    data[i * 6 + 2] = x(wave.positions[i * 4 + 2]) - origin[0]
    data[i * 6 + 3] = y(wave.positions[i * 4 + 3]) - origin[1]
    data[i * 6 + 4] = wave.times[i * 2]
    data[i * 6 + 5] = wave.times[i * 2 + 1]
  }
  return { origin, data }
}

/**
 * A search spreading over a network, drawn by the graphics card: a bright front that runs out along the
 * roads from every source and leaves them faintly lit behind it. It repaints only while it moves or
 * fades. With reduced motion the whole network shows at once. For flat maps: a globe draws it only
 * once zoomed in far enough to be flat.
 */
export function MapNetworkWave(props: MapNetworkWaveProps) {
  const { wave, leaving = false, layerOrder } = props
  const { map, isLoaded } = useMap()
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const id = 'network-wave-' + useId()
  const settings = useRef(props)
  const state = useRef({ begun: 0, arrived: false, leftAt: 0 })
  useEffect(() => {
    settings.current = props
  })

  useEffect(() => {
    if (!map || !isLoaded || !wave?.times.length) return
    const { origin, data } = waveInstances(wave)
    let program: WebGLProgram | null = null
    let buffers: WebGLBuffer[] = []
    let array: WebGLVertexArrayObject | null = null
    let uniform: Record<string, WebGLUniformLocation | null> = {}
    state.current = { begun: 0, arrived: false, leftAt: 0 }

    const layer: CustomLayerInterface = {
      id,
      type: 'custom',
      renderingMode: '2d',
      onAdd(_, context) {
        const gl = context as WebGL2RenderingContext
        const compile = (type: number, source: string) => {
          const shader = gl.createShader(type) as WebGLShader
          gl.shaderSource(shader, source)
          gl.compileShader(shader)
          return shader
        }
        program = gl.createProgram()
        const shaders = [compile(gl.VERTEX_SHADER, VERTEX), compile(gl.FRAGMENT_SHADER, FRAGMENT)]
        for (const shader of shaders) gl.attachShader(program, shader)
        gl.linkProgram(program)
        for (const shader of shaders) gl.deleteShader(shader)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
          console.error('MapNetworkWave: ' + gl.getProgramInfoLog(program))
          program = null
          return
        }
        const linked = program
        uniform = Object.fromEntries(
          ['matrix', 'viewport', 'halfWidth', 'front', 'trail', 'fade', 'color', 'headColor'].map((name) => [
            name,
            gl.getUniformLocation(linked, name),
          ]),
        )
        array = gl.createVertexArray()
        gl.bindVertexArray(array)
        const attribute = (name: string, size: number, stride: number, offset: number, each: number) => {
          const at = gl.getAttribLocation(linked, name)
          gl.enableVertexAttribArray(at)
          gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride, offset)
          gl.vertexAttribDivisor(at, each)
        }
        const buffer = (values: Float32Array) => {
          const made = gl.createBuffer() as WebGLBuffer
          gl.bindBuffer(gl.ARRAY_BUFFER, made)
          gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW)
          buffers.push(made)
        }
        buffer(new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]))
        attribute('corner', 2, 0, 0, 0)
        buffer(data)
        attribute('ends', 4, 24, 0, 1)
        attribute('reached', 2, 24, 16, 1)
        gl.bindVertexArray(null)
      },
      render(context, input: CustomRenderMethodInput) {
        if (!program) return
        const gl = context as WebGL2RenderingContext
        const {
          durationMs = 2400,
          fadeMs = 700,
          width = 1.6,
          color = '#cbd5e1',
          headColor = color,
          trailOpacity = 0.42,
          onArrive,
        } = settings.current
        const now = performance.now()
        const at = state.current
        at.begun ||= now
        const front = reduced ? 1 : Math.min(1, (now - at.begun) / durationMs)
        const fade = at.leftAt ? Math.max(0, 1 - (now - at.leftAt) / (reduced ? 1 : fadeMs)) : 1
        if (front >= 1 && !at.arrived) {
          at.arrived = true
          // After the frame: the host's answer may add or remove layers.
          queueMicrotask(() => onArrive?.())
        }
        if (fade <= 0) return
        // The origin goes into the matrix in double precision.
        const m = Float64Array.from(input.defaultProjectionData.mainMatrix)
        for (let row = 0; row < 4; row++) m[12 + row] += m[row] * origin[0] + m[4 + row] * origin[1]
        const ratio = gl.drawingBufferWidth / Math.max(1, mapSize(map).width)
        gl.useProgram(program)
        gl.bindVertexArray(array)
        gl.uniformMatrix4fv(uniform.matrix, false, Float32Array.from(m))
        gl.uniform2f(uniform.viewport, gl.drawingBufferWidth, gl.drawingBufferHeight)
        gl.uniform1f(uniform.halfWidth, (width * ratio) / 2)
        gl.uniform1f(uniform.front, front)
        gl.uniform1f(uniform.trail, trailOpacity)
        gl.uniform1f(uniform.fade, fade)
        gl.uniform3f(uniform.color, ...rgb(color))
        gl.uniform3f(uniform.headColor, ...rgb(headColor))
        gl.disable(gl.DEPTH_TEST)
        gl.disable(gl.STENCIL_TEST)
        gl.disable(gl.CULL_FACE)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, data.length / 6)
        gl.bindVertexArray(null)
        if (front < 1 || fade < 1) map.triggerRepaint()
      },
      onRemove(_, context) {
        const gl = context as WebGL2RenderingContext
        gl.deleteProgram(program)
        gl.deleteVertexArray(array)
        for (const made of buffers) gl.deleteBuffer(made)
        program = array = null
        buffers = []
      },
    }
    map.addLayer(layer)
    const unregister = registerMapLayerOrder(map, [id], layerOrder)
    return () => {
      unregister()
      if (map.getStyle() && map.getLayer(id)) map.removeLayer(id)
    }
  }, [map, isLoaded, wave, reduced, id, layerOrder])

  useEffect(() => {
    if (!map || !wave) return
    state.current.leftAt = leaving ? performance.now() : 0
    map.triggerRepaint()
  }, [map, wave, leaving])

  return null
}
