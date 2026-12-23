import type { Geometry, Position } from 'geojson'
import type { Cursor } from './bytes.js'
import { curvePoints, readCurves, type Curve } from './curves.js'
import { polygonsFromRings } from './rings.js'

/** How a layer's whole-number coordinates turn into map units. */
export type Grid = {
  x: number
  y: number
  scale: number
  z?: number
  zScale?: number
  tolerance: number
}
export type Box = [number, number, number, number]
export type GeometryOptions = {
  grid: Grid
  /** Heights as a third coordinate, where the layer has them. */
  heights: boolean
  /** The farthest a chord may be from a true curve, in map units. */
  deviation: number
  /** Leave out shapes that do not touch this box, in the layer's own coordinates. */
  box?: Box
}
export class UnsupportedShape extends Error {
  override name = 'UnsupportedShape'
}
/** `outside` when the shape is not in the box asked for. */
export type Shape = { geometry: Geometry | null; curved: boolean; surface: boolean } | 'outside'

const Z = 0x80000000
const CURVES = 0x20000000
const M = 0x40000000
type Family = 'point' | 'multipoint' | 'line' | 'polygon' | 'multipatch'
// Shape types from Esri's extended shapefile format: [family, has Z, has M]; the general ones carry flags.
const TYPES: Record<number, [Family, boolean, boolean]> = {
  1: ['point', false, false], 9: ['point', true, false], 11: ['point', true, true], 21: ['point', false, true],
  8: ['multipoint', false, false], 20: ['multipoint', true, false], 18: ['multipoint', true, true], 28: ['multipoint', false, true],
  3: ['line', false, false], 10: ['line', true, false], 13: ['line', true, true], 23: ['line', false, true],
  5: ['polygon', false, false], 19: ['polygon', true, false], 15: ['polygon', true, true], 25: ['polygon', false, true],
  32: ['multipatch', true, false], 31: ['multipatch', true, true],
} // prettier-ignore
const GENERAL: Record<number, Family> = { 50: 'line', 51: 'polygon', 52: 'point', 53: 'multipoint', 54: 'multipatch' }

const outside = (box: Box, x0: number, y0: number, x1: number, y1: number) =>
  x1 < box[0] || y1 < box[1] || x0 > box[2] || y0 > box[3]
const nothing = { geometry: null, curved: false, surface: false }

/** One shape. `from` covers exactly the shape's own bytes. */
export function readShape(from: Cursor, { grid, heights, deviation, box }: GeometryOptions): Shape {
  if (from.at >= from.end) return nothing
  const type = from.varuint()
  if (type === 0) return nothing
  const base = type % 256
  const flag = (bit: number) => Math.floor(type / bit) % 2 === 1
  const [family, hasZ] = TYPES[base] ?? [GENERAL[base], flag(Z), flag(M)]
  const hasM = TYPES[base]?.[2] ?? flag(M)
  if (!family) throw new UnsupportedShape(`A shape is of an unknown kind (${base}).`)
  const withZ = hasZ && heights && !!grid.zScale
  const height = (value: number) => value / grid.zScale! + grid.z!

  if (family === 'point') {
    const [x, y] = [from.varuint(), from.varuint()]
    if (!x || !y) return nothing
    const point: Position = [(x - 1) / grid.scale + grid.x, (y - 1) / grid.scale + grid.y]
    if (box && outside(box, point[0], point[1], point[0], point[1])) return 'outside'
    if (withZ) {
      const z = from.varuint()
      if (z) point.push(height(z - 1))
    }
    return { geometry: { type: 'Point', coordinates: point }, curved: false, surface: false }
  }

  const count = from.varuint()
  if (!count) return nothing
  if (family === 'multipatch') from.varuint()
  const partCount = family === 'multipoint' ? 1 : from.varuint()
  const curveCount =
    !TYPES[base] && flag(CURVES) && family !== 'multipoint' && family !== 'multipatch' ? from.varuint() : 0
  const x0 = from.varuint() / grid.scale + grid.x
  const y0 = from.varuint() / grid.scale + grid.y
  const x1 = from.varuint() / grid.scale + x0
  const y1 = from.varuint() / grid.scale + y0
  if (box && outside(box, x0, y0, x1, y1)) return 'outside'
  // A vertex takes at least two bytes: a count beyond that is damage, not a shape to allocate for.
  if (count * 2 > from.end - from.at || partCount > count)
    throw new UnsupportedShape('A shape claims more vertices than it holds.')

  const sizes: number[] = []
  let left = count
  for (let i = 1; i < partCount; i++) {
    const size = from.varuint()
    sizes.push(size)
    left -= size
  }
  sizes.push(left)
  if (left < 0) throw new UnsupportedShape('A shape’s parts hold more vertices than the shape.')
  const kinds = family === 'multipatch' ? sizes.map(() => from.varuint() & 0xf) : []

  const points: Position[] = new Array(count)
  for (let i = 0, dx = 0, dy = 0; i < count; i++) {
    dx += from.varint()
    dy += from.varint()
    points[i] = [dx / grid.scale + grid.x, dy / grid.scale + grid.y]
  }
  if (hasZ && (withZ || curveCount))
    for (let i = 0, dz = 0; i < count; i++) {
      dz += from.varint()
      if (withZ) points[i].push(height(dz))
    }
  let curves = new Map<number, Curve>()
  if (curveCount) {
    // Measures are not kept; a single 0x42 stands for a shape whose measures are all missing.
    if (hasM) {
      if (from.bytes[from.at] === 0x42) from.skip(1)
      else for (let i = 0; i < count; i++) from.varint()
    }
    curves = readCurves(from, curveCount)
  }

  if (family === 'multipoint')
    return { geometry: { type: 'MultiPoint', coordinates: points }, curved: false, surface: false }

  const parts: Position[][] = []
  for (let i = 0, start = 0; i < sizes.length; start += sizes[i++]) {
    if (!curves.size) {
      if (sizes[i]) parts.push(sizes.length === 1 ? points : points.slice(start, start + sizes[i]))
      continue
    }
    const part: Position[] = []
    for (let k = start; k < start + sizes[i]; k++) {
      part.push(points[k])
      const curve = k + 1 < start + sizes[i] ? curves.get(k) : undefined
      if (!curve) continue
      const [a, b] = [points[k], points[k + 1]]
      const added: Position[] = curvePoints(a, b, curve, deviation)
      added.forEach((p, n) => {
        if (withZ && a.length > 2 && b.length > 2) p.push(a[2] + ((b[2] - a[2]) * (n + 1)) / (added.length + 1))
        part.push(p)
      })
    }
    if (part.length) parts.push(part)
  }
  const curved = curves.size > 0
  if (family === 'multipatch') return { geometry: patches(parts, kinds), curved, surface: true }
  if (family === 'line') {
    const lines = parts.filter((part) => part.length > 1)
    if (!lines.length) return nothing
    return { geometry: { type: 'MultiLineString', coordinates: lines }, curved, surface: false }
  }
  for (const ring of parts) {
    const [first, last] = [ring[0], ring[ring.length - 1]]
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first])
  }
  const polygons = polygonsFromRings(parts)
  if (!polygons.length) return nothing
  return { geometry: { type: 'MultiPolygon', coordinates: polygons }, curved, surface: false }
}

/** A 3D surface as its faces, seen from above: triangles from strips and fans, and rings as they are. */
function patches(parts: Position[][], kinds: number[]): Geometry | null {
  const faces: Position[][][] = []
  parts.forEach((part, i) => {
    const kind = kinds[i]
    const face = (...corners: Position[]) => faces.push([[...corners, corners[0]]])
    if (kind === 0) for (let k = 2; k < part.length; k++) face(part[k - 2], part[k - 1], part[k])
    else if (kind === 1) for (let k = 2; k < part.length; k++) face(part[0], part[k - 1], part[k])
    else if (kind === 6) for (let k = 2; k < part.length; k += 3) face(part[k - 2], part[k - 1], part[k])
    else if (part.length > 2) {
      const [first, last] = [part[0], part[part.length - 1]]
      const ring = first.every((v, n) => v === last[n]) ? part : [...part, first]
      if (kind === 3 && faces.length) faces[faces.length - 1].push(ring)
      else faces.push([ring])
    }
  })
  return faces.length ? { type: 'MultiPolygon', coordinates: faces } : null
}
