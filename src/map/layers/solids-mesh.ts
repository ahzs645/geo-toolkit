import type { Geometry, Position } from 'geojson'
import earcut from 'earcut'

/** A feature that stands in a scene: raised over the ground or the sea, and drawn up to a height where it is extruded. */
export type MapSolid = {
  id: string
  /** Longitude and latitude. A third number is not read: heights are given by `lift`. */
  geometry: Geometry
  /** Metres over what it stands on: one for all its corners, or one for each in the order they are stored. Default 0. */
  lift?: number | readonly number[]
  /** Metres that it is extruded by, or up to with `extrusion: 'absolute'`. Without one it stays a point, a line or a sheet. */
  extrude?: number
  /** `#rrggbb`. Points and areas are filled with it; none leaves the outline. */
  fill?: string
  /** 0 to 1, of the fill. */
  opacity?: number
  /** `#rrggbb`: the edges of an area or a wall, a line itself, the ring round a point. */
  outline?: string
  /** Of the outline or the line, in pixels. */
  width?: number
  /** Of a point across, in pixels. */
  size?: number
}
/** What heights are over, and where the tops of extruded features are, by the names ArcGIS Pro gives them. */
export type SolidsPlacing = {
  base: 'ground' | 'sea'
  /**
   * `base`: each corner by the height, so a roof slopes with the ground. `min` and `max`: a flat roof, over the lowest or
   * the highest corner. `absolute`: a flat roof at that height over the sea.
   */
  extrusion?: 'base' | 'min' | 'max' | 'absolute'
}
/** Bytes of a corner of a face: x, y, z, then its normal and its colour. */
export const FACE_STRIDE = 20
/** Numbers of a line piece: its ends as x, y, z, then colour and width. */
export const PIECE_STRIDE = 32
export const DOT_STRIDE = 28

const EARTH = 2 * Math.PI * 6371008.8
export const mercatorX = (lng: number) => (lng + 180) / 360
export const mercatorY = (lat: number) => 0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)
/** Metres on the ground of one Mercator unit at a latitude. */
export const metresPerUnit = (lat: number) => EARTH * Math.cos((lat * Math.PI) / 180)

/** One corner with its two heights: where the feature is, and the top it is extruded to. */
type Nodes = { x: number[]; y: number[]; lng: number[]; lat: number[]; lift: number[] }
/** A corner of a drawing: the node, and whether it is its top. */
type Corner = readonly [node: number, top: 0 | 1]

const colorBytes = (hex: string | undefined, opacity = 1): [number, number, number, number] => {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return [0, 0, 0, 0]
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).concat(Math.round(opacity * 255)) as never
}
const clear = (hex: string | undefined) => !hex || !/^#[0-9a-f]{6}$/i.test(hex)

/**
 * What a layer of solids draws, in arrays for the graphics card. Places are web Mercator (0 to 1 across the world) from
 * an origin near them. The shapes are made once; `setGround` moves them up and down when the ground under them is known.
 */
export class SolidsMesh {
  readonly origin: [number, number]
  readonly faces: ArrayBuffer
  readonly pieces: ArrayBuffer
  readonly dots: ArrayBuffer
  readonly faceCount: number
  readonly pieceCount: number
  readonly dotCount: number
  /** West, south, east and north of each feature. */
  readonly bounds: Float64Array
  /** Two heights for each corner, in metres over the sea. */
  readonly heights: Float32Array
  private readonly nodes: Nodes = { x: [], y: [], lng: [], lat: [], lift: [] }
  private readonly nodeStart: number[] = []
  private readonly faceStart: number[] = []
  private readonly pieceStart: number[] = []
  private readonly dotStart: number[] = []
  private readonly faceCorners: Corner[] = []
  private readonly faceSides: number[] = []
  private readonly pieceEnds: Corner[] = []
  private readonly dotCorners: Corner[] = []
  private readonly faceView: DataView
  private readonly pieceView: DataView
  private readonly dotView: DataView

  constructor(
    readonly solids: readonly MapSolid[],
    readonly placing: SolidsPlacing,
    /** Metres between the corners that long edges get where they follow the ground. */
    readonly step = 25,
  ) {
    const first = firstPosition(solids)
    this.origin = [mercatorX(first[0]), mercatorY(first[1])]
    this.bounds = new Float64Array(solids.length * 4)
    solids.forEach((solid, i) => {
      this.nodeStart.push(this.nodes.x.length)
      this.faceStart.push(this.faceCorners.length)
      this.pieceStart.push(this.pieceEnds.length / 2)
      this.dotStart.push(this.dotCorners.length)
      this.add(solid)
      const { lng, lat } = this.nodes
      const box = [Infinity, Infinity, -Infinity, -Infinity]
      for (let n = this.nodeStart[i]; n < lng.length; n++) {
        box[0] = Math.min(box[0], lng[n])
        box[1] = Math.min(box[1], lat[n])
        box[2] = Math.max(box[2], lng[n])
        box[3] = Math.max(box[3], lat[n])
      }
      this.bounds.set(box, i * 4)
    })
    this.nodeStart.push(this.nodes.x.length)
    this.faceStart.push(this.faceCorners.length)
    this.pieceStart.push(this.pieceEnds.length / 2)
    this.dotStart.push(this.dotCorners.length)
    this.faceCount = this.faceCorners.length
    this.pieceCount = this.pieceEnds.length / 2
    this.dotCount = this.dotCorners.length
    this.heights = new Float32Array(this.nodes.x.length * 2)
    this.faceView = new DataView((this.faces = new ArrayBuffer(this.faceCount * FACE_STRIDE)))
    this.pieceView = new DataView((this.pieces = new ArrayBuffer(this.pieceCount * PIECE_STRIDE)))
    this.dotView = new DataView((this.dots = new ArrayBuffer(this.dotCount * DOT_STRIDE)))
    solids.forEach((_, i) => {
      this.raise(i, null)
      this.write(i)
    })
  }

  /** The feature that a corner of a face, a line piece or a point belongs to. */
  owner(kind: 'face' | 'piece' | 'dot', at: number): number {
    const starts = kind === 'face' ? this.faceStart : kind === 'piece' ? this.pieceStart : this.dotStart
    let [low, high] = [0, starts.length - 1]
    while (low < high - 1) {
      const middle = (low + high) >> 1
      if (starts[middle] <= at) low = middle
      else high = middle
    }
    return low
  }
  /**
   * Puts one feature on the ground: `ground` gives its height in metres, null where it is not known yet. Says whether
   * anything moved, and then the arrays hold it. Features placed over the sea stay.
   */
  setGround(feature: number, ground: (lng: number, lat: number) => number | null): boolean {
    if (this.placing.base === 'sea') return false
    const moved = this.raise(feature, ground)
    if (moved) this.write(feature)
    return moved
  }
  /** The bytes of the arrays that belong to some features in a row. */
  range(kind: 'faces' | 'pieces' | 'dots', from: number, to: number): [start: number, end: number] {
    const starts = kind === 'faces' ? this.faceStart : kind === 'pieces' ? this.pieceStart : this.dotStart
    const stride = kind === 'faces' ? FACE_STRIDE : kind === 'pieces' ? PIECE_STRIDE : DOT_STRIDE
    return [starts[from] * stride, starts[to + 1] * stride]
  }

  private node([lng, lat]: Position, lift: number) {
    const { nodes } = this
    nodes.x.push(mercatorX(lng) - this.origin[0])
    nodes.y.push(mercatorY(lat) - this.origin[1])
    nodes.lng.push(lng)
    nodes.lat.push(lat)
    return nodes.lift.push(lift) - 1
  }
  /** The nodes along a path, with more between them where it follows the ground; `own` marks those of the path. */
  private path(positions: readonly Position[], lifts: (at: number) => number) {
    const list: number[] = []
    const own: boolean[] = []
    positions.forEach((to, i) => {
      if (i > 0 && this.placing.base === 'ground') {
        const from = positions[i - 1]
        const long = Math.hypot((to[0] - from[0]) * Math.cos((to[1] * Math.PI) / 180), to[1] - from[1]) * (EARTH / 360)
        const parts = Math.min(64, Math.ceil(long / this.step))
        for (let k = 1; k < parts; k++) {
          const t = k / parts
          const at = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]
          list.push(this.node(at, lifts(i - 1) + (lifts(i) - lifts(i - 1)) * t))
          own.push(false)
        }
      }
      list.push(this.node(to, lifts(i)))
      own.push(true)
    })
    return { list, own }
  }
  private face(a: Corner, b: Corner, c: Corner, side: number) {
    this.faceCorners.push(a, b, c)
    this.faceSides.push(side)
  }
  private add(solid: MapSolid) {
    const { lift = 0, extrude } = solid
    let corner = 0
    const next = (count: number) => {
      const start = corner
      corner += count
      return (at: number) => (typeof lift === 'number' ? lift : (lift[start + at] ?? 0)) || 0
    }
    const high = extrude !== undefined && Number.isFinite(extrude)
    const filled = !clear(solid.fill) && (solid.opacity ?? 1) > 0
    const edged = !clear(solid.outline) && (solid.width ?? 1) > 0
    const line = (from: Corner, to: Corner) => this.pieceEnds.push(from, to)
    const area = (rings: Position[][]) => {
      const flat: number[] = []
      const holes: number[] = []
      const all: number[] = []
      for (const ring of rings) {
        const lifts = next(ring.length)
        // The last corner is the first again.
        const { list, own } = this.path(ring, lifts)
        list.pop()
        own.pop()
        if (list.length < 3) continue
        if (all.length) holes.push(all.length)
        all.push(...list)
        for (const n of list) flat.push(this.nodes.x[n], this.nodes.y[n])
        list.forEach((n, i) => {
          const m = list[(i + 1) % list.length]
          if (high && filled) {
            this.face([n, 0], [m, 0], [m, 1], WALL)
            this.face([n, 0], [m, 1], [n, 1], WALL)
          }
          if (!edged) return
          line([n, 0], [m, 0])
          if (!high) return
          line([n, 1], [m, 1])
          if (own[i]) line([n, 0], [n, 1])
        })
      }
      if (!filled || !all.length) return
      const corners = earcut(flat, holes)
      for (let i = 0; i < corners.length; i += 3) {
        const [a, b, c] = [all[corners[i]], all[corners[i + 1]], all[corners[i + 2]]]
        this.face([a, high ? 1 : 0], [b, high ? 1 : 0], [c, high ? 1 : 0], ROOF)
        if (high && (this.placing.base === 'sea' || lift !== 0)) this.face([a, 0], [b, 0], [c, 0], ROOF)
      }
    }
    const path = (positions: Position[]) => {
      const { list, own } = this.path(positions, next(positions.length))
      for (let i = 0; i < list.length; i++) {
        if (i + 1 < list.length) {
          const [n, m] = [list[i], list[i + 1]]
          line([n, 0], [m, 0])
          if (high) {
            this.face([n, 0], [m, 0], [m, 1], WALL)
            this.face([n, 0], [m, 1], [n, 1], WALL)
            line([n, 1], [m, 1])
          }
        }
        if (high && own[i]) line([list[i], 0], [list[i], 1])
      }
    }
    const dot = (position: Position) => {
      const n = this.node(position, next(1)(0))
      // ArcGIS Pro draws an extruded point as an upright line.
      if (high) line([n, 0], [n, 1])
      else this.dotCorners.push([n, 0])
    }
    const walk = (geometry: Geometry | null): void => {
      if (geometry?.type === 'Point') dot(geometry.coordinates)
      else if (geometry?.type === 'MultiPoint') geometry.coordinates.forEach(dot)
      else if (geometry?.type === 'LineString') path(geometry.coordinates)
      else if (geometry?.type === 'MultiLineString') geometry.coordinates.forEach(path)
      else if (geometry?.type === 'Polygon') area(geometry.coordinates)
      else if (geometry?.type === 'MultiPolygon') geometry.coordinates.forEach(area)
      else if (geometry?.type === 'GeometryCollection') geometry.geometries.forEach(walk)
    }
    walk(solid.geometry)
  }

  private raise(feature: number, ground: ((lng: number, lat: number) => number | null) | null): boolean {
    const { nodes, heights, placing } = this
    const [from, to] = [this.nodeStart[feature], this.nodeStart[feature + 1]]
    const { extrude } = this.solids[feature]
    let [low, high] = [Infinity, -Infinity]
    let moved = false
    const set = (at: number, value: number) => {
      if (Math.abs(heights[at] - value) <= 0.01) return
      heights[at] = value
      moved = true
    }
    for (let n = from; n < to; n++) {
      const under = placing.base === 'sea' ? 0 : ground ? ground(nodes.lng[n], nodes.lat[n]) : 0
      // What is not known yet keeps the height it had.
      if (under !== null) set(n * 2, under + nodes.lift[n])
      low = Math.min(low, heights[n * 2])
      high = Math.max(high, heights[n * 2])
    }
    if (extrude !== undefined && Number.isFinite(extrude)) {
      const how = placing.extrusion ?? 'base'
      const roof = how === 'min' ? low + extrude : how === 'max' ? high + extrude : extrude
      for (let n = from; n < to; n++) set(n * 2 + 1, how === 'base' ? heights[n * 2] + extrude : roof)
    }
    return moved
  }
  private write(feature: number) {
    const { nodes, heights } = this
    const { fill, outline, opacity = 1, width = 1, size = 6 } = this.solids[feature]
    const put = (view: DataView, at: number, [n, top]: Corner) => {
      view.setFloat32(at, nodes.x[n], true)
      view.setFloat32(at + 4, nodes.y[n], true)
      view.setFloat32(at + 8, heights[n * 2 + top], true)
    }
    const paint = (view: DataView, at: number, color: readonly number[]) =>
      color.forEach((c, i) => view.setUint8(at + i, c))
    const inside = colorBytes(fill, opacity)
    const line = clear(outline) ? inside : colorBytes(outline)
    const dimension = dimensionOf(this.solids[feature].geometry)
    const unit = metresPerUnit(nodes.lat[this.nodeStart[feature]] ?? 0)
    // A wall that stands on a line has its colour.
    const wall = dimension === 1 ? colorBytes(outline ?? fill, opacity) : inside
    for (let f = this.faceStart[feature]; f < this.faceStart[feature + 1]; f += 3) {
      const corners = [0, 1, 2].map((i) => this.faceCorners[f + i])
      const [a, b, c] = corners.map(([n, top]) => [nodes.x[n] * unit, -nodes.y[n] * unit, heights[n * 2 + top]])
      const [u, v] = [b.map((value, i) => value - a[i]), c.map((value, i) => value - a[i])]
      const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
      const long = Math.hypot(...normal) || 1
      // The top of a sheet faces up however its ring goes round; a wall's outer side is found when it is drawn.
      const turn = this.faceSides[f / 3] === ROOF && normal[2] < 0 ? -1 : 1
      corners.forEach((corner, i) => {
        const at = (f + i) * FACE_STRIDE
        put(this.faceView, at, corner)
        normal.forEach((value, k) => this.faceView.setInt8(at + 12 + k, Math.round(((value * turn) / long) * 127)))
        this.faceView.setInt8(at + 15, this.faceSides[f / 3])
        paint(this.faceView, at + 16, wall)
      })
    }
    for (let p = this.pieceStart[feature]; p < this.pieceStart[feature + 1]; p++) {
      const at = p * PIECE_STRIDE
      put(this.pieceView, at, this.pieceEnds[p * 2])
      put(this.pieceView, at + 12, this.pieceEnds[p * 2 + 1])
      paint(this.pieceView, at + 24, dimension === 0 ? colorBytes(clear(fill) ? outline : fill, opacity) : line)
      this.pieceView.setFloat32(at + 28, dimension === 0 ? Math.max(1.5, size / 2) : width, true)
    }
    for (let d = this.dotStart[feature]; d < this.dotStart[feature + 1]; d++) {
      const at = d * DOT_STRIDE
      put(this.dotView, at, this.dotCorners[d])
      paint(this.dotView, at + 12, inside)
      paint(this.dotView, at + 16, colorBytes(outline))
      this.dotView.setFloat32(at + 20, size, true)
      this.dotView.setFloat32(at + 24, clear(outline) ? 0 : width, true)
    }
  }
}
const WALL = 1
const ROOF = 0

function firstPosition(solids: readonly MapSolid[]): Position {
  for (const { geometry } of solids) {
    let at: unknown = geometry && 'coordinates' in geometry ? geometry.coordinates : null
    while (Array.isArray(at) && Array.isArray(at[0])) at = at[0]
    if (Array.isArray(at) && at.length > 1) return at as Position
  }
  return [0, 0]
}
function dimensionOf(geometry: Geometry | null): 0 | 1 | 2 {
  if (!geometry) return 0
  if (geometry.type === 'GeometryCollection') return dimensionOf(geometry.geometries[0] ?? null)
  return geometry.type.endsWith('Point') ? 0 : geometry.type.endsWith('LineString') ? 1 : 2
}

/** A place of the mesh as the map draws it: clip coordinates, `w` the distance from the camera. */
export type ProjectSolid = (x: number, y: number, z: number, out: Float64Array) => void
/**
 * The feature that is drawn nearest to the camera at a place of the canvas, or -1. `x` and `y` go from -1 to 1 as in
 * clip space, and `pixel` is one pixel of it, across and up. Works through every shape, so it is for a click.
 */
export function pickSolid(
  mesh: SolidsMesh,
  project: ProjectSolid,
  x: number,
  y: number,
  pixel: readonly [number, number],
): number {
  let [found, nearest] = [-1, Infinity]
  const keep = (feature: number, away: number) => {
    if (away < nearest) [found, nearest] = [feature, away]
  }
  const read = (view: DataView, at: number, out: Float64Array) => {
    project(view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true), out)
    // In pixels from the place asked about.
    out[0] = (out[0] / out[3] - x) / pixel[0]
    out[1] = (out[1] / out[3] - y) / pixel[1]
  }
  const [a, b, c] = [new Float64Array(4), new Float64Array(4), new Float64Array(4)]
  const faces = new DataView(mesh.faces)
  for (let f = 0; f < mesh.faceCount; f += 3) {
    read(faces, f * FACE_STRIDE, a)
    read(faces, (f + 1) * FACE_STRIDE, b)
    read(faces, (f + 2) * FACE_STRIDE, c)
    if (a[3] <= 0 || b[3] <= 0 || c[3] <= 0) continue
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    if (!area) continue
    const u = (b[0] * c[1] - b[1] * c[0]) / area
    const v = (c[0] * a[1] - c[1] * a[0]) / area
    const w = 1 - u - v
    if (u >= 0 && v >= 0 && w >= 0) keep(mesh.owner('face', f), 1 / (u / a[3] + v / b[3] + w / c[3]))
  }
  const pieces = new DataView(mesh.pieces)
  for (let p = 0; p < mesh.pieceCount; p++) {
    read(pieces, p * PIECE_STRIDE, a)
    read(pieces, p * PIECE_STRIDE + 12, b)
    if (a[3] <= 0 || b[3] <= 0) continue
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
    const t = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / (dx * dx + dy * dy || 1)))
    const reach = Math.max(3, pieces.getFloat32(p * PIECE_STRIDE + 28, true) / 2 + 2)
    if (Math.hypot(a[0] + dx * t, a[1] + dy * t) <= reach)
      keep(mesh.owner('piece', p), (1 / ((1 - t) / a[3] + t / b[3])) * 0.999)
  }
  const dots = new DataView(mesh.dots)
  for (let d = 0; d < mesh.dotCount; d++) {
    read(dots, d * DOT_STRIDE, a)
    if (a[3] > 0 && Math.hypot(a[0], a[1]) <= dots.getFloat32(d * DOT_STRIDE + 20, true) / 2 + 2)
      keep(mesh.owner('dot', d), a[3] * 0.999)
  }
  return found
}
