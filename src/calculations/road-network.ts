import { distanceKm } from './geo.js'

type Point = [number, number]

/**
 * A road network held in typed arrays, for route searches over a whole province in a browser. An edge
 * is the road between two junctions and keeps its bends; an arc is an edge in one direction, numbered
 * `edge * 2` from its start to its end and `edge * 2 + 1` back.
 */
export interface RoadNetwork {
  nodeCount: number
  edgeCount: number
  /** Longitude and latitude of each node, interleaved. */
  nodes: Float64Array
  edgeFrom: Uint32Array
  edgeTo: Uint32Array
  /** Metres along the road. */
  edgeLength: Float32Array
  /** Index into `classes`. */
  edgeClass: Uint8Array
  /** Index into `names`; 0 is no name. */
  edgeName: Uint16Array
  /** Host-defined bits (surface, seasonal and so on). */
  edgeFlags: Uint8Array
  /** Each edge's first point; `edgeCount + 1` long. */
  pointStart: Uint32Array
  /** Longitude and latitude of every bend, interleaved, both end nodes included. */
  points: Float64Array
  /** Metres above sea level at each point, or null when the file carries none. */
  elevations: Int16Array | null
  /** Arcs leaving node n are `arcs[arcStart[n]]` to `arcs[arcStart[n + 1] - 1]`. */
  arcStart: Uint32Array
  arcs: Uint32Array
  classes: readonly string[]
  names: readonly string[]
  /** Where the roads came from and when, as the file states it. */
  meta: Readonly<Record<string, unknown>>
}

export interface RoadNetworkInput {
  nodes: ArrayLike<number>
  edges: ReadonlyArray<{
    from: number
    to: number
    lengthMetres: number
    /** Index into `classes`. */
    roadClass: number
    /** Index into `names`; 0 is no name. */
    name: number
    flags?: number
    /** From the start node to the end node, both included. */
    points: readonly Point[]
    elevations?: readonly number[]
  }>
  classes: readonly string[]
  /** `names[0]` is the empty name. */
  names: readonly string[]
  meta?: Record<string, unknown>
}

const FORMAT = 'road-network-v1'
const PRECISION = 1e5

interface Header {
  format: string
  nodes: number
  edges: number
  points: number
  elevations: boolean
  classes: string[]
  names: string[]
  meta: Record<string, unknown>
}

/** Whole numbers as the change from the one two places before: a longitude after a longitude. */
function delta(values: Int32Array, stride: number) {
  for (let i = values.length - 1; i >= stride; i--) values[i] -= values[i - stride]
  return values
}
function undelta(values: Int32Array, stride: number) {
  for (let i = stride; i < values.length; i++) values[i] += values[i - stride]
  return values
}

/**
 * Writes a network as one block of bytes: a JSON header, then its arrays. Positions are kept to 1e-5
 * of a degree (about a metre) as differences, so gzip shrinks the file well; compress it for serving.
 */
export function encodeRoadNetwork(input: RoadNetworkInput): Uint8Array {
  const edgeCount = input.edges.length
  const pointCount = input.edges.reduce((sum, edge) => sum + edge.points.length, 0)
  const withHeights = edgeCount > 0 && input.edges.every((edge) => edge.elevations?.length === edge.points.length)
  const header: Header = {
    format: FORMAT,
    nodes: input.nodes.length / 2,
    edges: edgeCount,
    points: pointCount,
    elevations: withHeights,
    classes: [...input.classes],
    names: [...input.names],
    meta: input.meta ?? {},
  }
  const nodes = delta(
    Int32Array.from(input.nodes, (v) => Math.round(v * PRECISION)),
    2,
  )
  const from = delta(
    Int32Array.from(input.edges, (edge) => edge.from),
    1,
  )
  const to = delta(
    Int32Array.from(input.edges, (edge) => edge.to),
    1,
  )
  const lengths = Int32Array.from(input.edges, (edge) => Math.round(edge.lengthMetres))
  const counts = Int32Array.from(input.edges, (edge) => edge.points.length)
  const points = delta(
    Int32Array.from(
      input.edges.flatMap((edge) => edge.points.flatMap(([x, y]) => [x * PRECISION, y * PRECISION])),
      Math.round,
    ),
    2,
  )
  const heights = withHeights
    ? delta(
        Int32Array.from(
          input.edges.flatMap((edge) => edge.elevations as number[]),
          Math.round,
        ),
        1,
      )
    : new Int32Array()
  const names = Int32Array.from(input.edges, (edge) => edge.name)
  const small = new Uint8Array(edgeCount * 2)
  input.edges.forEach((edge, i) => {
    small[i] = edge.roadClass
    small[edgeCount + i] = edge.flags ?? 0
  })
  const text = new TextEncoder().encode(JSON.stringify(header))
  // The arrays start on a multiple of four, as a typed array over the same bytes needs.
  const start = Math.ceil((4 + text.length) / 4) * 4
  const wide = [nodes, from, to, lengths, counts, names, points, heights]
  const bytes = new Uint8Array(start + wide.reduce((sum, a) => sum + a.byteLength, 0) + small.length)
  bytes.fill(32, 4, start)
  new DataView(bytes.buffer).setUint32(0, start - 4, true)
  bytes.set(text, 4)
  let at = start
  for (const array of wide) {
    // Little-endian, whatever wrote it: every engine that runs this is.
    bytes.set(new Uint8Array(array.buffer, array.byteOffset, array.byteLength), at)
    at += array.byteLength
  }
  bytes.set(small, at)
  return bytes
}

/** Reads what `encodeRoadNetwork` wrote, already decompressed. */
export function decodeRoadNetwork(bytes: ArrayBuffer): RoadNetwork {
  const headerLength = bytes.byteLength >= 4 ? new DataView(bytes).getUint32(0, true) : 0
  let header: Header | undefined
  try {
    header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, headerLength))) as Header
  } catch {
    // Not one of these files; said below.
  }
  if (header?.format !== FORMAT) throw new Error('This is not a road network file.')
  const { nodes: nodeCount, edges: edgeCount, points: pointCount } = header
  let at = 4 + headerLength
  const wide = (count: number) => {
    const array = new Int32Array(bytes.slice(at, at + count * 4))
    if (array.length !== count) throw new Error('The road network file is cut short.')
    at += count * 4
    return array
  }
  const nodes = Float64Array.from(undelta(wide(nodeCount * 2), 2), (v) => v / PRECISION)
  const edgeFrom = Uint32Array.from(undelta(wide(edgeCount), 1))
  const edgeTo = Uint32Array.from(undelta(wide(edgeCount), 1))
  const edgeLength = Float32Array.from(wide(edgeCount))
  const counts = wide(edgeCount)
  const edgeName = Uint16Array.from(wide(edgeCount))
  const points = Float64Array.from(undelta(wide(pointCount * 2), 2), (v) => v / PRECISION)
  const elevations = header.elevations ? Int16Array.from(undelta(wide(pointCount), 1)) : null
  const small = new Uint8Array(bytes, at, edgeCount * 2)
  const pointStart = new Uint32Array(edgeCount + 1)
  for (let i = 0; i < edgeCount; i++) pointStart[i + 1] = pointStart[i] + counts[i]

  const arcStart = new Uint32Array(nodeCount + 1)
  for (let i = 0; i < edgeCount; i++) {
    arcStart[edgeFrom[i] + 1]++
    arcStart[edgeTo[i] + 1]++
  }
  for (let i = 0; i < nodeCount; i++) arcStart[i + 1] += arcStart[i]
  const next = arcStart.slice()
  const arcs = new Uint32Array(edgeCount * 2)
  for (let i = 0; i < edgeCount; i++) {
    arcs[next[edgeFrom[i]]++] = i * 2
    arcs[next[edgeTo[i]]++] = i * 2 + 1
  }
  return {
    nodeCount,
    edgeCount,
    nodes,
    edgeFrom,
    edgeTo,
    edgeLength,
    edgeClass: small.slice(0, edgeCount),
    edgeName,
    edgeFlags: small.slice(edgeCount),
    pointStart,
    points,
    elevations,
    arcStart,
    arcs,
    classes: header.classes,
    names: header.names,
    meta: header.meta,
  }
}

export const arcTail = (network: RoadNetwork, arc: number) =>
  arc & 1 ? network.edgeTo[arc >> 1] : network.edgeFrom[arc >> 1]
export const arcHead = (network: RoadNetwork, arc: number) =>
  arc & 1 ? network.edgeFrom[arc >> 1] : network.edgeTo[arc >> 1]

/**
 * The junction nearest a place, and how far it is in a straight line. The host decides how far is too
 * far: a place across a lake from the nearest road is not on it. `accept` leaves out junctions.
 */
export function nearestRoadNode(
  network: RoadNetwork,
  [lon, lat]: readonly [number, number],
  accept?: (node: number) => boolean,
): { node: number; distanceKm: number } | null {
  const squeeze = Math.cos((lat * Math.PI) / 180)
  let best = -1
  let bestSquare = Infinity
  for (let node = 0; node < network.nodeCount; node++) {
    const dx = (network.nodes[node * 2] - lon) * squeeze
    const dy = network.nodes[node * 2 + 1] - lat
    const square = dx * dx + dy * dy
    if (square < bestSquare && (!accept || accept(node))) {
      best = node
      bestSquare = square
    }
  }
  if (best < 0) return null
  const at: Point = [network.nodes[best * 2], network.nodes[best * 2 + 1]]
  return { node: best, distanceKm: distanceKm([lon, lat], at) }
}

export interface RoadRouteLine {
  coordinates: Point[]
  /** Metres along the route at each coordinate, scaled so each edge keeps its own stated length. */
  distances: number[]
  /** Metres above sea level at each coordinate; null when the network carries none. */
  elevations: number[] | null
}

/** A route's line, its bends included, with the distance and height at each. */
export function roadRouteLine(network: RoadNetwork, arcs: readonly number[]): RoadRouteLine {
  const coordinates: Point[] = []
  const distances: number[] = []
  const elevations: number[] | null = network.elevations ? [] : null
  let travelled = 0
  for (const arc of arcs) {
    const edge = arc >> 1
    const start = network.pointStart[edge]
    const count = network.pointStart[edge + 1] - start
    const line: Point[] = []
    const heights: number[] = []
    for (let i = 0; i < count; i++) {
      const at = arc & 1 ? start + count - 1 - i : start + i
      line.push([network.points[at * 2], network.points[at * 2 + 1]])
      if (network.elevations) heights.push(network.elevations[at])
    }
    const steps = line.slice(1).map((p, i) => distanceKm(line[i], p))
    const drawn = steps.reduce((sum, step) => sum + step, 0)
    const scale = drawn > 0 ? network.edgeLength[edge] / drawn : 0
    let along = 0
    for (let i = 0; i < count; i++) {
      if (i > 0) along += steps[i - 1] * scale
      // The edge before ends on this edge's first point.
      if (i === 0 && coordinates.length) continue
      coordinates.push(line[i])
      distances.push(travelled + along)
      elevations?.push(heights[i])
    }
    travelled += network.edgeLength[edge]
  }
  return { coordinates, distances, elevations }
}
