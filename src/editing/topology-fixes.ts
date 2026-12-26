import type { Geometry, LineString, Polygon, Position } from 'geojson'
import Centroid from 'jsts/org/locationtech/jts/algorithm/Centroid.js'
import { reader } from '../analysis/planar.js'
import { arrange } from './arrangement.js'
import { alongSegment } from './segment.js'
import { dissolve, planarArea, subtract, type Path, type Surface } from './geometry.js'
import { containsPoint, mergeGeometries } from './shapes.js'
import type { TopologyRuleType } from './topology-rules.js'
import type { Coordinate } from './vertices.js'

/** ArcGIS Pro's predefined fixes, under its names. */
export const topologyFixes = {
  removeOverlap: 'Remove Overlap',
  create: 'Create Feature',
  merge: 'Merge',
  mergeLargest: 'Merge To Largest',
  remove: 'Delete Feature',
  split: 'Split',
  extend: 'Extend',
  trim: 'Trim',
  snap: 'Snap',
  simplify: 'Simplify',
  explode: 'Explode',
} as const
export type TopologyFix = keyof typeof topologyFixes

const crossing: { line: TopologyFix[]; point: TopologyFix[] } = { line: ['removeOverlap'], point: ['split'] }
const byRule: Partial<Record<TopologyRuleType, TopologyFix[] | typeof crossing>> = {
  noOverlapArea: ['removeOverlap', 'create', 'merge'],
  noGaps: ['create', 'merge'],
  noOverlapWithArea: ['removeOverlap', 'merge'],
  areaCoveredByClass: ['removeOverlap', 'create'],
  coverEachOther: ['removeOverlap', 'create'],
  areaCoveredBy: ['create'],
  boundaryOnLine: ['create'],
  containsPoint: ['create'],
  noOverlapLine: ['removeOverlap'],
  noIntersect: crossing,
  noIntersectWith: crossing,
  noTouchInterior: crossing,
  noTouchInteriorWith: crossing,
  noOverlapWithLine: ['removeOverlap'],
  noDangles: ['extend', 'trim', 'snap'],
  noPseudoNodes: ['mergeLargest', 'merge'],
  lineOnBoundary: ['removeOverlap'],
  lineInside: ['remove'],
  endpointOnPoint: ['create'],
  noSelfOverlap: ['simplify'],
  noSelfIntersect: ['simplify'],
  singlePart: ['explode'],
  pointOnPoint: ['snap'],
  pointInside: ['remove'],
  pointOnEndpoint: ['remove'],
}
/** The fixes that ArcGIS Pro has for an error, by its rule (null for the cluster tolerance) and what it is drawn as. */
export function fixesFor(rule: TopologyRuleType | null, error: Geometry): TopologyFix[] {
  if (!rule) return ['remove']
  const list = byRule[rule] ?? []
  return Array.isArray(list) ? list : error.type === 'Point' ? list.point : list.line
}
/** Whether a fix changes one of two features, so that it has to be told which one stays as it is. */
export const asksWhich = (rule: TopologyRuleType | null, fix: TopologyFix) =>
  (fix === 'removeOverlap' && !['areaCoveredByClass', 'coverEachOther', 'lineOnBoundary'].includes(rule ?? '')) ||
  fix === 'merge'
/** Whether a fix takes a distance. 0 is any distance. */
export const asksDistance = (fix: TopologyFix) => fix === 'extend' || fix === 'trim' || fix === 'snap'

export type FixInput = {
  rule: TopologyRuleType | null
  error: Geometry
  /** The two features of the error; for a gap, `from` is the neighbour it is merged into. */
  from?: Geometry
  to?: Geometry
  /** Which feature is preserved, or keeps its attributes in a merge. */
  keep?: 'from' | 'to'
  /** What a loose end or point can reach: the other features of the rule. */
  others?: readonly Geometry[]
  distance?: number
}
/** What a fix changes: a new shape for either feature, or null where it goes, and features to add. */
export type FixResult = {
  from?: Geometry | null
  to?: Geometry | null
  /** `like` names the feature whose attributes a new one has; `in` is its layer: the rule's other one, or the feature's own. */
  add?: { geometry: Geometry; in: 'own' | 'other'; like?: 'from' | 'to' }[]
}

const linesIn = (g: Geometry): Position[][] =>
  g.type === 'LineString'
    ? [g.coordinates]
    : g.type === 'MultiLineString' || g.type === 'Polygon'
      ? g.coordinates
      : g.type === 'MultiPolygon'
        ? g.coordinates.flat()
        : []
const pathOf = (lines: Position[][]): Path | null =>
  !lines.length
    ? null
    : lines.length === 1
      ? { type: 'LineString', coordinates: lines[0] }
      : { type: 'MultiLineString', coordinates: lines }
const lengthOf = (g: Geometry) =>
  linesIn(g).reduce((sum, l) => sum + l.slice(1).reduce((all, p, i) => all + Math.hypot(p[0] - l[i][0], p[1] - l[i][1]), 0), 0) // prettier-ignore
const areaOf = (error: Geometry): Surface =>
  error.type === 'LineString' ? { type: 'Polygon', coordinates: [error.coordinates] } : (error as Polygon)
const without = (g: Geometry, part: Surface) => subtract(g as Surface, part)

/** A line without the stretches that another runs along. */
function lineWithout(path: Geometry, stretch: Geometry, tolerance: number): Path | null {
  const net = arrange([path, stretch], tolerance)
  const left: Position[][] = []
  for (const { owner, at } of net.courses) {
    if (owner) continue
    let open = false
    for (let i = 1; i < at.length; i++) {
      const on = net.edges.get(net.edgeKey(at[i - 1], at[i]))!.some((u) => net.courses[u.course].owner === 1)
      if (on) open = false
      else {
        if (!open) left.push([[...net.places[at[i - 1]]]])
        left.at(-1)!.push([...net.places[at[i]]])
        open = true
      }
    }
  }
  return pathOf(left)
}
/** A line cut at a place on it. */
function cutAt(path: Geometry, place: Geometry, tolerance: number): LineString[] {
  const net = arrange([path, place], tolerance)
  const { at: spot } = net.dots[0]
  return net.courses.flatMap(({ at }) => {
    const pieces: number[][] = [[at[0]]]
    at.slice(1).forEach((p, i) => {
      pieces.at(-1)!.push(p)
      if (p === spot && i < at.length - 2) pieces.push([p])
    })
    return pieces.map(
      (piece): LineString => ({ type: 'LineString', coordinates: piece.map((p) => [...net.places[p]]) }),
    )
  })
}
/**
 * A line that runs along each of its stretches once. It ends where it would run back over itself and goes on where it
 * leaves; at places it crosses itself it is cut, as Simplify makes a line planar.
 */
export function simplifyLine(path: Path, tolerance: number): Path {
  const net = arrange([path], tolerance)
  const used = new Set<number>()
  const lines: number[][] = []
  for (const { at } of net.courses) {
    let open = false
    for (let i = 1; i < at.length; i++) {
      const key = net.edgeKey(at[i - 1], at[i])
      if (used.has(key)) {
        open = false
        continue
      }
      used.add(key)
      if (open) lines.at(-1)!.push(at[i])
      else lines.push([at[i - 1], at[i]])
      open = true
    }
  }
  // Cut at every place with more than two ways, then join what meets end to end.
  const ways = new Map<number, number>()
  for (const l of lines) l.forEach((p, i) => ways.set(p, (ways.get(p) ?? 0) + (i && i < l.length - 1 ? 2 : 1)))
  const pieces = lines.flatMap((l) => {
    const cut: number[][] = [[l[0]]]
    l.slice(1).forEach((p, i) => {
      cut.at(-1)!.push(p)
      if (ways.get(p)! > 2 && i < l.length - 2) cut.push([p])
    })
    return cut
  })
  for (let i = 0; i < pieces.length; i++)
    for (let j = 0; j < pieces.length; j++) {
      const [a, b] = [pieces[i], pieces[j]]
      if (i === j || ways.get(a.at(-1)!) !== 2) continue
      if (b[0] !== a.at(-1) && b.at(-1) !== a.at(-1)) continue
      a.push(...(b[0] === a.at(-1) ? b : [...b].reverse()).slice(1))
      pieces.splice(j, 1)
      if (j < i) i--
      j = -1
    }
  return pathOf(pieces.map((l) => l.map((p) => [...net.places[p]])))!
}

const none = (what: string) => Error(`${what} within the distance.`)
/** The line and the end of it that is at a place, as a list that runs towards that end. */
function endAt(path: Geometry, place: Position) {
  const lines = linesIn(path)
  let best = { away: Infinity, line: 0, start: false }
  lines.forEach((l, line) => {
    for (const start of [true, false]) {
      const p = start ? l[0] : l.at(-1)!
      const away = Math.hypot(p[0] - place[0], p[1] - place[1])
      if (away < best.away) best = { away, line, start }
    }
  })
  const towards = best.start ? [...lines[best.line]].reverse() : [...lines[best.line]]
  return {
    towards,
    others: lines.filter((_, i) => i !== best.line),
    make: (next: Position[]) =>
      pathOf(lines.map((l, i) => (i === best.line ? (best.start ? [...next].reverse() : next) : l)))!,
  }
}
const segments = (lines: Position[][]) => lines.flatMap((l) => l.slice(1).map((b, i) => [l[i], b] as const))
/** How far along a ray from `a` through `b`, in lengths of it, a segment crosses it. */
function meets(a: Position, b: Position, [c, d]: readonly [Position, Position]) {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]]
  const cross = rx * sy - ry * sx
  if (!cross) return null
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross
  return u < -1e-9 || u > 1 + 1e-9 ? null : ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross
}
/** Makes a loose end longer, in its own direction, up to the first line in reach. */
function extend(path: Geometry, place: Position, others: readonly Geometry[], limit: number, tolerance: number) {
  const { towards, others: own, make } = endAt(path, place)
  const [a, b] = [towards.at(-2)!, towards.at(-1)!]
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  let best = Infinity
  for (const s of segments([...others.flatMap(linesIn), ...own, towards.slice(0, -1)])) {
    const t = meets(a, b, s)
    if (t !== null && (t - 1) * length > tolerance) best = Math.min(best, t)
  }
  if ((best - 1) * length > limit || best === Infinity) throw none('No line is ahead of this end')
  return make([...towards.slice(0, -1), [a[0] + (b[0] - a[0]) * best, a[1] + (b[1] - a[1]) * best]])
}
/** Cuts a loose end off where the line last met another. */
function trim(path: Geometry, place: Position, others: readonly Geometry[], limit: number, tolerance: number) {
  const { towards, others: own, make } = endAt(path, place)
  const across = segments([...others.flatMap(linesIn), ...own])
  let gone = 0
  for (let i = towards.length - 1; i > 0; i--) {
    const [a, b] = [towards[i], towards[i - 1]]
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    let best = Infinity
    for (const s of [...across, ...segments([towards.slice(0, i - 1)])]) {
      const t = meets(a, b, s)
      if (t !== null && t <= 1 + 1e-9 && t * length + gone > tolerance) best = Math.min(best, t)
    }
    if (best < Infinity) {
      if (gone + best * length > limit) break
      const at: Position = [a[0] + (b[0] - a[0]) * best, a[1] + (b[1] - a[1]) * best]
      const left = towards.slice(0, i)
      // What is left of a line that starts on the other one has no length.
      if (best > 1 - 1e-9 && left.length < 2) break
      return make(best > 1 - 1e-9 ? left : [...left, at])
    }
    gone += length
    if (gone > limit) break
  }
  throw none('This line meets no other')
}
/** The nearest end in reach, else the nearest corner, else the nearest place on an edge. */
function nearest(place: Position, others: readonly Geometry[], limit: number, tolerance: number): Position | null {
  const away = (p: Position) => Math.hypot(p[0] - place[0], p[1] - place[1])
  const least = (list: Position[]) => {
    const [best] = list.filter((p) => away(p) > tolerance && away(p) <= limit).sort((a, b) => away(a) - away(b))
    return best
  }
  const lines = others.flatMap(linesIn)
  const points = others.flatMap((g) => (g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates : [])) // prettier-ignore
  return (
    least([...points, ...lines.flatMap((l) => [l[0], l.at(-1)!])]) ??
    least(lines.flat()) ??
    least(
      segments(lines).map(([a, b]) => {
        const { t } = alongSegment(place as Coordinate, a, b)
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
      }),
    ) ??
    null
  )
}

/**
 * Works out one of the fixes of `fixesFor` for an error. Coordinates, distance and tolerance are those the check was
 * made with. Throws an `Error` whose message can be shown where the fix does not fit, as when nothing is in reach.
 */
export function fixTopology(fix: TopologyFix, input: FixInput, tolerance: number): FixResult {
  const { rule, error, from, to, keep = 'from', others = [] } = input
  const limit = input.distance || Infinity
  const place = error.type === 'Point' ? error.coordinates : null
  if (!from && rule !== 'noGaps') throw Error('The feature is no longer there. Validate again.')
  switch (fix) {
    case 'remove':
      return { from: null }
    case 'removeOverlap': {
      if (rule === 'lineOnBoundary') return { from: lineWithout(from!, error, tolerance) }
      if (rule === 'areaCoveredByClass' || rule === 'coverEachOther') return { from: without(from!, areaOf(error)) }
      const other = keep === 'from' ? 'to' : 'from'
      const geometry = input[other]
      if (!geometry) throw Error('The feature is no longer there. Validate again.')
      return { [other]: error.type === 'LineString' ? lineWithout(geometry, error, tolerance) : without(geometry, areaOf(error)) } // prettier-ignore
    }
    case 'create': {
      if (rule === 'containsPoint') {
        const middle = Centroid.getCentroid(reader.read(from!) as never) as unknown as { x: number; y: number }
        const at: Position = [middle.x, middle.y]
        if (!containsPoint(from as Surface, at as Coordinate)) throw Error('The middle of this polygon is outside it. Draw the point instead.') // prettier-ignore
        return { add: [{ geometry: { type: 'Point', coordinates: at }, in: 'other' }] }
      }
      if (rule === 'noGaps') return { add: [{ geometry: areaOf(error), in: 'own' }] }
      if (rule === 'noOverlapArea')
        return { from: without(from!, areaOf(error)), to: to && without(to, areaOf(error)), add: [{ geometry: areaOf(error), in: 'own' }] } // prettier-ignore
      return { add: [{ geometry: error, in: 'other' }] }
    }
    case 'merge':
    case 'mergeLargest': {
      if (rule === 'noGaps') {
        if (!from) throw Error('Choose the polygon that takes the gap.')
        return { from: dissolve([from as Surface, areaOf(error)]) }
      }
      if (!to) throw Error('The feature is no longer there. Validate again.')
      const size = (g: Geometry) => (g.type.endsWith('Polygon') ? planarArea(g as Surface) : lengthOf(g))
      const stays = fix === 'merge' ? keep : size(to) > size(from!) ? 'to' : 'from'
      return { [stays]: mergeGeometries([from!, to]), [stays === 'from' ? 'to' : 'from']: null }
    }
    case 'split': {
      const result: FixResult = { add: [] }
      for (const which of ['from', 'to'] as const) {
        const geometry = input[which]
        if (!geometry) continue
        const [first, ...rest] = cutAt(geometry, error, tolerance).sort((a, b) => lengthOf(b) - lengthOf(a))
        if (!rest.length) continue
        result[which] = first
        result.add!.push(...rest.map((geometry) => ({ geometry, in: which === 'from' ? ('own' as const) : ('other' as const), like: which }))) // prettier-ignore
      }
      return result
    }
    case 'extend':
      return { from: extend(from!, place!, others, limit, tolerance) }
    case 'trim':
      return { from: trim(from!, place!, others, limit, tolerance) }
    case 'snap': {
      const at = nearest(place!, others, limit, tolerance)
      if (!at) throw none('There is nothing to snap to')
      if (from!.type === 'Point') return { from: { type: 'Point', coordinates: [at[0], at[1]] } }
      const { towards, make } = endAt(from!, place!)
      return { from: make([...towards.slice(0, -1), [at[0], at[1]]]) }
    }
    case 'simplify':
      return { from: simplifyLine(from as Path, tolerance) }
    case 'explode': {
      const [first, ...rest] = linesIn(from!)
      return {
        from: { type: 'LineString', coordinates: first },
        add: rest.map((coordinates) => ({ geometry: { type: 'LineString', coordinates }, in: 'own', like: 'from' })),
      }
    }
  }
}
