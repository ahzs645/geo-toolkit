/** Host-defined Cartesian coordinates. The writer preserves axes and units. */
export type ObjVertex = readonly [x: number, y: number, z: number]

/** An indexed triangle mesh, written vertex for vertex: nothing is merged, dropped or checked for thin faces. */
export interface ObjMesh {
  /** x, y and z of each vertex in turn. */
  positions: ArrayLike<number>
  /** Three vertex numbers per triangle, from 0. */
  indices: ArrayLike<number>
  /** x, y and z of each vertex's normal. Without them the mesh is written flat-shaded. */
  normals?: ArrayLike<number>
}

export interface ObjMaterial {
  name: string
  /** sRGB, each 0 to 1. */
  color: readonly [red: number, green: number, blue: number]
  /** From 0 to 1. Defaults to 1. */
  opacity?: number
}

export interface ObjObject {
  name: string
  /** One comment per entry, without the leading #. */
  comments?: readonly string[]
  /** Ordered polygon vertices. Omit the repeated closing point. */
  faces?: Iterable<readonly ObjVertex[]>
  /** Polylines. Repeat the first point to close a line. */
  lines?: Iterable<readonly ObjVertex[]>
  mesh?: ObjMesh
  /** A material's name in the library that `materialLibrary` names. */
  material?: string
}

export interface ObjOptions {
  /** File-level comments, without the leading #. */
  comments?: readonly string[]
  /** Fixed decimal places from 0 to 100. Defaults to the original numeric precision. */
  precision?: number
  /** Share equal serialized positions within each object. Defaults to true. */
  reuseVertices?: boolean
  /** The `.mtl` file beside the `.obj` (see `toObjMaterials`). Readers look for it by this name. */
  materialLibrary?: string
}

// A backslash can continue an OBJ record onto the next line.
const comment = (text: string) => '# ' + text.replace(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')

/** One token: whitespace would end it, and # would start a comment. */
const token = (text: string) => text.trim().replace(/[\s#\\\p{Cc}\p{Cf}]+/gu, '_')

/** Fixed decimals, never a minus sign on a zero. */
function fixedText(value: number, precision: number) {
  const text = value.toFixed(precision)
  return Number(text) === 0 ? (0).toFixed(precision) : text
}

/** The material library (`.mtl`) for the materials an OBJ names: matt, in the given colours. */
export function toObjMaterials(
  materials: Iterable<ObjMaterial>,
  { comments = [] }: { comments?: readonly string[] } = {},
): string {
  const output = comments.map(comment)
  for (const { name, color, opacity = 1 } of materials) {
    if (![...color, opacity].every((value) => value >= 0 && value <= 1))
      throw new RangeError('OBJ material colours and opacity run from 0 to 1.')
    const rgb = color.map((value) => fixedText(value, 4)).join(' ')
    output.push(`newmtl ${token(name)}`, 'Ka 0 0 0', `Kd ${rgb}`, 'Ks 0 0 0')
    output.push(`d ${Number(opacity.toFixed(4))}`, 'illum 1', '')
  }
  return output.join('\n') + '\n'
}

/** Check the coordinates that readers will see, including rounding and signed zero. */
function checkFace(points: ObjVertex[]) {
  if (new Set(points.map((point) => point.join(' '))).size !== points.length)
    throw new RangeError('An OBJ face has coincident vertices at the output precision.')

  // The first edge and at least one other vertex must span an area in 3D.
  // Checking only XY would reject vertical walls.
  const [[x, y, z], b] = points
  const dx = b[0] - x
  const dy = b[1] - y
  const dz = b[2] - z
  for (let i = 2; i < points.length; i++) {
    const [u, v, w] = points[i]
    if (dy * (w - z) !== dz * (v - y) || dz * (u - x) !== dx * (w - z) || dx * (v - y) !== dy * (u - x)) return
  }
  throw new RangeError('An OBJ face is collinear at the output precision.')
}

/** Serialize Wavefront OBJ geometry in input order, preserving face winding. */
export function toWavefrontObj(
  objects: Iterable<ObjObject>,
  { comments, precision, reuseVertices = true, materialLibrary }: ObjOptions = {},
): string {
  if (precision !== undefined && (!Number.isInteger(precision) || precision < 0 || precision > 100))
    throw new RangeError('OBJ precision must be an integer from 0 to 100.')
  const output: string[] = []
  const writeComments = (entries: readonly string[] = []) => {
    for (const entry of entries) output.push(comment(entry))
  }
  writeComments(comments)
  if (materialLibrary) output.push('mtllib ' + token(materialLibrary))
  const numbers = (values: readonly number[], digits = precision) => {
    if (!values.every(Number.isFinite)) throw new RangeError('An OBJ vertex requires three finite coordinates.')
    return values.map((n) => (digits === undefined ? n : fixedText(n, digits))).join(' ')
  }
  let nextVertex = 1
  let nextNormal = 1
  let objectCount = 0
  for (const object of objects) {
    objectCount++
    const name = token(object.name)
    output.push('o ' + (name || 'object_' + objectCount))
    writeComments(object.comments)
    if (object.material) output.push('usemtl ' + token(object.material))
    // Keep each object independent, while OBJ indices span the entire file.
    const indices = reuseVertices ? new Map<string, number>() : null
    const vertex = (key: string) => {
      const existing = indices?.get(key)
      if (existing !== undefined) return existing
      const index = nextVertex++
      indices?.set(key, index)
      output.push('v ' + key)
      return index
    }
    const write = (kind: 'f' | 'l', points: readonly ObjVertex[]) => {
      if (kind === 'f' && (!points || points.length < 3))
        throw new RangeError('An OBJ face requires at least three vertices.')
      if (kind === 'l' && (!points || points.length < 2))
        throw new RangeError('An OBJ line requires at least two vertices.')
      const positions: ObjVertex[] = []
      const refs: number[] = []
      // Unlike Array.map, iteration visits holes in sparse input arrays.
      for (const point of points) {
        if (
          point?.length !== 3 ||
          !Number.isFinite(point[0]) ||
          !Number.isFinite(point[1]) ||
          !Number.isFinite(point[2])
        )
          throw new RangeError('An OBJ vertex requires three finite coordinates.')
        const fixed = precision === undefined ? undefined : point.map((n) => fixedText(n, precision))
        if (kind === 'f') positions.push(fixed ? [Number(fixed[0]), Number(fixed[1]), Number(fixed[2])] : point)
        refs.push(vertex((fixed ?? point).join(' ')))
      }
      if (kind === 'f') checkFace(positions)
      output.push(kind + ' ' + refs.join(' '))
    }
    for (const face of object.faces ?? []) write('f', face)
    for (const line of object.lines ?? []) write('l', line)
    if (object.mesh) {
      const { positions, indices, normals } = object.mesh
      const count = positions.length / 3
      if (!Number.isInteger(count) || indices.length % 3 || (normals && normals.length !== positions.length))
        throw new RangeError('An OBJ mesh needs three numbers per vertex, normal and triangle.')
      const triple = (values: ArrayLike<number>, i: number) => [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]]
      for (let i = 0; i < count; i++) output.push('v ' + numbers(triple(positions, i)))
      if (normals) for (let i = 0; i < count; i++) output.push('vn ' + numbers(triple(normals, i), 4))
      output.push(normals ? 's 1' : 's off')
      // Normals have their own numbering, which falls behind the vertices' after an object without any.
      for (let t = 0; t < indices.length / 3; t++) {
        const corners = triple(indices, t).map((i) => {
          if (!Number.isInteger(i) || i < 0 || i >= count) throw new RangeError('An OBJ triangle names no vertex.')
          return normals ? `${nextVertex + i}//${nextNormal + i}` : nextVertex + i
        })
        output.push('f ' + corners.join(' '))
      }
      nextVertex += count
      if (normals) nextNormal += count
    }
  }
  return output.length ? output.join('\n') + '\n' : ''
}
