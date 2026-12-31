// SPDX-License-Identifier: Apache-2.0
// Adapted from OpenIndoorMaps floor projection with caller-defined geometry and level grouping.
export type IndoorPoint = [number, number, number]
export interface IndoorRouteShape {
  nodes: readonly { levelId: number; pointFeet: IndoorPoint; roomKey?: string }[]
  edges: readonly { pointsFeet: IndoorPoint[]; kind?: string }[]
}
export interface IndoorProjection<F extends string> {
  floorOf: (level: number) => F
  project: (point: number[], floor: F) => IndoorPoint
}
/** Do not draw a line through a floor between a departure and a later return. */
export function floorJourney<F extends string>(
  path: IndoorRouteShape,
  floor: F,
  { floorOf, project }: IndoorProjection<F>,
) {
  if (path.nodes.length !== path.edges.length + 1) throw new Error('Invalid indoor route shape')
  const floors = path.nodes.map((n) => floorOf(n.levelId))
  const segments = path.edges.flatMap((edge, i) =>
    floors[i] === floor && floors[i + 1] === floor ? [edge.pointsFeet.map((p) => project(p, floor))] : [],
  )
  const stops = path.nodes.flatMap((node, i) => {
    if (floors[i] !== floor) return []
    const prev = floors[i - 1],
      next = floors[i + 1]
    const label = !prev ? 'A' : !next ? 'B' : next !== floor ? 'To ' + next : prev !== floor ? 'From ' + prev : ''
    if (!label) return []
    const lift = path.edges[i - 1]?.kind === 'elevator' || path.edges[i]?.kind === 'elevator'
    return [{ label, point: project(node.pointFeet, floor), ...(lift ? { lift: true } : {}) }]
  })
  return { segments, stops }
}
/** Metres on plan from a point to the walk shown on a floor, or undefined when none of it is there. */
export function distanceFromJourney(
  { segments, stops }: Pick<ReturnType<typeof floorJourney>, 'segments' | 'stops'>,
  [x, , z]: Readonly<IndoorPoint>,
) {
  let near: number | undefined
  for (const line of [...segments, ...stops.map((s) => [s.point])])
    line.forEach(([bx, , bz], i) => {
      const [ax, , az] = line[Math.max(0, i - 1)]
      const [dx, dz] = [bx - ax, bz - az]
      const along = dx || dz ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz))) : 0
      near = Math.min(near ?? Infinity, Math.hypot(x - ax - along * dx, z - az - along * dz))
    })
  return near
}
export function indoorOverview<F extends string>(
  path: IndoorRouteShape,
  { floorOf, project }: IndoorProjection<F>,
): [number, number][] {
  if (path.nodes.length !== path.edges.length + 1) throw new Error('Invalid indoor route shape')
  const floor = floorOf(path.nodes[0].levelId)
  const points = path.edges.length
    ? path.edges.flatMap((e, i) => e.pointsFeet.slice(i ? 1 : 0))
    : [path.nodes[0].pointFeet]
  return points.map((p) => {
    const [x, , z] = project(p, floor)
    return [x, z]
  })
}
