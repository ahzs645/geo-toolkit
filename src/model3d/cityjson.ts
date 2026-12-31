/** Decode projected CityJSONSequence solids into indexed local meshes. */
import earcut from 'earcut'
import type { MeshPart, Model3d, ModelAttributes, ModelOrigin, Rgb } from './model.js'

type Point = [number, number, number]
export type ModelBounds = [number, number, number, number, number, number]
export interface CitySurface {
  feature: string
  object: string
  surface: string
  lod: string
}
export interface CitySolidOptions {
  /** Projected coordinates in metres. No reprojection or vertical correction is applied. */
  origin: Extract<ModelOrigin, { kind: 'grid' }>
  name: string
  lod: string
  /** Leave out to take every feature. Requested IDs must all resolve. */
  selected?: ReadonlySet<string>
  color: (surface: CitySurface) => Rgb
  attributes?: (surface: CitySurface) => ModelAttributes
  notes?: string[]
  extras?: Record<string, unknown>
}
interface Solid {
  type: string
  lod: string
  boundaries: number[][][][]
  semantics: { surfaces: { type: string }[]; values: number[][] }
}
interface Feature {
  type: string
  id: string
  vertices: Point[]
  CityObjects: Record<string, { geometry?: Solid[] }>
}
// When a hole lines up with another edge, earcut can omit collinear corners,
// including the end of a bridge to that hole. Split both sides at the original
// corners so the adjacent walls and the triangulated face share whole edges.
function restoreCorners(tri: number[], xy: number[], expected: number) {
  for (let t = 0; t < tri.length && tri.length < expected; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = tri[t + k],
        b = tri[t + ((k + 1) % 3)],
        c = tri[t + ((k + 2) % 3)]
      const dx = xy[2 * b] - xy[2 * a],
        dy = xy[2 * b + 1] - xy[2 * a + 1]
      const length2 = dx * dx + dy * dy
      let split = -1
      for (let j = 0; j < xy.length / 2; j++) {
        if (j === a || j === b || j === c) continue
        const x = xy[2 * j] - xy[2 * a],
          y = xy[2 * j + 1] - xy[2 * a + 1],
          along = x * dx + y * dy
        if (along > 0 && along < length2 && x * dy === y * dx) {
          split = j
          break
        }
      }
      if (split < 0) continue
      tri.splice(t, 3, a, split, c)
      tri.push(split, b, c)
      t -= 3
      break
    }
  }
}
function triple(v: unknown): v is Point {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)
}

/** Project each polygon onto its most stable coordinate plane. Reuse the original
 * quantized vertices, preserve holes and restore the source ring's orientation. */
function triangles(polygon: number[][], vertices: Point[], scale: Point, object: string) {
  if (
    !polygon.length ||
    polygon.some((ring) => ring.length < 3 || ring.some((i) => !Number.isInteger(i) || !vertices[i]))
  )
    throw Error(`Invalid face in ${object}`)
  const outer = polygon[0]
  const normal = [0, 0, 0]
  const start = vertices[outer[0]]
  for (let i = 0; i < outer.length; i++) {
    const a = vertices[outer[i]],
      b = vertices[outer[(i + 1) % outer.length]]
    for (let j = 0; j < 3; j++) {
      const x = (j + 1) % 3,
        y = (j + 2) % 3
      normal[j] += (a[x] - start[x]) * (b[y] - start[y]) - (a[y] - start[y]) * (b[x] - start[x])
    }
  }
  // Choose the dominant axis in physical space, then work entirely in the integer
  // lattice. Adding a large translation before earcut can turn three exactly
  // collinear millimetre coordinates into a triangle that collapses in a GLB.
  const magnitudes = normal.map((n, i) => Math.abs(n / scale[i]))
  const axis = magnitudes.indexOf(Math.max(...magnitudes))
  if (!normal[axis]) throw Error(`Zero area face in ${object}`)
  const x = (axis + 1) % 3,
    y = (axis + 2) % 3
  const flat: number[] = [],
    ids: number[] = [],
    holes: number[] = []
  for (const ring of polygon) {
    if (ids.length) holes.push(ids.length)
    for (const i of ring) {
      flat.push(vertices[i][x] - start[x], vertices[i][y] - start[y])
      ids.push(i)
    }
  }
  const result = earcut(flat, holes)
  const expected = 3 * (ids.length - 2 + 2 * holes.length)
  if (result.length < expected) restoreCorners(result, flat, expected)
  if (result.length !== expected) throw Error(`Incomplete triangulation in ${object}`)
  for (let i = 0; i < result.length; i += 3) {
    const a = vertices[ids[result[i]]],
      b = vertices[ids[result[i + 1]]],
      c = vertices[ids[result[i + 2]]]
    const area = (b[x] - a[x]) * (c[y] - a[y]) - (b[y] - a[y]) * (c[x] - a[x])
    if (!area) throw Error(`Degenerate triangle in ${object}`)
    if (area * normal[axis] < 0) [result[i + 1], result[i + 2]] = [result[i + 2], result[i + 1]]
  }
  return result.map((i) => ids[i])
}

function meshParts(
  feature: Feature,
  object: string,
  solid: Solid,
  vertices: Point[],
  scale: Point,
  options: CitySolidOptions,
) {
  if (solid.type !== 'Solid' || solid.boundaries.length !== 1 || !solid.boundaries[0].length)
    throw Error(`Expected a single exterior shell in ${object}`)
  const groups = new Map<string, number[]>()
  const edges = new Set<string>()
  // Verify edge incidence across material boundaries, not just within a single face.
  const keys = feature.vertices.map((p) => p.join(','))
  for (const [i, face] of solid.boundaries[0].entries()) {
    const value = solid.semantics?.values[0]?.[i]
    const kind = solid.semantics?.surfaces[value]?.type
    if (typeof kind !== 'string' || !kind) throw Error(`Missing surface semantics in ${object}`)
    const indices = groups.get(kind) ?? []
    const tris = triangles(face, feature.vertices, scale, object)
    for (let j = 0; j < tris.length; j++) {
      const from = keys[tris[j]],
        to = keys[tris[j % 3 === 2 ? j - 2 : j + 1]]
      const edge = from + '|' + to
      if (edges.has(edge)) throw Error(`Repeated directed edge in ${object}`)
      edges.add(edge)
      indices.push(tris[j])
    }
    groups.set(kind, indices)
  }
  for (const edge of edges) {
    const [a, b] = edge.split('|')
    if (!edges.has(b + '|' + a)) throw Error(`Unpaired edge in ${object}`)
  }
  const parts: MeshPart[] = []
  for (const [kind, tri] of groups) {
    const lookup = new Map<number, number>()
    const positions: number[] = []
    const indices = tri.map((i) => {
      let j = lookup.get(i)
      if (j === undefined) {
        j = lookup.size
        lookup.set(i, j)
        positions.push(...vertices[i])
      }
      return j
    })
    const surface = { feature: feature.id, object, surface: kind, lod: solid.lod }
    parts.push({
      name: object + '-' + kind,
      positions,
      indices,
      color: options.color(surface),
      attributes: { ...options.attributes?.(surface), ...surface },
    })
  }
  return parts
}

/** Extent of the actual geometry in local XYZ. A file header may be only a 2D extent. */
export function modelBounds(parts: readonly MeshPart[]): ModelBounds {
  const bounds: ModelBounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (const { positions } of parts) {
    for (let j = 0; j < positions.length; j++) {
      const k = j % 3
      bounds[k] = Math.min(bounds[k], positions[j])
      bounds[k + 3] = Math.max(bounds[k + 3], positions[j])
    }
  }
  if (!bounds.every(Number.isFinite)) throw Error('Expected finite model bounds')
  return bounds
}

/** CityJSON 2.0 sequence with an initial transform and one feature per line.
 * Reject unsupported shells and incomplete selections instead of exporting a partial solid. */
export function cityJsonSolids(text: string, options: CitySolidOptions): Model3d {
  const [first, ...lines] = text.trim().split(/\r?\n/)
  const header = JSON.parse(first)
  const scale = header.transform?.scale,
    translate = header.transform?.translate
  const { origin, selected } = options
  const offset = [origin.easting, origin.northing, origin.elevation]
  if (
    header.type !== 'CityJSON' ||
    header.version !== '2.0' ||
    !triple(scale) ||
    scale.some((n) => n <= 0) ||
    !triple(translate) ||
    !triple(offset)
  )
    throw Error('Expected a CityJSON 2.0 transform and a projected origin')
  const reference = header.metadata?.referenceSystem
  const epsg = typeof reference === 'string' ? reference.match(/EPSG(?:\/0\/|:)(\d+)$/i) : null
  if (epsg && Number(epsg[1]) !== origin.epsg) throw Error('Model and origin use different coordinate systems')
  const parts: MeshPart[] = []
  const used = new Set<string>()
  for (const line of lines) {
    if (!line.trim()) continue
    const f: Feature = JSON.parse(line)
    if (f.type !== 'CityJSONFeature' || typeof f.id !== 'string' || !f.id) throw Error('Expected a CityJSON feature ID')
    if (selected && !selected.has(f.id)) continue
    if (used.has(f.id)) throw Error(`Repeated feature ${f.id}`)
    used.add(f.id)
    const vertices = f.vertices.map((p) => {
      if (!triple(p) || !p.every(Number.isSafeInteger)) throw Error(`Invalid vertex in ${f.id}`)
      return p.map((n, k) => n * scale[k] + (translate[k] - offset[k])) as Point
    })
    const previous = parts.length
    for (const [name, member] of Object.entries(f.CityObjects)) {
      for (const geometry of member.geometry ?? []) {
        if (geometry.lod === options.lod) parts.push(...meshParts(f, name, geometry, vertices, scale, options))
      }
    }
    if (parts.length === previous) throw Error(`No LoD ${options.lod} solid for ${f.id}`)
  }
  if (!used.size || (selected && used.size !== selected.size)) throw Error('Missing selected CityJSON features')
  const bounds = modelBounds(parts).map((n, i) => n + offset[i % 3])
  return {
    name: options.name,
    origin,
    notes: options.notes ?? [],
    parts,
    extras: { ...options.extras, projectedBounds: bounds, featureCount: used.size, lod: options.lod },
  }
}
