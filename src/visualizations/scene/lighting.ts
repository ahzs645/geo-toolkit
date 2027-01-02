import type { SceneView } from './camera.js'
import { linkProgram } from './shader.js'

const vertex = `#version 300 es
void main() {
  // A single oversized triangle covers the viewport without an internal seam.
  gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
}`

/** Over a map the shaded scene takes its own depth along, so hills hide it and it hides what is behind it. */
/** How dark an outline is for a step in depth. A step of a tenth of the distance is black on all but the thinnest rim. */
const INK = '22.'

const fragment = (onMap: boolean) => `#version 300 es
precision highp float;
precision highp int;

uniform highp sampler2D sceneColor, sceneDepth;
uniform float radius, strength, depthScale, depthOrigin;
// Turns a step in depth into a share of the distance to the eye at zoom 1, or 0 for soft shading.
uniform float outline;
out vec4 result;

const vec2 directions[8] = vec2[8](
  vec2(-1.,0.), vec2(1.,0.), vec2(0.,-1.), vec2(0.,1.),
  vec2(-.707,-.707), vec2(-.707,.707), vec2(.707,-.707), vec2(.707,.707)
);

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  result = texelFetch(sceneColor, p, 0);
  float z = texelFetch(sceneDepth, p, 0).r;
  ${onMap ? 'if (result.a == 0. && outline == 0.) discard; gl_FragDepth = z < 1. ? z : 0.;' : ''}
  if (z >= 1. && outline == 0.) return;
  // Compare depth in projected radii. Perspective depth z = A - B/d gives
  // (z - sampleZ)/(A - sampleZ) = (d - sampleDistance)/d.
  ivec2 limit = textureSize(sceneDepth, 0) - 1;
  float response = 0., nearest = 1.;
  for (int i = 0; i < 8; i++) {
    ivec2 q = clamp(p + ivec2(round(directions[i] * radius)), ivec2(0), limit);
    float sampleZ = texelFetch(sceneDepth, q, 0).r;
    if (outline > 0. && z >= 1.) {
      // Lines are told apart by their alpha.
      if (sampleZ < nearest && texelFetch(sceneColor, q, 0).a == 1.) nearest = sampleZ;
      continue;
    }
    float dz = z - sampleZ;
    if (depthOrigin > 0.) dz /= max(depthOrigin - sampleZ, 1e-7);
    response += outline > 0. ? max(0., dz * outline) : smoothstep(.6, 4., dz * depthScale);
  }
  if (z >= 1.) {
    if (nearest == 1.) {
      ${onMap ? 'if (result.a == 0.) discard;' : ''}
      return;
    }
    ${onMap ? 'gl_FragDepth = nearest;' : ''}
    result = vec4(0., 0., 0., 1.);
    return;
  }
  result.rgb *= exp(-(outline > 0. ? ${INK} : .145) * strength * response);
}`

/** Eye-dome lighting uses a sampled depth texture only when enabled. Picking always uses the geometry pass. */
export function sceneLighting(gl: WebGL2RenderingContext, onMap = false) {
  const program = linkProgram(gl, vertex, fragment(onMap))
  const frame = gl.createFramebuffer()
  const color = gl.createTexture()
  const depth = gl.createTexture()
  const release = () => {
    gl.deleteFramebuffer(frame)
    gl.deleteTexture(color)
    gl.deleteTexture(depth)
    gl.deleteProgram(program)
  }
  if (!frame || !color || !depth) {
    release()
    throw Error('Could not allocate WebGL resources for eye-dome lighting.')
  }

  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const radius = uniform('radius'),
    strength = uniform('strength'),
    depthScale = uniform('depthScale'),
    depthOrigin = uniform('depthOrigin'),
    outlineScale = uniform('outline')
  gl.useProgram(program)
  const texture = (name: string, unit: number, target: WebGLTexture) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, target)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.uniform1i(uniform(name), unit)
  }
  texture('sceneColor', 3, color)
  texture('sceneDepth', 4, depth)
  let width = 0,
    height = 0
  function resize(w: number, h: number) {
    if (w === width && h === height) return
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, color)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, color, 0)
    gl.activeTexture(gl.TEXTURE4)
    gl.bindTexture(gl.TEXTURE_2D, depth)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0)
    if (gl.getError() !== gl.NO_ERROR || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('Could not prepare eye-dome lighting. Try a smaller view or turn lighting off.')
    width = w
    height = h
  }
  return {
    render(
      scene: () => void,
      deviceScale: number,
      pixelsPerDepth: number,
      amount = 1,
      distance = 1.4,
      perspective?: SceneView['perspective'],
      outline = false,
    ) {
      if (!Number.isFinite(amount) || !Number.isFinite(distance)) throw Error('Invalid eye-dome lighting settings.')
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
      try {
        resize(gl.drawingBufferWidth, gl.drawingBufferHeight)
        scene()
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      }
      gl.bindVertexArray(null)
      if (onMap) {
        gl.enable(gl.DEPTH_TEST)
        for (const [unit, target] of [
          [3, color],
          [4, depth],
        ] as const) {
          gl.activeTexture(gl.TEXTURE0 + unit)
          gl.bindTexture(gl.TEXTURE_2D, target)
        }
      } else gl.disable(gl.DEPTH_TEST)
      gl.useProgram(program)
      const r = Math.max(1, Math.min(5, Math.max(0.5, distance)) * deviceScale)
      gl.uniform1f(radius, r)
      gl.uniform1f(strength, Math.max(0, Math.min(4, amount)))
      gl.uniform1f(depthOrigin, perspective?.depthOrigin ?? 0)
      const pixels = perspective?.focalPixels ?? pixelsPerDepth
      // Distance to the middle of a scene that a 60° lens fits, so a flat projection is inked like the others.
      const fitted = (gl.drawingBufferHeight / deviceScale) * (Math.sqrt(3) / 2)
      gl.uniform1f(outlineScale, outline ? pixels / fitted : 0)
      gl.uniform1f(depthScale, (pixels * deviceScale) / r)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    release,
  }
}
