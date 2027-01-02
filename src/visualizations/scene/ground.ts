import type { SceneView } from './camera.js'
import { linkProgram } from './shader.js'
import type { PointSceneProps, SceneGround } from './types.js'

/** Ground pixels carry slightly less than full alpha through the lit pass, so eye-dome lighting can tell them apart. */
export const groundAlpha = 254 / 255
/** Ground hides nothing that stands at least this share of the scene's height above its base. */
const clearBase = 0.05

type Box = PointSceneProps['bounds']
const boxes = new WeakMap<Float32Array, Box>()

/** Extent of the mesh itself. Scanned once per array, since the camera asks for it on every frame and pick. */
export function groundBox(positions: Float32Array): Box {
  let box = boxes.get(positions)
  if (!box) {
    box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let i = 0; i < positions.length; i++) {
      const v = positions[i]
      if (!Number.isFinite(v)) throw Error('Ground coordinates must be finite.')
      const axis = i % 3
      box[axis] = Math.min(box[axis], v)
      box[axis + 3] = Math.max(box[axis + 3], v)
    }
    boxes.set(positions, box)
  }
  return box
}

/** What the ground may not stand in front of: the scene's box above its base, relative to the view's origin. */
export function clearBox(bounds: Box, groundHeight: number, origin: readonly number[]) {
  const base = Math.max(bounds[2], Math.min(groundHeight, bounds[5]))
  const low = [bounds[0], bounds[1], base + clearBase * (bounds[5] - base)]
  return {
    low: low.map((v, i) => v - origin[i]),
    high: [3, 4, 5].map((i) => bounds[i] - origin[i - 3]),
  }
}

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
uniform mat4 projection;
uniform vec3 origin;
uniform float height;
out vec3 place;
out vec2 at;
void main() {
  place = position + vec3(0., 0., height) - origin;
  at = uv;
  gl_Position = projection * vec4(place, 1.);
}`

const fragment = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform vec4 eye;
uniform vec3 low, high;
uniform float opacity;
uniform bool picking, solid;
in vec3 place;
in vec2 at;
out vec4 result;
void main() {
  vec4 color = texture(image, at);
  if (color.a < .004 || (color.a > .996) != solid || !gl_FrontFacing) discard;
  // Follow the sight line on past this fragment. Ground standing between the eye and the scene is left out.
  vec3 ray = eye.w * place - eye.xyz;
  ray += vec3(equal(ray, vec3(0.))) * 1e-9;
  vec3 a = (low - place) / ray, b = (high - place) / ray;
  vec3 near = min(a, b), far = max(a, b);
  float enter = max(near.x, max(near.y, near.z));
  if (enter > 0. && enter < min(far.x, min(far.y, far.z))) discard;
  // The texture is premultiplied. ID zero hides what is below the ground without being a pick.
  result = picking ? vec4(0.) : color * opacity;
}`

/** One textured mesh with its own program and attributes. The renderer makes it only when there is a ground. */
export function groundLayer(gl: WebGL2RenderingContext) {
  const free: (() => void)[] = []
  const release = () => {
    for (const remove of free.splice(0)) remove()
  }
  function keep<T>(resource: T | null, remove: (value: T) => void) {
    if (!resource) {
      release()
      throw Error('Could not allocate WebGL resources for the ground.')
    }
    free.push(() => remove(resource))
    return resource
  }
  const program = keep(linkProgram(gl, vertex, fragment), (p) => gl.deleteProgram(p))
  const vao = keep(gl.createVertexArray(), (a) => gl.deleteVertexArray(a))
  const positions = keep(gl.createBuffer(), (b) => gl.deleteBuffer(b))
  const uvs = keep(gl.createBuffer(), (b) => gl.deleteBuffer(b))
  const texture = keep(gl.createTexture(), (t) => gl.deleteTexture(t))
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  const uniforms = {
    projection: uniform('projection'),
    origin: uniform('origin'),
    height: uniform('height'),
    eye: uniform('eye'),
    low: uniform('low'),
    high: uniform('high'),
    opacity: uniform('opacity'),
    picking: uniform('picking'),
    solid: uniform('solid'),
  }
  // Units 0 to 2 hold the scene's data and 3 to 4 its lighting.
  const unit = 5
  gl.useProgram(program)
  gl.uniform1i(uniform('image'), unit)
  gl.activeTexture(gl.TEXTURE0 + unit)
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  // Ground seen at a low angle is blurred along the sight line without it.
  const sharp = gl.getExtension('EXT_texture_filter_anisotropic')
  if (sharp)
    gl.texParameterf(
      gl.TEXTURE_2D,
      sharp.TEXTURE_MAX_ANISOTROPY_EXT,
      Math.min(8, gl.getParameter(sharp.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number),
    )

  let last: Partial<SceneGround> = {}
  const upload = (ground: SceneGround) => {
    const vertices = ground.positions.length / 3
    if (vertices % 3 || ground.uvs.length !== vertices * 2)
      throw Error('Provide ground triangles with one XYZ and one UV pair per vertex.')
    for (const [slot, buffer, data, previous] of [
      [0, positions, ground.positions, last.positions],
      [1, uvs, ground.uvs, last.uvs],
    ] as const) {
      if (data === previous) continue
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      gl.vertexAttribPointer(slot, slot ? 2 : 3, gl.FLOAT, false, 0, 0)
      gl.enableVertexAttribArray(slot)
    }
    if (ground.image !== last.image) {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, ground.image)
      } finally {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      }
      if (gl.getError() !== gl.NO_ERROR) throw Error('WebGL could not load the ground image. Try a smaller one.')
      gl.generateMipmap(gl.TEXTURE_2D)
    }
    last = ground
    return vertices
  }
  return {
    draw(ground: SceneGround, height: number, bounds: Box, view: SceneView, mode: 'plain' | 'lit' | 'picking') {
      gl.bindVertexArray(vao)
      gl.useProgram(program)
      const vertices = upload(ground)
      const { low, high } = clearBox(bounds, height, view.origin)
      gl.uniformMatrix4fv(uniforms.projection, false, view.matrix)
      gl.uniform3fv(uniforms.origin, view.origin)
      gl.uniform1f(uniforms.height, height)
      gl.uniform4fv(uniforms.eye, view.eye)
      gl.uniform3fv(uniforms.low, low)
      gl.uniform3fv(uniforms.high, high)
      const opacity = Math.max(0, Math.min(1, ground.opacity ?? 1))
      gl.uniform1f(uniforms.opacity, opacity * (mode === 'lit' ? groundAlpha : 1))
      gl.uniform1i(uniforms.picking, +(mode === 'picking'))
      // Let returns, lines and sheets lying exactly on the ground win.
      gl.enable(gl.POLYGON_OFFSET_FILL)
      gl.polygonOffset(2, 2)
      gl.uniform1i(uniforms.solid, 1)
      gl.drawArrays(gl.TRIANGLES, 0, vertices)
      if (mode !== 'picking') {
        // A rise with a faded edge must not cut a hole in the ground behind it.
        gl.uniform1i(uniforms.solid, 0)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        gl.depthMask(false)
        gl.drawArrays(gl.TRIANGLES, 0, vertices)
        gl.depthMask(true)
        gl.disable(gl.BLEND)
      }
      gl.disable(gl.POLYGON_OFFSET_FILL)
    },
    release,
  }
}
