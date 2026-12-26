import type { Geometry, LineString, MultiLineString, Polygon, Position } from 'geojson'
import OverlayOp from 'jsts/org/locationtech/jts/operation/overlay/OverlayOp.js'
import UnaryUnionOp from 'jsts/org/locationtech/jts/operation/union/UnaryUnionOp.js'
import PrecisionModel from 'jsts/org/locationtech/jts/geom/PrecisionModel.js'
import { factory, polygonal, reader, robustOn, writer, type Geometry as Shape } from '../analysis/planar.js'
import { arrange, boxTree, type Arrangement, type Course, type Visit } from './arrangement.js'
import { explode, planarArea, type Surface } from './geometry.js'

type Dimension = 0 | 1 | 2
const kinds = { 0: 'Point', 1: 'Line', 2: 'Area' } as const
const rule = (label: string, from: Dimension, to?: Dimension) => ({
  label: `${label} (${kinds[from]}${to === undefined ? '' : '-' + kinds[to]})`,
  from,
  ...(to !== undefined && { to }),
})
/** The rules of a geodatabase topology, under their names in ArcGIS Pro's Add Rule To Topology, in its order. */
export const topologyRules = {
  noGaps: rule('Must Not Have Gaps', 2),
  noOverlapArea: rule('Must Not Overlap', 2),
  areaCoveredByClass: rule('Must Be Covered By Feature Class Of', 2, 2),
  coverEachOther: rule('Must Cover Each Other', 2, 2),
  areaCoveredBy: rule('Must Be Covered By', 2, 2),
  noOverlapWithArea: rule('Must Not Overlap With', 2, 2),
  lineOnBoundary: rule('Must Be Covered By Boundary Of', 1, 2),
  pointOnBoundary: rule('Must Be Covered By Boundary Of', 0, 2),
  pointInside: rule('Must Be Properly Inside', 0, 2),
  noOverlapLine: rule('Must Not Overlap', 1),
  noIntersect: rule('Must Not Intersect', 1),
  noDangles: rule('Must Not Have Dangles', 1),
  noPseudoNodes: rule('Must Not Have Pseudo-Nodes', 1),
  lineCoveredByClass: rule('Must Be Covered By Feature Class Of', 1, 1),
  noOverlapWithLine: rule('Must Not Overlap With', 1, 1),
  pointOnLine: rule('Must Be Covered By', 0, 1),
  pointOnEndpoint: rule('Must Be Covered By Endpoint Of', 0, 1),
  boundaryOnLine: rule('Boundary Must Be Covered By', 2, 1),
  boundaryOnBoundary: rule('Boundary Must Be Covered By Boundary Of', 2, 2),
  noSelfOverlap: rule('Must Not Self-Overlap', 1),
  noSelfIntersect: rule('Must Not Self-Intersect', 1),
  noTouchInterior: rule('Must Not Intersect Or Touch Interior', 1),
  endpointOnPoint: rule('Endpoint Must Be Covered By', 1, 0),
  containsPoint: rule('Contains Point', 2, 0),
  singlePart: rule('Must Be Single Part', 1),
  pointOnPoint: rule('Must Coincide With', 0, 0),
  disjointPoints: rule('Must Be Disjoint', 0),
  noIntersectWith: rule('Must Not Intersect With', 1, 1),
  noTouchInteriorWith: rule('Must Not Intersect or Touch Interior With', 1, 1),
  lineInside: rule('Must Be Inside', 1, 2),
  containsOnePoint: rule('Contains One Point', 2, 0),
} as const satisfies Record<string, { label: string; from: Dimension; to?: Dimension }>
export type TopologyRuleType = keyof typeof topologyRules
/** The rule that every topology has. It checks all features and needs no adding. */
export const clusterRule = 'Must Be Larger Than Cluster Tolerance'
/** A rule and the features it is for, by their places in the list that is checked. */
export type TopologyRule = { type: TopologyRuleType; from: readonly number[]; to?: readonly number[] }
/** Where a rule is broken. `rule` is its place in the list of rules, or -1 for the cluster tolerance. */
export type TopologyError = { rule: number; geometry: Geometry; from?: number; to?: number }

const line = (coordinates: Position[]): LineString => ({ type: 'LineString', coordinates })

/** Everything the rules ask of the shapes, worked out when a rule first needs it. */
function facts(geometries: readonly Geometry[], net: Arrangement, tolerance: number) {
  const { places, courses, edges, visits, dots, edgeKey } = net
  const owned = geometries.map((): number[] => [])
  courses.forEach((course, i) => owned[course.owner].push(i))
  const dotted = new Map<number, number[]>()
  for (const { owner, at } of dots) dotted.set(at, [...(dotted.get(at) ?? []), owner])
  const at = (place: number): Position => [...places[place]]
  const positions = (list: number[]) => list.map(at)
  const grids = [1, 10].map((times) => new PrecisionModel(1 / (tolerance * times)))

  /** Whether the inside of a ring's area is on the left as it runs. */
  const lefts = courses.map(({ at: ring, area, ring: number }) => {
    if (!area) return false
    let twice = 0
    const [x, y] = places[ring[0]]
    for (let i = 1; i < ring.length; i++) {
      const [a, b] = [places[ring[i - 1]], places[ring[i]]]
      twice += (a[0] - x) * (b[1] - y) - (b[0] - x) * (a[1] - y)
    }
    return twice > 0 === (number === 0)
  })
  const boxes = geometries.map((_, owner) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity]
    for (const c of owned[owner])
      for (const place of courses[c].at) {
        const [x, y] = places[place]
        box[0] = Math.min(box[0], x)
        box[1] = Math.min(box[1], y)
        box[2] = Math.max(box[2], x)
        box[3] = Math.max(box[3], y)
      }
    return box as [number, number, number, number]
  })
  const treeOf = (owners: readonly number[]) => {
    const tree = boxTree()
    for (const owner of owners) if (owned[owner].length) tree.add(...boxes[owner], owner)
    return tree
  }
  /** Whether a point that is not on an area's edge is inside it. */
  const within = (owner: number, [x, y]: Position) => {
    const box = boxes[owner]
    if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) return false
    let inside = false
    for (const c of owned[owner]) {
      const ring = courses[c].at
      for (let i = 1; i < ring.length; i++) {
        const [a, b] = [places[ring[i - 1]], places[ring[i]]]
        if (a[1] > y !== b[1] > y && x < a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0])) inside = !inside
      }
    }
    return inside
  }
  const shapes = new Map<number, Shape>()
  /** An area as it is in the arrangement, so that areas that share an edge share all of its corners. */
  const areaOf = (owner: number) => {
    let shape = shapes.get(owner)
    if (!shape) {
      const parts: Position[][][] = []
      for (const c of owned[owner]) {
        const { part, ring, at: list } = courses[c]
        // What is narrower than the tolerance has fallen in.
        if (list.length < 4) continue
        if (ring === 0) parts[part] = [positions(list)]
        else parts[part]?.push(positions(list))
      }
      shape = reader.read({ type: 'MultiPolygon', coordinates: parts.filter(Boolean) }) as Shape
      shapes.set(owner, shape)
    }
    return shape
  }
  const overlay = (a: Shape, b: Shape, op: number) =>
    robustOn(grids, (p, q) => OverlayOp.overlayOp(p, q, op), polygonal(a), polygonal(b)) as Shape
  const union = (parts: Shape[]) =>
    parts.length === 1
      ? parts[0]
      : (robustOn(grids, (...all) => UnaryUnionOp.union(factory.createGeometryCollection(all as never) as never), ...parts) as Shape) // prettier-ignore
  /** The areas of an overlay's result, without what is thinner than the tolerance. */
  const pieces = (shape: Shape): Polygon[] => {
    const g = writer.write(polygonal(shape)) as Surface
    return explode(g).filter((p) => {
      if (!p.coordinates[0]?.length) return false
      const around = p.coordinates[0].reduce(
        (sum, q, i, ring) => (i ? sum + Math.hypot(q[0] - ring[i - 1][0], q[1] - ring[i - 1][1]) : 0),
        0,
      )
      return planarArea(p) > (around / 2) * tolerance
    })
  }
  return { geometries, net, owned, dotted, at, positions, lefts, boxes, treeOf, within, areaOf, overlay, union, pieces, places, courses, edges, visits, edgeKey } // prettier-ignore
}
type Facts = ReturnType<typeof facts>
type Found = Omit<TopologyError, 'rule'>

/**
 * The stretches of a course whose steps have something in common, by a label: another feature's number, or any other
 * that is not undefined. A stretch over the start of a ring stays whole.
 */
function runs({ at, closed }: Course, label: (step: number) => number | undefined): { label: number; at: number[] }[] {
  const steps = at.length - 1
  const labels = Array.from({ length: Math.max(0, steps) }, (_, i) => label(i))
  let start = 0
  if (closed && labels[0] !== undefined && labels[0] === labels.at(-1)) {
    while (start < steps && labels[start] === labels[0]) start++
    // All round.
    if (start === steps) return [{ label: labels[0]!, at }]
  }
  const found: { label: number; at: number[] }[] = []
  for (let k = 0; k < steps; k++) {
    const i = (start + k) % steps
    const now = labels[i]
    if (now === undefined) continue
    const last = found.at(-1)
    if (k && last && labels[(i - 1 + steps) % steps] === now) last.at.push(at[i + 1])
    else found.push({ label: now, at: [at[i], at[i + 1]] })
  }
  return found
}
const all = (f: Facts, from: readonly number[]) => from.flatMap((owner) => f.owned[owner].map((c) => f.courses[c]))
const usesAt = (f: Facts, course: Course, step: number) => f.edges.get(f.edgeKey(course.at[step], course.at[step + 1]))!

/** The parts of lines and edges of areas that nothing of `to` runs along. */
function uncovered(f: Facts, from: readonly number[], to: readonly number[]): Found[] {
  const cover = new Set(to)
  return all(f, from).flatMap((course) =>
    runs(course, (step) =>
      usesAt(f, course, step).some((u) => cover.has(f.courses[u.course].owner)) ? undefined : 1,
    ).map((run) => ({ geometry: line(f.positions(run.at)), from: course.owner })),
  )
}
/** Where lines run along others, once for each two features. */
function together(f: Facts, from: readonly number[], to: readonly number[] | null): Found[] {
  const others = new Set(to ?? from)
  return all(f, from).flatMap((course) => {
    const met = new Set<number>()
    for (let step = 0; step < course.at.length - 1; step++)
      for (const u of usesAt(f, course, step)) {
        const { owner } = f.courses[u.course]
        if (others.has(owner) && (to ? owner !== course.owner : owner > course.owner)) met.add(owner)
      }
    return [...met].flatMap((other) =>
      runs(course, (step) =>
        usesAt(f, course, step).some((u) => f.courses[u.course].owner === other) ? other : undefined,
      ).map((run) => ({ geometry: line(f.positions(run.at)), from: course.owner, to: other })),
    )
  })
}
/** The places next to one on a course. */
function beside(f: Facts, { course, step }: Visit): number[] {
  const { at, closed } = f.courses[course]
  const list = [at[step - 1], at[step + 1]].filter((p) => p !== undefined)
  return closed && list.length === 1 && f.courses[course].area ? [...list, at[at.length - 2]] : list
}
/** Where lines meet away from where they run together. */
function meetings(f: Facts, from: readonly number[], to: readonly number[] | null, touching: boolean): Found[] {
  const [mine, others] = [new Set(from), new Set(to ?? from)]
  const found: Found[] = []
  for (const [place, visits] of f.visits) {
    if (visits.length < 2) continue
    const done = new Set<string>()
    for (const a of visits)
      for (const b of visits) {
        const [p, q] = [f.courses[a.course].owner, f.courses[b.course].owner]
        if (p === q || !mine.has(p) || !others.has(q) || (!to && p > q) || done.has(p + ' ' + q)) continue
        if (a.end && b.end) continue
        if (!touching && (a.end || b.end)) continue
        const next = beside(f, a)
        if (beside(f, b).some((n) => next.includes(n))) continue
        done.add(p + ' ' + q)
        found.push({ geometry: { type: 'Point', coordinates: f.at(place) }, from: p, to: q })
      }
  }
  return found
}
/** Where lines run along themselves: every stretch once, however often they come back over it. */
function selfOverlaps(f: Facts, from: readonly number[]): Found[] {
  return from.flatMap((owner) => {
    const times = new Map<number, number>()
    return f.owned[owner].flatMap((c) => {
      const course = f.courses[c]
      return runs(course, (step) => {
        const key = f.edgeKey(course.at[step], course.at[step + 1])
        times.set(key, (times.get(key) ?? 0) + 1)
        return times.get(key) === 2 ? 1 : undefined
      }).map((run) => ({ geometry: line(f.positions(run.at)), from: owner }))
    })
  })
}
/** Whether two passes through a place cross there, and do not only touch. */
function crosses(f: Facts, place: number, [a, b]: number[], [c, d]: number[]) {
  const [x, y] = f.places[place]
  const angle = (n: number) => Math.atan2(f.places[n][1] - y, f.places[n][0] - x)
  const from = angle(a)
  const turn = (n: number) => (angle(n) - from + 4 * Math.PI) % (2 * Math.PI)
  return turn(c) < turn(b) !== turn(d) < turn(b)
}
function selfCrossings(f: Facts, from: readonly number[]): Found[] {
  const mine = new Set(from)
  const found: Found[] = []
  for (const [place, visits] of f.visits) {
    if (visits.length < 2) continue
    const passes = visits.filter((v) => !v.end && mine.has(f.courses[v.course].owner))
    const done = new Set<number>()
    passes.forEach((a, i) => {
      for (const b of passes.slice(i + 1)) {
        const { owner } = f.courses[a.course]
        if (owner !== f.courses[b.course].owner || done.has(owner)) continue
        const [p, q] = [beside(f, a), beside(f, b)]
        if (p.length < 2 || q.length < 2 || p.some((n) => q.includes(n)) || !crosses(f, place, p, q)) continue
        done.add(owner)
        found.push({ geometry: { type: 'Point', coordinates: f.at(place) }, from: owner })
      }
    })
  }
  return found
}
/** The ends of lines, with what else is there. */
function ends(f: Facts, from: readonly number[]) {
  const mine = new Set(from)
  return all(f, from).flatMap((course) => {
    if (course.at.length < 2) return []
    return [0, course.at.length - 1].map((step) => {
      const place = course.at[step]
      const others = f.visits
        .get(place)!
        .filter((v) => mine.has(f.courses[v.course].owner) && !(f.courses[v.course] === course && v.step === step))
      return { owner: course.owner, place, others }
    })
  })
}
/** The outlines of what no area covers: the outer edge of them all, and each hole and gap. */
function gaps(f: Facts, from: readonly number[]): Found[] {
  const mine = new Set(from)
  const tree = f.treeOf(from)
  // By its start, every edge with an area on one side only, running with the empty side on its left.
  const open = new Map<number, number[]>()
  const seen = new Set<number>()
  for (const course of all(f, from))
    for (let step = 0; step < course.at.length - 1; step++) {
      const [a, b] = [course.at[step], course.at[step + 1]]
      const key = f.edgeKey(a, b)
      if (seen.has(key)) continue
      seen.add(key)
      const uses = f.edges.get(key)!.filter((u) => mine.has(f.courses[u.course].owner) && f.courses[u.course].area)
      const [low, high] = a < b ? [a, b] : [b, a]
      const covered = { left: false, right: false }
      for (const u of uses) covered[f.lefts[u.course] === u.up ? 'left' : 'right'] = true
      if (covered.left && covered.right) continue
      const [p, q] = [f.places[a], f.places[b]]
      const middle = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]
      const users = new Set(uses.map((u) => f.courses[u.course].owner))
      if (tree.query(middle[0], middle[1], middle[0], middle[1]).some((o) => !users.has(o) && f.within(o, middle)))
        continue
      const [start, end] = covered.left ? [high, low] : [low, high]
      open.set(start, [...(open.get(start) ?? []), end])
    }
  const angle = (a: number, b: number) => Math.atan2(f.places[b][1] - f.places[a][1], f.places[b][0] - f.places[a][0])
  const found: Found[] = []
  for (const first of [...open.keys()])
    while (open.get(first)?.length) {
      const ring = [first]
      let [here, next] = [first, open.get(first)!.shift()!]
      for (;;) {
        ring.push(next)
        if (next === first) break
        const back = angle(next, here)
        const ways = open.get(next)
        if (!ways?.length) break
        // The first way clockwise from the way back keeps to the same gap.
        const turn = (n: number) => (back - angle(next, n) + 4 * Math.PI) % (2 * Math.PI) || 2 * Math.PI
        const best = ways.reduce((least, n) => (turn(n) < turn(least) ? n : least))
        ways.splice(ways.indexOf(best), 1)
        ;[here, next] = [next, best]
      }
      found.push({ geometry: line(f.positions(ring)) })
    }
  return found
}
/** Whether two areas overlap: an edge of one is inside the other, or both lie on the same side of an edge they share. */
function overlaps(f: Facts, a: number, b: number) {
  const [p, q] = [f.boxes[a], f.boxes[b]]
  const box = [Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.min(p[2], q[2]), Math.min(p[3], q[3])]
  const inside = (owner: number, other: number) =>
    f.owned[owner].some((c) => {
      const { at } = f.courses[c]
      for (let step = 0; step < at.length - 1; step++) {
        const [s, e] = [f.places[at[step]], f.places[at[step + 1]]]
        const [x, y] = [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2]
        if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue
        const shared = f.edges.get(f.edgeKey(at[step], at[step + 1]))!
        const own = shared.find((u) => u.course === c)!
        const theirs = shared.filter((u) => f.courses[u.course].owner === other)
        if (theirs.length ? theirs.some((u) => (f.lefts[u.course] === u.up) === (f.lefts[c] === own.up)) : f.within(other, [x, y])) return true // prettier-ignore
      }
      return false
    })
  return inside(a, b) || inside(b, a)
}
function areaOverlaps(f: Facts, from: readonly number[], to: readonly number[] | null): Found[] {
  const tree = f.treeOf(to ?? from)
  return from.flatMap((a) =>
    tree
      .query(...f.boxes[a])
      .filter((b) => (to ? b !== a : b > a) && overlaps(f, a, b))
      .sort((p, q) => p - q)
      .flatMap(
        (b) =>
        f.pieces(f.overlay(f.areaOf(a), f.areaOf(b), OverlayOp.INTERSECTION)).map((geometry) => ({ geometry, from: a, to: b })), // prettier-ignore
      ),
  )
}
/** The parts of areas that no area of `to` covers. */
function bare(f: Facts, from: readonly number[], to: readonly number[]): Found[] {
  const tree = f.treeOf(to)
  return from.flatMap((a) => {
    const over = tree.query(...f.boxes[a]).filter((b) => b !== a && overlaps(f, a, b))
    const left = over.length ? f.overlay(f.areaOf(a), f.union(over.map(f.areaOf)), OverlayOp.DIFFERENCE) : f.areaOf(a)
    return f.pieces(left).map((geometry) => ({ geometry, from: a }))
  })
}
const pointsOf = (f: Facts, from: readonly number[]) => {
  const mine = new Set(from)
  return f.net.dots.filter((d) => mine.has(d.owner))
}
const point = (f: Facts, place: number) => ({ type: 'Point' as const, coordinates: f.at(place) })
/** The points that nothing of `to` is at. */
function missed(f: Facts, from: readonly number[], to: readonly number[], ends: boolean): Found[] {
  const others = new Set(to)
  return pointsOf(f, from)
    .filter(({ at }) => !f.visits.get(at)?.some((v) => others.has(f.courses[v.course].owner) && (!ends || v.end)))
    .map(({ at, owner }) => ({ geometry: point(f, at), from: owner }))
}
/** For each point, the areas it is inside, its edge not counted. */
function inside(f: Facts, points: readonly number[], areas: readonly number[]) {
  const tree = f.treeOf(areas)
  return pointsOf(f, points).map(({ at, owner }) => {
    const p = f.places[at]
    const onEdge = new Set(f.visits.get(at)?.map((v) => f.courses[v.course].owner))
    return { at, owner, areas: tree.query(p[0], p[1], p[0], p[1]).filter((a) => !onEdge.has(a) && f.within(a, p)) }
  })
}

const checks: Record<TopologyRuleType, (f: Facts, from: readonly number[], to: readonly number[]) => Found[]> = {
  noGaps: gaps,
  noOverlapArea: (f, from) => areaOverlaps(f, from, null),
  areaCoveredByClass: bare,
  coverEachOther: (f, from, to) => [...bare(f, from, to), ...bare(f, to, from)],
  areaCoveredBy: (f, from, to) => {
    const tree = f.treeOf(to)
    return from
      .filter(
        (a) =>
          f.owned[a].length &&
          !tree
            .query(...f.boxes[a])
            .some(
              (b) =>
                b !== a &&
                overlaps(f, a, b) &&
                !f.pieces(f.overlay(f.areaOf(a), f.areaOf(b), OverlayOp.DIFFERENCE)).length,
            ),
      ) // prettier-ignore
      .map((a) => ({ geometry: f.geometries[a], from: a }))
  },
  noOverlapWithArea: areaOverlaps,
  lineOnBoundary: uncovered,
  pointOnBoundary: (f, from, to) => missed(f, from, to, false),
  pointInside: (f, from, to) =>
    inside(f, from, to)
      .filter((p) => !p.areas.length)
      .map(({ at, owner }) => ({ geometry: point(f, at), from: owner })),
  noOverlapLine: (f, from) => together(f, from, null),
  noIntersect: (f, from) => [...together(f, from, null), ...meetings(f, from, null, false)],
  noDangles: (f, from) =>
    ends(f, from)
      .filter(({ others }) => !others.length)
      .map(({ owner, place }) => ({ geometry: point(f, place), from: owner })),
  noPseudoNodes: (f, from) =>
    ends(f, from).flatMap(({ owner, place, others }) => {
      const [other] = others
      const at = other && f.courses[other.course].owner
      return others.length === 1 && other.end && at > owner ? [{ geometry: point(f, place), from: owner, to: at }] : []
    }),
  lineCoveredByClass: uncovered,
  noOverlapWithLine: together,
  pointOnLine: (f, from, to) => missed(f, from, to, false),
  pointOnEndpoint: (f, from, to) => missed(f, from, to, true),
  boundaryOnLine: uncovered,
  boundaryOnBoundary: uncovered,
  noSelfOverlap: selfOverlaps,
  noSelfIntersect: (f, from) => [...selfOverlaps(f, from), ...selfCrossings(f, from)],
  noTouchInterior: (f, from) => [...together(f, from, null), ...meetings(f, from, null, true)],
  endpointOnPoint: (f, from, to) => {
    const others = new Set(to)
    return ends(f, from)
      .filter(({ place }) => !f.dotted.get(place)?.some((owner) => others.has(owner)))
      .map(({ owner, place }) => ({ geometry: point(f, place), from: owner }))
  },
  containsPoint: (f, from, to) => {
    const held = new Set(inside(f, to, from).flatMap((p) => p.areas))
    return from.filter((a) => !held.has(a)).map((a) => ({ geometry: f.geometries[a], from: a }))
  },
  singlePart: (f, from) =>
    from.flatMap((owner) => {
      const g = f.geometries[owner] as MultiLineString
      return g.type === 'MultiLineString' && g.coordinates.length > 1 ? [{ geometry: g, from: owner }] : []
    }),
  pointOnPoint: (f, from, to) => {
    const others = new Set(to)
    return pointsOf(f, from)
      .filter(({ at, owner }) => !f.dotted.get(at)!.some((o) => o !== owner && others.has(o)))
      .map(({ at, owner }) => ({ geometry: point(f, at), from: owner }))
  },
  disjointPoints: (f, from) => {
    const first = new Map<number, number>()
    return pointsOf(f, from).flatMap(({ at, owner }) => {
      const before = first.get(at)
      if (before === undefined) first.set(at, owner)
      return before === undefined ? [] : [{ geometry: point(f, at), from: before, to: owner }]
    })
  },
  noIntersectWith: (f, from, to) => [...together(f, from, to), ...meetings(f, from, to, false)],
  noTouchInteriorWith: (f, from, to) => [...together(f, from, to), ...meetings(f, from, to, true)],
  lineInside: (f, from, to) => {
    const tree = f.treeOf(to)
    const areas = new Set(to)
    return all(f, from).flatMap((course) =>
      runs(course, (step) => {
        if (usesAt(f, course, step).some((u) => areas.has(f.courses[u.course].owner))) return undefined
        const [a, b] = [f.places[course.at[step]], f.places[course.at[step + 1]]]
        const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        return tree.query(middle[0], middle[1], middle[0], middle[1]).some((o) => f.within(o, middle)) ? undefined : 1
      }).map((run) => ({ geometry: line(f.positions(run.at)), from: course.owner })),
    )
  },
  containsOnePoint: (f, from, to) => {
    const points = inside(f, to, from)
    const counts = new Map<number, number>()
    for (const { areas } of points) for (const a of areas) counts.set(a, (counts.get(a) ?? 0) + 1)
    return [
      ...from.filter((a) => counts.get(a) !== 1).map((a) => ({ geometry: f.geometries[a], from: a })),
      ...points.filter((p) => !p.areas.length).map(({ at, owner }) => ({ geometry: point(f, at), to: owner })),
    ]
  },
}

/**
 * Checks features against topology rules. Vertices within the tolerance of each other count as one place, and lines
 * go through the places they pass within it; the geometries themselves are not moved. All need one planar coordinate
 * system, with the tolerance in its units. Throws where an overlay of areas cannot be worked out: the areas are then
 * unchecked, not right.
 */
export function checkTopology(
  geometries: readonly Geometry[],
  rules: readonly TopologyRule[],
  tolerance: number,
): TopologyError[] {
  const f = facts(geometries, arrange(geometries, tolerance), tolerance)
  const fallen = f.owned.flatMap((courses, owner): TopologyError[] =>
    courses.length && courses.every((c) => f.courses[c].at.length < (f.courses[c].area ? 4 : 2))
      ? [{ rule: -1, geometry: geometries[owner], from: owner }]
      : [],
  )
  const out = new Set(fallen.map((e) => e.from))
  const stay = (list: readonly number[] = []) => (out.size ? list.filter((i) => !out.has(i)) : list)
  return [
    ...fallen,
    ...rules.flatMap(({ type, from, to }, rule) =>
      checks[type](f, stay(from), stay(to)).map((found) => ({ rule, ...found })),
    ),
  ]
}
