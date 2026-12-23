import { arcHead, arcTail, type RoadNetwork } from './road-network.js'

/** Every junction's cost from one place, and the arc it is reached by. */
export interface RoadSearchTree {
  source: number
  /** Infinity where the search did not reach. */
  cost: Float64Array
  /** The arc that arrives at the node (leaves it, for a tree searched backwards); -1 for none. */
  arc: Int32Array
}

export interface RoadSearchOptions {
  /** Do not go past this cost. */
  limit?: number
  /** Stop once this node's cost is settled. */
  target?: number
  /** Search the arcs against their direction: costs are to the source rather than from it. */
  backwards?: boolean
}

/** The lowest-cost tree from a node (Dijkstra). A cost of Infinity closes an arc; none may be negative. */
export function roadSearchTree(
  network: RoadNetwork,
  source: number,
  arcCost: (arc: number) => number,
  { limit = Infinity, target = -1, backwards = false }: RoadSearchOptions = {},
): RoadSearchTree {
  const cost = new Float64Array(network.nodeCount).fill(Infinity)
  const via = new Int32Array(network.nodeCount).fill(-1)
  const settled = new Uint8Array(network.nodeCount)
  // A binary heap of costs beside their nodes. A node improved again is pushed again, and its older
  // entry passed over once settled.
  const keys: number[] = []
  const nodes: number[] = []
  const push = (key: number, node: number) => {
    let i = keys.length
    keys.push(key)
    nodes.push(node)
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (keys[parent] <= key) break
      keys[i] = keys[parent]
      nodes[i] = nodes[parent]
      i = parent
    }
    keys[i] = key
    nodes[i] = node
  }
  const pop = () => {
    const top = nodes[0]
    const key = keys.pop() as number
    const node = nodes.pop() as number
    const size = keys.length
    if (size) {
      let i = 0
      for (;;) {
        let child = i * 2 + 1
        if (child >= size) break
        if (child + 1 < size && keys[child + 1] < keys[child]) child++
        if (keys[child] >= key) break
        keys[i] = keys[child]
        nodes[i] = nodes[child]
        i = child
      }
      keys[i] = key
      nodes[i] = node
    }
    return top
  }
  cost[source] = 0
  push(0, source)
  while (keys.length) {
    const node = pop()
    if (settled[node]) continue
    settled[node] = 1
    if (node === target) break
    for (let i = network.arcStart[node]; i < network.arcStart[node + 1]; i++) {
      const out = network.arcs[i]
      const step = arcCost(backwards ? out ^ 1 : out)
      const next = arcHead(network, out)
      const total = cost[node] + step
      if (total < cost[next] && total <= limit) {
        cost[next] = total
        via[next] = backwards ? out ^ 1 : out
        push(total, next)
      }
    }
  }
  return { source, cost, arc: via }
}

/** The arcs from the tree's source to a node (from the node to the source, for a backwards tree); null when unreached. */
export function treeRoute(
  network: RoadNetwork,
  tree: RoadSearchTree,
  node: number,
  backwards = false,
): number[] | null {
  if (!Number.isFinite(tree.cost[node])) return null
  const arcs: number[] = []
  while (node !== tree.source) {
    const arc = tree.arc[node]
    arcs.push(arc)
    node = backwards ? arcHead(network, arc) : arcTail(network, arc)
  }
  return backwards ? arcs : arcs.reverse()
}

export interface RoadRoute {
  arcs: number[]
  cost: number
}

export interface RoadRouteSearch {
  /** The lowest-cost route first, then alternatives in the order they were chosen; empty when there is no way through. */
  routes: RoadRoute[]
  /** From the start. */
  forward: RoadSearchTree
  /** To the end. */
  backward: RoadSearchTree
}

export interface RoadRouteSearchOptions {
  /** How many routes to return at most, the best included. Default 3. */
  count?: number
  /** How much dearer than the best an alternative may be, as a multiple. Default 1.4. */
  maxStretch?: number
  /** The most of an alternative's cost that may run on roads of a route already chosen, 0 to 1. Default 0.6. */
  maxShared?: number
}

/**
 * The best route between two junctions and real alternatives to it: roads a driver would take from some
 * point on because they are the best way from there both back to the start and on to the end (the
 * plateaus of the two search trees), rather than the best route with a detour bolted on.
 */
export function roadRoutes(
  network: RoadNetwork,
  from: number,
  to: number,
  arcCost: (arc: number) => number,
  { count = 3, maxStretch = 1.4, maxShared = 0.6 }: RoadRouteSearchOptions = {},
): RoadRouteSearch {
  const direct = roadSearchTree(network, from, arcCost, { target: to })
  const best = direct.cost[to]
  const limit = best * maxStretch
  // The first search stops at the target, so the trees the alternatives need are searched to the limit.
  const forward = roadSearchTree(network, from, arcCost, { limit })
  const backward = roadSearchTree(network, to, arcCost, { limit, backwards: true })
  const routes: RoadRoute[] = []
  const bestArcs = treeRoute(network, direct, to)
  if (!bestArcs) return { routes, forward, backward }
  routes.push({ arcs: bestArcs, cost: best })

  // A plateau is a run of arcs that both trees use. Find each one's first node, and its worth.
  const inBoth = (arc: number) =>
    arc >= 0 && forward.arc[arcHead(network, arc)] === arc && backward.arc[arcTail(network, arc)] === arc
  const plateaus: { node: number; score: number }[] = []
  for (let node = 0; node < network.nodeCount; node++) {
    const total = forward.cost[node] + backward.cost[node]
    if (!(total <= limit) || inBoth(forward.arc[node])) continue
    let end = node
    for (let arc = backward.arc[end]; inBoth(arc); arc = backward.arc[end]) end = arcHead(network, arc)
    const length = forward.cost[end] - forward.cost[node]
    if (length > 0) plateaus.push({ node, score: length - (total - best) })
  }
  plateaus.sort((a, b) => b.score - a.score || a.node - b.node)

  const used = new Set(bestArcs.map((arc) => arc >> 1))
  for (const { node } of plateaus) {
    if (routes.length >= count) break
    const there = treeRoute(network, forward, node)
    const back = treeRoute(network, backward, node, true)
    if (!there || !back) continue
    const arcs = [...there, ...back]
    const edges = new Set(arcs.map((arc) => arc >> 1))
    // Out and back along one road to reach the plateau is a detour, not a route.
    if (edges.size !== arcs.length) continue
    const cost = forward.cost[node] + backward.cost[node]
    const shared = arcs.reduce((sum, arc) => sum + (used.has(arc >> 1) ? arcCost(arc) : 0), 0)
    if (shared > cost * maxShared) continue
    routes.push({ arcs, cost })
    for (const edge of edges) used.add(edge)
  }
  return { routes, forward, backward }
}

/** Short straight pieces, each with when a spreading search reaches its two ends. Feeds `MapNetworkWave`. */
export interface NetworkWave {
  /** Longitude and latitude of each piece's start and end: four numbers a piece. */
  positions: Float64Array
  /** When the wave reaches the start and the end: two numbers a piece, 0 at a source and 1 where the searches meet. */
  times: Float32Array
}

/**
 * What the search looked at, in the order it looked: every road either tree reaches by half the best
 * route's cost, which is where two searches run side by side from both ends meet. The time along a
 * road is its cost, so the wave runs faster on a faster road.
 */
export function roadSearchWave(
  network: RoadNetwork,
  search: RoadRouteSearch,
  arcCost: (arc: number) => number,
): NetworkWave {
  const radius = (search.routes[0]?.cost ?? 0) / 2
  const positions: number[] = []
  const times: number[] = []
  if (!(radius > 0)) return { positions: new Float64Array(), times: new Float32Array() }
  for (const [tree, backwards] of [
    [search.forward, false],
    [search.backward, true],
  ] as const) {
    for (let edge = 0; edge < network.edgeCount; edge++) {
      const a = tree.cost[network.edgeFrom[edge]]
      const b = tree.cost[network.edgeTo[edge]]
      if (Math.min(a, b) >= radius) continue
      // Drawn from the end the search reached first. Both ends reached: it stops where the two meet.
      const reversed = b < a
      const step = arcCost((edge * 2) | (reversed !== backwards ? 1 : 0))
      if (!Number.isFinite(step)) continue
      const begin = Math.min(a, b)
      const start = network.pointStart[edge]
      const count = network.pointStart[edge + 1] - start
      const point = (i: number) => (reversed ? start + count - 1 - i : start + i) * 2
      const lengths = [0]
      for (let i = 1; i < count; i++) {
        const p = point(i - 1)
        const q = point(i)
        const squeeze = Math.cos((network.points[p + 1] * Math.PI) / 180)
        lengths.push(
          lengths[i - 1] +
            Math.hypot(
              (network.points[q] - network.points[p]) * squeeze,
              network.points[q + 1] - network.points[p + 1],
            ),
        )
      }
      const total = lengths[count - 1]
      if (!(total > 0)) continue
      for (let i = 1; i < count; i++) {
        const t0 = (begin + (step * lengths[i - 1]) / total) / radius
        if (t0 >= 1) break
        const p = point(i - 1)
        const q = point(i)
        positions.push(network.points[p], network.points[p + 1], network.points[q], network.points[q + 1])
        times.push(t0, (begin + (step * lengths[i]) / total) / radius)
      }
    }
  }
  return { positions: Float64Array.from(positions), times: Float32Array.from(times) }
}
