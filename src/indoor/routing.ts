// SPDX-License-Identifier: Apache-2.0
// Adapted from OpenIndoorMaps. Public graphs only, typed policy, keyed stops,
// iterative tie resolution and no authoring or permission escalation modes.
import {
  indoorLinkFilter,
  type IndoorLink,
  type IndoorPolicy,
  type IndoorPreferences,
  type IndoorPoint2,
} from './accessibility.js'

export interface IndoorStop {
  key: string
  /** These are alternate arrivals, never links through the room. */
  entries: readonly { vertex: number; door?: string }[]
}
export interface IndoorNetwork {
  vertices: readonly IndoorPoint2[]
  links: readonly IndoorLink[]
  stops: readonly IndoorStop[]
  /** Optional reference point used to report isolated floor sections. */
  reference?: number
}
export interface IndoorWalk {
  vertices: number[]
  links: number[]
  metres: number
  /** This route is disconnected from the optional site reference under the selected filters. */
  local: boolean
  /** The path itself crosses an unconfirmed connector. */
  usesUncertainConnector: boolean
  /** The path is confirmed but reaching its section from the site reference needs an unconfirmed connector. */
  referenceViaUncertainConnector: boolean
}
type Graph = { adj: number[][]; component: Int32Array; root?: number }
type Visit = { vertex: number; metres: number }
class Frontier {
  private heap: Visit[] = []
  push(item: Visit) {
    let i = this.heap.length
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.heap[parent].metres <= item.metres) break
      this.heap[i] = this.heap[parent]
      i = parent
    }
    this.heap[i] = item
  }
  take() {
    const first = this.heap[0],
      last = this.heap.pop()
    if (last && this.heap.length) {
      let i = 0
      while (2 * i + 1 < this.heap.length) {
        let child = 2 * i + 1
        if (this.heap[child + 1]?.metres < this.heap[child].metres) child++
        if (this.heap[child].metres >= last.metres) break
        this.heap[i] = this.heap[child]
        i = child
      }
      this.heap[i] = last
    }
    return first
  }
}
function other(edge: IndoorLink, vertex: number) {
  return edge.from === vertex ? edge.to : edge.from
}

function connect(network: IndoorNetwork, accept: (e: IndoorLink) => boolean): Graph {
  const { vertices, links, reference } = network
  const adj = vertices.map((): number[] => [])
  links.forEach((e, i) => {
    if (!accept(e)) return
    adj[e.from].push(i)
    adj[e.to].push(i)
  })
  const component = new Int32Array(vertices.length).fill(-1)
  for (let i = 0; i < vertices.length; i++) {
    if (component[i] >= 0 || !adj[i].length) continue
    const pending = [i]
    component[i] = i
    while (pending.length) {
      const u = pending.pop()!
      for (const id of adj[u]) {
        const next = other(links[id], u)
        if (component[next] !== -1) continue
        component[next] = i
        pending.push(next)
      }
    }
  }
  return { adj, component, root: reference == null ? undefined : component[reference] }
}
const epsilon = 1e-10
function shortest({ links, vertices }: IndoorNetwork, graph: Graph, start: number[], end: number[]) {
  const distances = new Float64Array(vertices.length).fill(Infinity)
  const prev = new Map<number, number[]>()
  const queue = new Frontier()
  const targets = new Set(end)
  const components = new Set(end.map((v) => graph.component[v]).filter((id) => id >= 0))
  const order: number[] = []
  const goals: number[] = []
  let limit = Infinity
  for (const vertex of new Set(start)) {
    if (!components.has(graph.component[vertex])) continue
    distances[vertex] = 0
    queue.push({ vertex, metres: 0 })
  }
  for (let head = queue.take(); head; head = queue.take()) {
    const { vertex, metres } = head
    if (metres !== distances[vertex]) continue
    if (metres > limit + epsilon) break
    order.push(vertex)
    if (targets.has(vertex)) {
      goals.push(vertex)
      limit = Math.min(limit, metres)
      continue
    }
    for (const id of graph.adj[vertex]) {
      const edge = links[id],
        v = other(edge, vertex),
        length = metres + edge.metres
      if (length + epsilon < distances[v]) {
        distances[v] = length
        prev.set(v, [id])
        queue.push({ vertex: v, metres: length })
      } else if (metres < distances[v] && Math.abs(length - distances[v]) <= epsilon) prev.get(v)?.push(id)
    }
  }
  if (!goals.length) return null
  // Keep only shortest paths to a goal. For ties, an arrival's bearing
  // matters to the next turn, so keep a best history per incoming link.
  const relevant = new Set(goals)
  for (let i = order.length - 1; i >= 0; i--) {
    const v = order[i]
    if (relevant.has(v)) for (const id of prev.get(v) ?? []) relevant.add(other(links[id], v))
  }
  type Chain = { vertex: number; edge: number; parent?: Chain; score: number[] }
  function before(a: Chain, b?: Chain) {
    if (!b) return true
    for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return a.score[i] < b.score[i]
    if (a.vertex !== b.vertex) return a.vertex < b.vertex
    if (a.parent?.vertex !== b.parent?.vertex) return (a.parent?.vertex ?? -1) < (b.parent?.vertex ?? -1)
    return (links[a.edge]?.sourceIndex ?? a.edge) < (links[b.edge]?.sourceIndex ?? b.edge)
  }
  function direction(id: number, v: number) {
    const edge = links[id]
    if (!edge || edge.connector) return
    const via = edge.via ?? []
    for (let i = 0; i <= via.length; i++) {
      const p = i === via.length ? vertices[other(edge, v)] : via[edge.from === v ? i : via.length - 1 - i]
      if (Math.abs(p[0] - vertices[v][0]) + Math.abs(p[1] - vertices[v][1]) > 1e-9) return p
    }
  }
  function turn(score: number[], a: IndoorPoint2 | undefined, b: IndoorPoint2, c: IndoorPoint2 | undefined) {
    if (!a || !c) return
    const x = b[0] - a[0],
      y = b[1] - a[1],
      dx = c[0] - b[0],
      dy = c[1] - b[1]
    const degrees = (Math.atan2(Math.abs(x * dy - y * dx), x * dx + y * dy) * 180) / Math.PI
    if (degrees >= 12 - 1e-6) score[2]++
    score[3] += Math.round(1000 * degrees)
  }
  const arrivals = new Map<number, Chain[]>()
  let goal: Chain | undefined
  for (const v of order) {
    if (!relevant.has(v)) continue
    const candidates: Chain[] = []
    const incoming = prev.get(v)
    if (!incoming) candidates.push({ vertex: v, edge: -1, score: [0, 0, 0, 0] })
    for (const id of incoming ?? []) {
      const edge = links[id],
        u = other(edge, v)
      let best: Chain | undefined
      for (const path of arrivals.get(u)!) {
        const score = path.score.slice()
        if ((edge.thresholdMm ?? 0) > 0) score[0]++
        if (edge.connector) score[1]++
        turn(score, direction(path.edge, u), vertices[u], direction(id, u))
        if (!edge.connector && edge.via?.length) {
          const line = [vertices[edge.from], ...edge.via, vertices[edge.to]]
          for (let k = 1; k + 1 < line.length; k++) turn(score, line[k - 1], line[k], line[k + 1])
        }
        const option = { ...path, score }
        if (before(option, best)) best = option
      }
      if (best) candidates.push({ vertex: v, edge: id, parent: best, score: best.score })
    }
    arrivals.set(v, candidates)
    if (targets.has(v)) for (const option of candidates) if (before(option, goal)) goal = option
  }
  const selected: number[] = [],
    nodes: number[] = []
  while (goal) {
    nodes.push(goal.vertex)
    if (goal.edge >= 0) selected.push(goal.edge)
    goal = goal.parent
  }
  return { vertices: nodes.reverse(), links: selected.reverse() }
}

/** A reusable, bidirectional public network. No graph edges are inferred from geometry. */
export function createIndoorRouter(network: IndoorNetwork, policy: IndoorPolicy) {
  const { vertices, links, reference } = network
  const valid = (v: number) => Number.isInteger(v) && v >= 0 && v < vertices.length
  if (
    (reference != null && !valid(reference)) ||
    vertices.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
  )
    throw new RangeError('Invalid indoor vertex')
  for (const edge of links) {
    if (
      !valid(edge.from) ||
      !valid(edge.to) ||
      !Number.isFinite(edge.metres) ||
      edge.metres <= epsilon ||
      (edge.thresholdMm != null && (!Number.isFinite(edge.thresholdMm) || edge.thresholdMm < 0)) ||
      !['walk', 'door', 'opening', 'stairs', 'local-steps', 'ramp', 'elevator', 'sill', 'escalator'].includes(
        edge.kind,
      ) ||
      (['stairs', 'local-steps', 'ramp', 'elevator', 'escalator'].includes(edge.kind) && !edge.connector?.id)
    )
      throw new RangeError('Invalid indoor link')
  }
  const stops = new Map<string, IndoorStop>()
  for (const stop of network.stops) {
    if (!stop.key || stops.has(stop.key) || stop.entries.some((p) => !valid(p.vertex)))
      throw new Error('Invalid indoor stop')
    stops.set(stop.key, stop)
  }
  const cache = new Map<string, Graph>()
  return function route(from: string, to: string, preferences: IndoorPreferences): IndoorWalk | null {
    const closed = new Set(preferences.closed)
    function graph(uncertain: boolean) {
      const accept = indoorLinkFilter(policy, preferences, uncertain)
      const key = JSON.stringify([
        uncertain,
        preferences.mode,
        !!preferences.measured,
        !!preferences.avoidSills,
        [...closed].sort(),
      ])
      const cached = cache.get(key)
      if (cached) return cached
      const active = connect(network, accept)
      if (cache.size >= 16) cache.delete(cache.keys().next().value!)
      cache.set(key, active)
      return active
    }
    const entries = (k: string) =>
      stops
        .get(k)
        ?.entries.filter((p) => p.door == null || !closed.has(p.door))
        .map((p) => p.vertex) ?? []
    const a = entries(from),
      b = entries(to)
    if (!a.length || !b.length) return null
    // Solve in a canonical direction so ties do not change when swapping stops.
    const reverse = Math.min(...a) > Math.min(...b)
    for (const uncertain of preferences.mode === 'strict' ? [false] : [false, true]) {
      const g = graph(uncertain)
      const walk = shortest(network, g, reverse ? b : a, reverse ? a : b)
      if (!walk) continue
      if (reverse) {
        walk.links.reverse()
        walk.vertices.reverse()
      }
      const v = walk.vertices[0]
      const isolated = (h: Graph) => h.root != null && h.component[v] !== h.root
      const referenceViaUncertainConnector =
        !uncertain && preferences.mode !== 'strict' && isolated(g) && !isolated(graph(true))
      return {
        ...walk,
        metres: walk.links.reduce((sum, j) => sum + links[j].metres, 0),
        local: isolated(g) && !referenceViaUncertainConnector,
        usesUncertainConnector: walk.links.some((j) => links[j].connector?.uncertain === true),
        referenceViaUncertainConnector,
      }
    }
    return null
  }
}
