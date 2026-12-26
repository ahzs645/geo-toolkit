import type { Geometry, Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import { planarArea, type Surface } from './geometry'
import { addShared, moveShared, removeShared, reshapeShared, topologyGraph } from './map-topology'

const ring = (...coordinates: Position[]): Geometry => ({
  type: 'Polygon',
  coordinates: [[...coordinates, coordinates[0]]],
})
const area = (g: Geometry) => planarArea(g as Surface)
// Two squares side by side. The left one has a corner on the shared side that the right one lacks.
const left = ring([0, 0], [4, 0], [4, 2], [4, 4], [0, 4])
const right = ring([4, 0], [8, 0], [8, 4], [4, 4])
const road: Geometry = { type: 'LineString', coordinates: [[4, 0], [4, 4], [4, 9]] } // prettier-ignore
const shapes = { left, right, road }

describe('the map topology', () => {
  it('has a node where the features on a line change, and an edge between two of them', () => {
    const { nodes, edges } = topologyGraph(shapes, 0.001)
    expect(nodes.map((n) => n.at).sort()).toEqual([[4, 0], [4, 4], [4, 9]]) // prettier-ignore
    const shared = edges.find((e) => e.members.length === 3)!
    expect(shared.path.slice().sort()).toEqual([[4, 0], [4, 2], [4, 4]]) // prettier-ignore
    expect(edges.map((e) => e.members.join('+')).sort()).toEqual(['left', 'left+right+road', 'right', 'road'])
    // Lines that cross without a corner have a node there, and a lone ring where it starts.
    const cross = topologyGraph({ a: { type: 'LineString', coordinates: [[0, 0], [4, 4]] }, b: { type: 'LineString', coordinates: [[0, 4], [4, 0]] } }, 0.001) // prettier-ignore
    expect([cross.nodes.length, cross.edges.length]).toEqual([5, 4])
    expect(topologyGraph({ left }, 0.001)).toMatchObject({ nodes: [{ at: [0, 0] }], edges: [{ members: ['left'] }] })
  })
  it('moves a shared corner in every feature, and gives one to those that only pass it', () => {
    const now = moveShared(shapes, [{ from: [4, 2], to: [5, 2] }], 0.001)
    // The triangle 4,0 5,2 4,4 changes hands: 2 of 16.
    expect([area(now.left), area(now.right)]).toEqual([18, 14])
    expect((now.road as { coordinates: unknown }).coordinates).toEqual([[4, 0], [5, 2], [4, 4], [4, 9]]) // prettier-ignore
    const node = moveShared(shapes, [{ from: [4, 4], to: [4, 5] }], 0.001)
    expect(Object.keys(node)).toEqual(['left', 'right', 'road'])
    expect([area(node.left), area(node.right)]).toEqual([18, 18])
    // A whole edge.
    const edge = moveShared(shapes, [[4, 0], [4, 2], [4, 4]].map(([x, y]) => ({ from: [x, y], to: [x + 1, y] })), 0.001) // prettier-ignore
    expect([area(edge.left), area(edge.right)]).toEqual([20, 12])
    expect(() => moveShared(shapes, [{ from: [4, 2], to: [9, 2] }], 0.001)).toThrow('Edit operation failed')
  })
  it('leaves the features that are not there as they are, and heights where they were', () => {
    const high: Geometry = { type: 'LineString', coordinates: [[0, 0, 10], [4, 0, 20]] } // prettier-ignore
    const now = moveShared({ high, right }, [{ from: [1, 0], to: [1, 1] }], 0.001)
    expect(now).toEqual({ high: { type: 'LineString', coordinates: [[0, 0, 10], [1, 1, 12.5], [4, 0, 20]] } }) // prettier-ignore
  })
  it('adds and removes a corner everywhere', () => {
    const more = addShared(shapes, [4, 1], 0.001)
    expect(Object.keys(more)).toEqual(['left', 'right', 'road'])
    expect(area(more.right)).toBe(16)
    expect(Object.keys(addShared(shapes, [4, 2], 0.001))).toEqual(['right', 'road'])
    expect(removeShared(shapes, [4, 2], 0.001)).toEqual({ left: ring([0, 0], [4, 0], [4, 4], [0, 4]) })
    expect(area(removeShared({ left, right }, [4, 4], 0.001).right)).toBe(8)
    expect(() => removeShared(shapes, [4, 0], 0.001)).toThrow('end of a line')
    // The place a ring starts at.
    expect(area(removeShared({ left }, [0, 0], 0.001).left)).toBe(8)
  })
  it('reshapes a shared edge once for all', () => {
    const shared = topologyGraph(shapes, 0.001).edges.find((e) => e.members.length === 3)!
    // In at 4,1 out to 6 and back at 4,3: 2 x 2 changes hands.
    const now = reshapeShared(shapes, shared.path, { type: 'LineString', coordinates: [[3, 1], [6, 1], [6, 3], [3, 3]] }, 0.001) // prettier-ignore
    expect([area(now.left), area(now.right)]).toEqual([20, 12])
    expect((now.road as { coordinates: Position[] }).coordinates).toEqual([[4, 0], [4, 1], [6, 1], [6, 3], [4, 3], [4, 4], [4, 9]]) // prettier-ignore
    expect(() => reshapeShared(shapes, shared.path, { type: 'LineString', coordinates: [[3, 1], [6, 1]] }, 0.001)).toThrow('at least twice') // prettier-ignore
  })
})
