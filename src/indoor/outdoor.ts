/** A bidirectional path. Only shared vertex IDs are junctions. */
export interface OutdoorEdge {
  id: string
  from: string
  to: string
  lengthMetres: number
}
export type OutdoorAccess = 'public' | 'provisional' | 'closed'
export interface OutdoorStop {
  node: string
  /** An interior point, measured as a fraction from the edge's first vertex.
   * Use a fresh node ID, distinct from all graph vertices. */
  split?: { edge: Pick<OutdoorEdge, 'id'>; t: number }
}
export interface OutdoorOptions<E> {
  includeProvisional?: boolean
  closed?: ReadonlySet<string>
  /** Parameters always follow the source edge, independent of walking direction. */
  allowSegment?: (edge: E, low: number, high: number) => boolean
}
export interface OutdoorLink<E> {
  edge: E
  to: string
  metres: number
  provisional: boolean
}

/** Shortest walk in metres. The host explicitly classifies access and owns
 * coordinates, point snapping, instructions and any local restrictions. */
export function createOutdoorRouter<E extends OutdoorEdge>(edges: readonly E[], access: (edge: E) => OutdoorAccess) {
  const ids = new Set<string>()
  const nodes = new Set<string>()
  const paths = edges.map((edge) => {
    const { id, from, to, lengthMetres } = edge
    if (
      ![id, from, to].every((s) => typeof s === 'string' && s.trim()) ||
      from === to ||
      ids.has(id) ||
      !Number.isFinite(lengthMetres) ||
      lengthMetres <= 0
    )
      throw new Error('Invalid outdoor edge')
    ids.add(id)
    nodes.add(from)
    nodes.add(to)
    return { edge, id, from, to, lengthMetres }
  })
  function valid({ node, split }: OutdoorStop) {
    if (!split) return nodes.has(node)
    return (
      !!node.trim() &&
      !nodes.has(node) &&
      ids.has(split.edge.id) &&
      split.t > 0 &&
      split.t < 1 &&
      Number.isFinite(split.t)
    )
  }
  return function route(start: OutdoorStop, end: OutdoorStop, options: OutdoorOptions<E> = {}) {
    if (!valid(start) || !valid(end)) return null
    if (start.node === end.node && (start.split?.edge.id !== end.split?.edge.id || start.split?.t !== end.split?.t))
      return null
    type Link = OutdoorLink<E>
    const graph = new Map<string, Link[]>()
    function add(from: string, link: Link) {
      const links = graph.get(from)
      if (links) links.push(link)
      else graph.set(from, [link])
    }
    for (const { edge, id, from, to, lengthMetres } of paths) {
      const permission = access(edge)
      const provisional = permission === 'provisional'
      if (options.closed?.has(id) || (permission !== 'public' && !(provisional && options.includeProvisional === true)))
        continue
      const cuts = [start, end]
        .filter((s) => s.split?.edge.id === id)
        .map((s) => ({ node: s.node, t: s.split!.t }))
        .sort((a, b) => a.t - b.t)
      let previous = from
      let low = 0
      for (const { node, t } of [...cuts, { node: to, t: 1 }]) {
        if (previous === node) continue
        if (!options.allowSegment || options.allowSegment(edge, low, t)) {
          const metres = (t - low) * lengthMetres
          add(previous, { edge, to: node, metres, provisional })
          add(node, { edge, to: previous, metres, provisional })
        }
        previous = node
        low = t
      }
    }
    if (!graph.has(start.node) || !graph.has(end.node)) return null
    // Stable Dijkstra ties follow discovery order, including parallel paths.
    const costs = new Map([[start.node, 0]])
    const parents = new Map<string, { from: string; link: Link }>()
    const pending = new Set([start.node])
    while (pending.size) {
      let current = '',
        best = Infinity
      for (const node of pending) {
        const cost = costs.get(node)!
        if (cost < best) {
          current = node
          best = cost
        }
      }
      if (current === end.node) break
      pending.delete(current)
      for (const link of graph.get(current)!) {
        const next = best + link.metres
        if (next >= (costs.get(link.to) ?? Infinity)) continue
        parents.set(link.to, { from: current, link })
        costs.set(link.to, next)
        pending.add(link.to)
      }
    }
    const metres = costs.get(end.node)
    if (metres === undefined) return null
    const links: Link[] = []
    for (let n = end.node; n !== start.node; ) {
      const { from, link } = parents.get(n)!
      links.push(link)
      n = from
    }
    return { metres, links: links.reverse() }
  }
}
