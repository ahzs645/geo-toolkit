export interface PointClusterOptions {
  /** Screen pixels within which points join, on a map whose world is 512 pixels wide at zoom 0, as MapLibre's is. */
  radius: number
  /** The closest zoom worked out; closer ones take its clusters. Default 22. */
  maxZoom?: number
}

export interface PointCluster {
  /** The middle of its points, each counting the same. */
  longitude: number
  latitude: number
  /** The places of its points in the list given, at least two. */
  members: number[]
}

export interface PointClusterLevel {
  clusters: PointCluster[]
  /** The places of the points that have no other near enough. */
  singles: number[]
}

/** A point, or a cluster of `count` points made of the `parts` that joined. */
interface Node {
  x: number
  y: number
  count: number
  point: number
  parts?: Node[]
}

/**
 * Clusters points for every zoom of a map: those of a zoom are made of the clusters one zoom closer, so that
 * zooming in only ever splits them, and they do not depend on what is in view. `at(zoom)` gives the clusters of
 * a zoom rounded down; each is worked out once, when first asked for. Points without a finite place are left out.
 */
export function pointClusters(
  points: readonly (readonly [longitude: number, latitude: number] | null)[],
  { radius, maxZoom = 22 }: PointClusterOptions,
): { at: (zoom: number) => PointClusterLevel } {
  if (!(radius >= 0)) throw new RangeError('radius must be zero or more')
  const top = Math.max(0, Math.floor(maxZoom))
  const start: Node[] = []
  points.forEach((place, point) => {
    if (!place || !Number.isFinite(place[0]) || !Number.isFinite(place[1])) return
    const sine = Math.sin((Math.max(-85.0511, Math.min(85.0511, place[1])) * Math.PI) / 180)
    start.push({
      x: place[0] / 360 + 0.5,
      y: 0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI),
      count: 1,
      point,
    })
  })
  const levels: Node[][] = []
  const nodesAt = (zoom: number): Node[] => {
    for (let z = top - levels.length; z >= zoom; z--)
      levels.push(joined(levels.at(-1) ?? start, radius / (512 * 2 ** z)))
    return levels[top - zoom]
  }
  const known = new Map<number, PointClusterLevel>()
  return {
    at(zoom) {
      const z = Math.max(0, Math.min(top, Math.floor(zoom) || 0))
      let level = known.get(z)
      if (!level) {
        level = { clusters: [], singles: [] }
        for (const node of nodesAt(z)) {
          if (!node.parts) level.singles.push(node.point)
          else
            level.clusters.push({
              longitude: (node.x - 0.5) * 360,
              latitude: (Math.atan(Math.sinh(Math.PI * (1 - 2 * node.y))) * 180) / Math.PI,
              members: membersOf(node),
            })
        }
        level.singles.sort((a, b) => a - b)
        known.set(z, level)
      }
      return level
    },
  }
}

function membersOf(node: Node): number[] {
  const members: number[] = []
  const left = [node]
  for (let next = left.pop(); next; next = left.pop()) {
    if (next.parts) left.push(...next.parts)
    else members.push(next.point)
  }
  return members.sort((a, b) => a - b)
}

/** Each node in turn takes those within `reach` that no other has taken yet. */
function joined(nodes: Node[], reach: number): Node[] {
  // What is within reach is in the four squares, twice as wide as it, whose shared corner is nearest.
  const size = reach * 2 || Number.EPSILON
  const { firstIn, next } = squareTable(nodes, size)
  const taken = new Uint8Array(nodes.length)
  const made: Node[] = []
  nodes.forEach((node, i) => {
    if (taken[i]) return
    taken[i] = 1
    const parts = [node]
    let { count } = node
    let x = node.x * count
    let y = node.y * count
    const left = Math.floor(node.x / size - 0.5)
    const above = Math.floor(node.y / size - 0.5)
    for (let corner = 0; corner < 4; corner++)
      for (let j = firstIn(left + (corner & 1), above + (corner >> 1)); j >= 0; j = next[j]) {
        const other = nodes[j]
        if (taken[j] || (other.x - node.x) ** 2 + (other.y - node.y) ** 2 > reach * reach) continue
        taken[j] = 1
        parts.push(other)
        count += other.count
        x += other.x * other.count
        y += other.y * other.count
      }
    made.push(parts.length > 1 ? { x: x / count, y: y / count, count, point: -1, parts } : node)
  })
  return made.length === nodes.length ? nodes : made
}

/**
 * The nodes by the square they are in, as a hash table of plain arrays, several times as quick as a `Map` here:
 * the first node of a square, or -1, then the next. Far squares can share an entry, as distances are checked anyway.
 */
function squareTable(nodes: readonly Node[], size: number) {
  let bits = 4
  while (2 ** bits < nodes.length * 2) bits++
  const heads = new Int32Array(2 ** bits).fill(-1)
  const next = new Int32Array(nodes.length)
  // The high bits of the product are the mixed ones.
  const entry = (across: number, down: number) =>
    Math.imul(Math.imul(across, 73856093) ^ Math.imul(down, 19349663), 2654435761) >>> (32 - bits)
  for (let i = nodes.length - 1; i >= 0; i--) {
    const at = entry(Math.floor(nodes[i].x / size), Math.floor(nodes[i].y / size))
    next[i] = heads[at]
    heads[at] = i
  }
  return { next, firstIn: (across: number, down: number) => heads[entry(across, down)] }
}
