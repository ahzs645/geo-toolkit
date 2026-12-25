import type * as MapLibreGL from 'maplibre-gl'
import { useEffect, useId, useRef, type RefObject } from 'react'
import { LAYER_BLEND_GLSL, LAYER_BLEND_MODES, type LayerBlendMode } from '../layer-blend.js'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'

/** The part of the map a layer shows in, from the top left, as shares of its width and height. */
export type LayerWindow = { left: number; top: number; right: number; bottom: number }

export interface MapLayerEffectProps {
  /** The `layerOrder`s of the layers to treat as one, first and last. */
  orders?: readonly [from: number, to: number]
  /** Or those layers' ids from the bottom up, for layers without an order. They have to lie together. */
  layers?: readonly string[]
  /** How they mix with what is under them, as one picture. Default `normal`. */
  blend?: LayerBlendMode
  /** Of the group as a whole: what overlaps within it is not seen through. Default 1. */
  opacity?: number
  /** Where they show; the rest of the map is as if they were off. Default everywhere. */
  window?: LayerWindow | null
  /**
   * The same, read at every frame, for a window that follows a pointer: change it and call
   * `map.triggerRepaint()`, and React has nothing to do. It goes before `window`.
   */
  windowRef?: RefObject<LayerWindow | null>
}

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }`
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_under, u_group;
uniform int u_mode;
uniform float u_opacity;
uniform vec4 u_window;
out vec4 color;
${LAYER_BLEND_GLSL}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 under = texelFetch(u_under, at, 0);
  vec4 group = texelFetch(u_group, at, 0) * u_opacity;
  vec2 share = gl_FragCoord.xy / vec2(textureSize(u_under, 0));
  share.y = 1.0 - share.y;
  if (group.a <= 0.0 || any(lessThan(share, u_window.xy)) || any(greaterThanEqual(share, u_window.zw))) {
    color = under;
    return;
  }
  // W3C compositing: the mode applies where both are, and each shows by itself where the other is not.
  vec3 both = under.a > 0.0 ? blendColors(u_mode, under.rgb / under.a, min(vec3(1.0), group.rgb / group.a)) : vec3(0.0);
  color = vec4(group.rgb * (1.0 - under.a) + under.rgb * (1.0 - group.a) + both * under.a * group.a, group.a + under.a * (1.0 - group.a));
}`

/** What the effects of one map share: a program, and two pictures for each effect that is within another. */
class Compositor {
  private program: WebGLProgram | null = null
  private array: WebGLVertexArrayObject | null = null
  private at: Record<string, WebGLUniformLocation | null> = {}
  private pictures: { texture: WebGLTexture; width: number; height: number }[] = []
  private depth = 0
  users = 0

  constructor(private readonly gl: WebGL2RenderingContext) {}

  private copy(slot: number) {
    const { gl } = this
    const { drawingBufferWidth: width, drawingBufferHeight: height } = gl
    let picture = this.pictures[slot]
    gl.activeTexture(gl.TEXTURE0)
    if (!picture || picture.width !== width || picture.height !== height) {
      if (picture) gl.deleteTexture(picture.texture)
      picture = this.pictures[slot] = { texture: gl.createTexture(), width, height }
      gl.bindTexture(gl.TEXTURE_2D, picture.texture)
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    } else gl.bindTexture(gl.TEXTURE_2D, picture.texture)
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height)
    return picture.texture
  }

  /** Puts what is drawn so far aside, and leaves an empty picture for the group. */
  begin() {
    const { gl } = this
    this.copy(this.depth * 2)
    this.depth++
    gl.disable(gl.SCISSOR_TEST)
    gl.colorMask(true, true, true, true)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  end(blend: LayerBlendMode, opacity: number, window: LayerWindow | null) {
    // The start of this group was not drawn, as when it was added in the middle of a frame.
    if (!this.depth) return
    this.depth--
    const { gl } = this
    const group = this.copy(this.depth * 2 + 1)
    if (!this.program) this.compile()
    gl.useProgram(this.program)
    gl.bindVertexArray(this.array)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, group)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.pictures[this.depth * 2].texture)
    gl.uniform1i(this.at.u_under, 0)
    gl.uniform1i(this.at.u_group, 1)
    gl.uniform1i(
      this.at.u_mode,
      LAYER_BLEND_MODES.findIndex((mode) => mode.id === blend),
    )
    gl.uniform1f(this.at.u_opacity, opacity)
    const { left, top, right, bottom } = window ?? { left: 0, top: 0, right: 1, bottom: 1 }
    gl.uniform4f(this.at.u_window, left, top, right, bottom)
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.SCISSOR_TEST)
    gl.colorMask(true, true, true, true)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindVertexArray(null)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, null)
    gl.activeTexture(gl.TEXTURE0)
  }

  /** A frame starts with no group open, whatever became of the last one. */
  rest() {
    this.depth = 0
  }

  private compile() {
    const { gl } = this
    const program = gl.createProgram()
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(gl.getProgramInfoLog(program) ?? 'The layer effect could not be compiled.')
    this.program = program
    this.array = gl.createVertexArray()
    for (const name of ['u_under', 'u_group', 'u_mode', 'u_opacity', 'u_window'])
      this.at[name] = gl.getUniformLocation(program, name)
  }

  dispose() {
    for (const { texture } of this.pictures) this.gl.deleteTexture(texture)
    this.gl.deleteProgram(this.program)
    this.gl.deleteVertexArray(this.array)
    this.pictures = []
    this.program = this.array = null
  }
}
const compositors = new WeakMap<WebGL2RenderingContext, Compositor>()

/**
 * Treats some layers of the map as one picture: blends it with what lies under them
 * (`LAYER_BLEND_MODES`), makes it transparent as a whole, or shows it in a part of the map only, as
 * a swipe does. It works for any kind of layer, labels and rasters included, and in whatever is
 * made from the map's canvas. A map without it draws as before. Not for a map with 3D terrain.
 *
 * Effects can lie within each other: give the outer one the wider `orders`.
 */
export function MapLayerEffect({
  orders,
  layers,
  blend = 'normal',
  opacity = 1,
  window = null,
  windowRef,
}: MapLayerEffectProps) {
  const { map, isLoaded } = useMap()
  const id = useId()
  const latest = useRef({ blend, opacity, window, windowRef })
  // Before the effect that adds the layers.
  useEffect(() => {
    latest.current = { blend, opacity, window, windowRef }
    map?.triggerRepaint()
  })
  const [from, to] = orders ?? []
  const ids = layers?.join('\n')

  useEffect(() => {
    if (!map || !isLoaded || (from === undefined && !ids)) return
    let compositor: Compositor
    const of = (gl: WebGL2RenderingContext) => {
      let known = compositors.get(gl)
      if (!known) compositors.set(gl, (known = new Compositor(gl)))
      return known
    }
    const start: MapLibreGL.CustomLayerInterface = {
      id: `effect-start${id}`,
      type: 'custom',
      // MapLibre draws some opaque layers ahead of their turn, up to the first of this kind.
      renderingMode: '3d',
      onAdd: (_map, gl) => {
        compositor = of(gl as WebGL2RenderingContext)
        compositor.users++
      },
      prerender: () => compositor.rest(),
      render: () => compositor.begin(),
      onRemove: (_map, gl) => {
        if (--compositor.users > 0) return
        compositor.dispose()
        compositors.delete(gl as WebGL2RenderingContext)
      },
    }
    const end: MapLibreGL.CustomLayerInterface = {
      id: `effect-end${id}`,
      type: 'custom',
      renderingMode: '3d',
      render: (gl) => {
        const { blend, opacity, window, windowRef } = latest.current
        of(gl as WebGL2RenderingContext).end(blend, opacity, windowRef?.current ?? window)
      },
    }
    const release: (() => void)[] = []
    if (from !== undefined && to !== undefined) {
      map.addLayer(start)
      map.addLayer(end)
      release.push(registerMapLayerOrder(map, [start.id], from), registerMapLayerOrder(map, [end.id], to))
    } else {
      const there = map.getLayersOrder()
      const places = ids!.split('\n').flatMap((layer) => (there.includes(layer) ? there.indexOf(layer) : []))
      if (!places.length) return
      map.addLayer(end, there[Math.max(...places) + 1])
      map.addLayer(start, there[Math.min(...places)])
    }
    return () => {
      for (const off of release) off()
      try {
        for (const { id: layer } of [start, end]) if (map.getLayer(layer)) map.removeLayer(layer)
      } catch {
        // The map was removed first.
      }
    }
  }, [map, isLoaded, from, to, ids, id])

  return null
}
