/** Host-defined Cartesian coordinates. The writer preserves axes and units. */
export type ObjVertex = readonly [x: number, y: number, z: number]

export interface ObjObject {
  name: string
  /** One comment per entry, without the leading #. */
  comments?: readonly string[]
  /** Ordered polygon vertices. Omit the repeated closing point. */
  faces?: Iterable<readonly ObjVertex[]>
  /** Polylines. Repeat the first point to close a line. */
  lines?: Iterable<readonly ObjVertex[]>
}

export interface ObjOptions {
  /** File-level comments, without the leading #. */
  comments?: readonly string[]
  /** Fixed decimal places from 0 to 100. Defaults to the original numeric precision. */
  precision?: number
  /** Share equal serialized positions within each object. Defaults to true. */
  reuseVertices?: boolean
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
  { comments, precision, reuseVertices = true }: ObjOptions = {},
): string {
  if (precision !== undefined && (!Number.isInteger(precision) || precision < 0 || precision > 100))
    throw new RangeError('OBJ precision must be an integer from 0 to 100.')
  const output: string[] = []
  const writeComments = (entries: readonly string[] = []) => {
    // A backslash can continue an OBJ record onto the next line.
    for (const entry of entries) output.push('# ' + entry.replace(/[\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '))
  }
  writeComments(comments)
  let nextVertex = 1
  let objectCount = 0
  for (const object of objects) {
    objectCount++
    const name = object.name.trim().replace(/[^\p{L}\p{M}\p{N}_.-]+/gu, '_')
    output.push('o ' + (name || 'object_' + objectCount))
    writeComments(object.comments)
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
        const fixed = precision === undefined ? undefined : point.map((n) => n.toFixed(precision))
        if (kind === 'f') positions.push(fixed ? [Number(fixed[0]), Number(fixed[1]), Number(fixed[2])] : point)
        refs.push(vertex((fixed ?? point).join(' ')))
      }
      if (kind === 'f') checkFace(positions)
      output.push(kind + ' ' + refs.join(' '))
    }
    for (const face of object.faces ?? []) write('f', face)
    for (const line of object.lines ?? []) write('l', line)
  }
  return output.length ? output.join('\n') + '\n' : ''
}
