import type { Geometry, LineString, Position } from 'geojson'
import { arrange, placesWithin } from './arrangement.js'
import { alongSegment } from './segment.js'
import { invalidSurface, type Path, type Surface } from './geometry.js'
import { reshapeGeometry } from './shapes.js'
import type { Coordinate } from './vertices.js'

/** Features by a name each, all in one planar coordinate system or all in degrees. */
export type NamedShapes = Record<string, Geometry>
/** A stretch of line that the same features have in common, from one node to the next. */
export type SharedEdge = { path: Coordinate[]; members: string[] }
export type SharedNode = { at: Coordinate; members: string[] }

/** The nodes and edges of features, as ArcGIS Pro's map topology draws them over a map. */
export function topologyGraph(shapes: NamedShapes, tolerance: number): { nodes: SharedNode[]; edges: SharedEdge[] } {
  const names = Object.keys(shapes)
  const { places, courses, dots, edges, visits, edgeKey } = arrange(Object.values(shapes), tolerance)
  const membersOf = (key: number) => [...new Set(edges.get(key)!.map((u) => courses[u.course].owner))].sort((a, b) => a - b) // prettier-ignore
  const next = new Map<number, Set<number>>()
  for (const { at } of courses)
    for (let i = 1; i < at.length; i++)
      for (const [a, b] of [[at[i - 1], at[i]], [at[i], at[i - 1]]]) next.set(a, (next.get(a) ?? new Set()).add(b)) // prettier-ignore
  const dotted = new Map<number, number[]>()
  for (const { at, owner } of dots) dotted.set(at, [...(dotted.get(at) ?? []), owner])
  const isNode = (place: number) => {
    const ways = [...(next.get(place) ?? [])]
    if (dotted.has(place) || ways.length !== 2 || visits.get(place)?.some((v) => v.end)) return true
    return membersOf(edgeKey(place, ways[0])).join() !== membersOf(edgeKey(place, ways[1])).join()
  }
  const nodes = new Set<number>()
  for (const place of [...next.keys(), ...dotted.keys()]) if (isNode(place)) nodes.add(place)
  const done = new Set<number>()
  const found: SharedEdge[] = []
  const follow = (start: number, first: number) => {
    if (done.has(edgeKey(start, first))) return
    const path = [start, first]
    done.add(edgeKey(start, first))
    while (!nodes.has(path.at(-1)!) && path.at(-1) !== start) {
      const on = [...next.get(path.at(-1)!)!].find((p) => !done.has(edgeKey(path.at(-1)!, p)))
      if (on === undefined) break
      done.add(edgeKey(path.at(-1)!, on))
      path.push(on)
    }
    found.push({ path: path.map((p) => places[p]), members: membersOf(edgeKey(start, first)).map((i) => names[i]) })
  }
  for (const node of [...nodes]) for (const first of next.get(node) ?? []) follow(node, first)
  // A ring that nothing else touches has its node where it starts.
  for (const { at } of courses)
    if (at.length > 1 && !done.has(edgeKey(at[0], at[1]))) {
      nodes.add(at[0])
      follow(at[0], at[1])
    }
  return {
    edges: found,
    nodes: [...nodes].map((place) => ({
      at: places[place],
      members: [...new Set([...(dotted.get(place) ?? []), ...(visits.get(place) ?? []).map((v) => courses[v.course].owner)])].map((i) => names[i]), // prettier-ignore
    })),
  }
}

/** Changes each line of positions of a geometry: a line, a ring, or the points one by one. */
function mapLines(geometry: Geometry, change: (line: Position[], ring: boolean) => Position[]): Geometry {
  switch (geometry.type) {
    case 'Point':
      return { ...geometry, coordinates: change([geometry.coordinates], false)[0] }
    case 'MultiPoint':
      return { ...geometry, coordinates: geometry.coordinates.map((p) => change([p], false)[0]) }
    case 'LineString':
      return { ...geometry, coordinates: change(geometry.coordinates, false) }
    case 'MultiLineString':
      return { ...geometry, coordinates: geometry.coordinates.map((line) => change(line, false)) }
    case 'Polygon':
      return { ...geometry, coordinates: geometry.coordinates.map((ring) => change(ring, true)) }
    case 'MultiPolygon':
      return { ...geometry, coordinates: geometry.coordinates.map((rings) => rings.map((ring) => change(ring, true))) }
    case 'GeometryCollection':
      return { ...geometry, geometries: geometry.geometries.map((g) => mapLines(g, change)) }
  }
}
/** The same line with a corner at each of the places that it passes. Heights are read between the corners beside it. */
function withCorners(line: Position[], places: readonly Coordinate[], tolerance: number): Position[] {
  if (line.length < 2) return line
  const next: Position[] = [line[0]]
  let added = false
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]]
    const [west, east] = [Math.min(a[0], b[0]) - tolerance, Math.max(a[0], b[0]) + tolerance]
    const [south, north] = [Math.min(a[1], b[1]) - tolerance, Math.max(a[1], b[1]) + tolerance]
    const on = places
      .filter(([x, y]) => x >= west && x <= east && y >= south && y <= north)
      .map((p) => ({ p, ...alongSegment(p, a, b) }))
      .filter(
        ({ p, away }) => away <= tolerance && [a, b].every((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) > tolerance),
      ) // prettier-ignore
      .sort((p, q) => p.t - q.t)
    for (const { p, t } of on) {
      next.push([...p, ...a.slice(2).map((z, k) => z + ((b[k + 2] ?? z) - z) * t)])
      added = true
    }
    next.push(b)
  }
  return added ? next : line
}
const failed = (why: string) => Error('Edit operation failed. ' + why)
/** The features that a change made different, checked: an area must still be one. */
function changedOnly(before: NamedShapes, after: NamedShapes): NamedShapes {
  const changed = Object.entries(after).filter(([name, g]) => g !== before[name])
  for (const [, g] of changed)
    if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      const wrong = invalidSurface(g as Surface)
      if (wrong) throw failed('An area would not be valid: ' + wrong.message + '.')
    }
  return Object.fromEntries(changed)
}
const each = (shapes: NamedShapes, change: (line: Position[], ring: boolean) => Position[]): NamedShapes =>
  Object.fromEntries(
    Object.entries(shapes).map(([name, g]) => {
      let same = true
      const next = mapLines(g, (line, ring) => {
        const now = change(line, ring)
        if (now !== line) same = false
        return now
      })
      return [name, same ? g : next]
    }),
  )

/**
 * Moves places that features share, in all of them at once. A feature whose edge only passes such a place gets a
 * corner there. Returns the features that changed. Throws where an area would cross itself.
 */
export function moveShared(
  shapes: NamedShapes,
  moves: readonly { from: Coordinate; to: Coordinate }[],
  tolerance: number,
): NamedShapes {
  const { near, add } = placesWithin(tolerance)
  const targets: Coordinate[] = []
  for (const { from, to } of moves) targets[add(...from)] = to
  const from = moves.map((m) => m.from)
  const after = each(shapes, (line) => {
    const whole = withCorners(line, from, tolerance)
    let moved = false
    const next = whole.map((p): Position => {
      const to = targets[near(p[0], p[1])]
      if (!to || (to[0] === p[0] && to[1] === p[1])) return p
      moved = true
      return [to[0], to[1], ...p.slice(2)]
    })
    if (!moved) return line
    if (next.length > 1 && next.every((p) => p[0] === next[0][0] && p[1] === next[0][1])) throw failed('A line would have no length.') // prettier-ignore
    return next
  })
  return changedOnly(shapes, after)
}
/** Puts a corner into every feature that passes a place. */
export const addShared = (shapes: NamedShapes, at: Coordinate, tolerance: number): NamedShapes =>
  changedOnly(shapes, each(shapes, (line) => withCorners(line, [at], tolerance))) // prettier-ignore
/** Takes a corner out of every feature that has it. An end, or a corner an area cannot do without, stays. */
export function removeShared(shapes: NamedShapes, at: Coordinate, tolerance: number): NamedShapes {
  const here = (p: Position) => Math.hypot(p[0] - at[0], p[1] - at[1]) <= tolerance
  const after = each(shapes, (line, ring) => {
    if (!line.some(here)) return line
    const left = line.filter((p) => !here(p))
    if (ring) {
      if (left.length && here(line[0])) left.push(left[0])
      if (left.length < 4) throw failed('An area needs at least three corners.')
      return left
    }
    if (here(line[0]) || here(line.at(-1)!)) throw failed('A node at the end of a line cannot be deleted.')
    return left
  })
  return changedOnly(shapes, after)
}
/**
 * Gives an edge the course of a sketch between the first and the last place where they meet, in every feature that has
 * the edge. `path` is an edge of `topologyGraph`.
 */
export function reshapeShared(
  shapes: NamedShapes,
  path: readonly Coordinate[],
  sketch: LineString,
  tolerance: number,
): NamedShapes {
  let course: Position[]
  try {
    course = (reshapeGeometry({ type: 'LineString', coordinates: [...path] } as Path, sketch) as LineString).coordinates
  } catch {
    throw Error('The sketch has to cross the edge at least twice.')
  }
  const at = (p: Position, q: Position) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tolerance
  const after = each(shapes, (line, ring) => {
    if (line.length < 2) return line
    const whole = withCorners(line, path, tolerance)
    // A ring goes round: its last place is its first.
    const open = ring ? whole.slice(0, -1) : whole
    const count = open.length
    for (const way of [1, -1]) {
      const old = way === 1 ? path : [...path].reverse()
      for (let start = 0; start < count; start++) {
        if (!ring && start + old.length > count) break
        if (!old.every((p, i) => at(open[(start + i) % count], p))) continue
        const now = way === 1 ? course : [...course].reverse()
        const ends = [open[start], open[(start + old.length - 1) % count]]
        // The nodes stay as this feature has them, heights included.
        const fresh = [ends[0], ...now.slice(1, -1), ends[1]]
        if (!ring) return [...open.slice(0, start), ...fresh, ...open.slice(start + old.length)]
        const rest = Array.from({ length: Math.max(0, count - old.length) }, (_, i) => open[(start + old.length + i) % count]) // prettier-ignore
        const next = [...fresh, ...rest]
        if (!at(next[0], next.at(-1)!)) next.push(next[0])
        return next
      }
    }
    return line
  })
  return changedOnly(shapes, after)
}
