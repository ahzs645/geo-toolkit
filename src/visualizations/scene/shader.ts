// A texture row is also one instanced box batch. A 512-wide layout holds over
// a million centres on WebGL 2's minimum 2048² textures. Each row uses only
// 6144 vertices (three faces per cube), safely inside the Uint16 index range.
export const batchSize = 512

export function sceneTextureRows(count: number, maxTextureSize: number) {
  const rows = Math.max(1, Math.ceil(count / batchSize))
  if (rows > maxTextureSize || batchSize > maxTextureSize)
    throw Error('Too many points for this device. Try a smaller area.')
  return rows
}

// Kinds: 0 points, 1 instanced boxes, 2 mesh/lines, 3 selection ring, 4 gesture preview, 5 overlay points, 6 exposed voxel faces, 7 tiles.
const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 color;
layout(location=2) in vec4 corner;
layout(location=3) in uint primitiveId;

uniform highp sampler2D centres, colors, walls, relief;
uniform highp sampler3D spacing;
// West, south and bottom edge of the spacing grid, and one over its extents.
uniform vec3 spacingLow, spacingScale;
// Diameter in metres where a cell of that grid holds one point, 0 to leave all points the same size. Then pixels per
// metre and the largest diameter in pixels.
uniform vec3 grow;
// Times that size, where only some of the points are drawn.
uniform float thinned;
// Grown points are balls rather than tiles.
uniform bool rounded;
// One-based id of a tile's first point.
uniform uint firstId;
uniform bool useWalls, onRelief;
// West and south edge of the relief, and its cells per metre.
uniform vec4 reliefFrame;
// Position relative to origin. W is 1 where each box has its own faces toward the eye, as on a map.
uniform vec4 eye;
uniform mat4 projection;
uniform vec4 exposedCorners[12];
uniform vec3 origin, faces;
uniform float voxelSize, diameter, previewStride;
uniform int kind;
flat out uint id;
out vec3 rgb;
out vec2 box;
flat out float bulge;

/** Height of the ground between the four relief cells round a place. */
float lift(vec2 at) {
  if (!onRelief) return 0.;
  ivec2 last = textureSize(relief, 0) - 1;
  vec2 cell = clamp((at - reliefFrame.xy) * reliefFrame.zw, vec2(0.), vec2(last));
  ivec2 a = ivec2(cell), b = min(a + 1, last);
  vec2 t = cell - vec2(a);
  return mix(
    mix(texelFetch(relief, a, 0).r, texelFetch(relief, ivec2(b.x, a.y), 0).r, t.x),
    mix(texelFetch(relief, ivec2(a.x, b.y), 0).r, texelFetch(relief, b, 0).r, t.x), t.y);
}

void main() {
  vec3 p = position - origin;
  vec2 foot = position.xy;
  vec3 place = position;
  vec3 side = faces;
  rgb = color;
  box = vec2(0.);
  bulge = 0.;
  id = primitiveId;
  gl_PointSize = diameter;
  if (kind == 7) id = firstId + uint(gl_VertexID);
  if (kind != 2 && kind != 5 && kind != 7) {
    int index = gl_VertexID;
    if (kind == 1) index = gl_InstanceID * ${batchSize} + gl_VertexID / 12;
    if (kind == 6) index = gl_VertexID / 12;
    if (kind == 4) {
      // Jitter within each stratum so regular grids do not collapse into stripes while orbiting.
      float fraction = .05 + .9 * float((index * 4051) % 8192) / 8192.;
      index = int((float(index) + fraction) * previewStride);
    }
    ivec2 uv = ivec2(index % ${batchSize},index / ${batchSize});
    vec4 source = texelFetch(centres, uv, 0);
    if (source.w < 0.) { gl_Position = vec4(2.,2.,2.,1.); return; }
    p = source.xyz - origin;
    place = source.xyz;
    foot = source.xy;
    if (eye.w > 0.) side = mix(vec3(-1.), vec3(1.), greaterThanEqual(eye.xyz - p - vec3(0., 0., lift(foot)), vec3(0.)));
    rgb = texelFetch(colors, uv, 0).rgb;
    id = 1u + uint(index);
    if (kind == 1 || kind == 6) {
      vec4 localCorner = kind == 1 ? corner : exposedCorners[gl_VertexID % 12];
      float height = source.w > 0. ? source.w : voxelSize;
      vec3 offset = localCorner.xyz * side * vec3(voxelSize, voxelSize, height);
      int axis = (gl_VertexID / 4) % 3;
      if (axis < 2 && useWalls) {
        int edge = 2 * axis + (side[axis] > 0. ? 1 : 0);
        float cut = texelFetch(walls, uv, 0)[edge];
        offset.z += offset.z < 0. ? max(cut, 0.) : min(cut, 0.);
      }
      p += offset;
      rgb *= localCorner.w;
      box = vec2(gl_VertexID & 1,(gl_VertexID >> 1) & 1) - .5;
    } else if (kind == 4) {
      p.z += source.w * .5 * side.z;
    }
  }
  p.z += lift(foot);
  gl_Position = projection * vec4(p, 1.);
  // Clip w is eye depth relative to the scene centre, or 1 for orthographic views.
  // Never shrink a selection ring on distant returns.
  float scale = 1. / max(.25, gl_Position.w);
  gl_PointSize = max(1., diameter * (kind == 3 ? max(1., scale) : scale));
  if (grow.x > 0. && (kind == 0 || kind == 4 || kind == 5 || kind == 7)) {
    float density = texture(spacing, (place - spacingLow) * spacingScale).r;
    float pixels = grow.y * scale;
    gl_PointSize = max(gl_PointSize, min(grow.z, grow.x * thinned * pixels * exp2(-10. * density)));
    if (!rounded) return;
    // How much deeper its rim lies than its middle, as on a ball. Away from the eye is along w, or z without perspective.
    vec4 row = vec4(projection[0].w, projection[1].w, projection[2].w, 0.);
    vec3 deep = vec3(projection[0].z, projection[1].z, projection[2].z);
    vec3 away = normalize(dot(row, row) > 0. ? row.xyz : deep) * gl_PointSize * .5 / pixels;
    bulge = .5 * ((gl_Position.z + dot(deep, away)) / (gl_Position.w + dot(row.xyz, away)) - gl_Position.z / gl_Position.w);
  }
}`

const fragment = `#version 300 es
precision highp float;
precision highp int;

uniform int kind;
uniform bool picking, roundPoints;
// 1 for a filled surface, else 0.
uniform float behind;
uniform uint selected;
flat in uint id;
in vec3 rgb;
in vec2 box;
flat in float bulge;
out vec4 result;

void main() {
  // Where points that have grown overlap, each pixel goes to the nearest one, so the edge between them is sharp.
  float rim = bulge > 0. ? 4. * dot(gl_PointCoord - .5, gl_PointCoord - .5) : 0.;
  // A depth written here may leave out a polygon offset, so a filled surface steps behind its own lines by itself.
  gl_FragDepth = gl_FragCoord.z + bulge * rim + behind * (fwidth(gl_FragCoord.z) + 2e-7);
  if ((kind == 0 || kind == 4 || kind == 5 || kind == 7) && roundPoints && distance(gl_PointCoord, vec2(.5)) > .5) discard;
  if (picking) {
    result = vec4((uvec4(id) >> uvec4(0, 8, 16, 24)) & uvec4(255u)) / 255.;
    return;
  }
  vec3 tint = rgb * (1. - .25 * rim);
  if (kind == 1 || kind == 6) {
    if (id == selected && max(abs(box.x), abs(box.y)) > .42) tint = vec3(1., .84, .27);
  } else if (kind == 3) {
    float r = distance(gl_PointCoord, vec2(.5));
    if (r > .5 || r < .23) discard;
    tint = (r < .29 || r > .43) ? vec3(.04, .07, .09) : vec3(1.);
  }
  // Lines are not outlined. They are told apart by an alpha that nobody sees.
  result = vec4(tint, kind == 2 && behind == 0. ? 254. / 255. : 1.);
}`

export function sceneProgram(gl: WebGL2RenderingContext) {
  return linkProgram(gl, vertex, fragment)
}

export function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()
  if (!program) throw Error('Could not allocate a WebGL shader program.')
  const shaders: WebGLShader[] = []
  try {
    for (const [kind, code] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind)
      if (!shader) throw Error('Could not allocate a WebGL shader.')
      shaders.push(shader)
      gl.shaderSource(shader, code)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const error = shaders.map((s) => gl.getShaderInfoLog(s)).find(Boolean) || gl.getProgramInfoLog(program)
      throw Error(error || 'Could not link the WebGL shaders.')
    }
    return program
  } catch (e) {
    gl.deleteProgram(program)
    throw e
  } finally {
    for (const shader of shaders) gl.deleteShader(shader)
  }
}
