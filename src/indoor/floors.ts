// SPDX-License-Identifier: Apache-2.0
// Adapted from OpenIndoorMaps floor projection with caller-defined geometry and level grouping.
export type IndoorPoint = [number, number, number]
export interface IndoorRouteShape {
  nodes: readonly { levelId: number; pointFeet: IndoorPoint }[]
  edges: readonly { pointsFeet: IndoorPoint[] }[]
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
    return label ? [{ label, point: project(node.pointFeet, floor) }] : []
  })
  return { segments, stops }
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
