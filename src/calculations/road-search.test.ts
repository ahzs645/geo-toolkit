import { describe, expect, it } from 'vitest'
import { distanceKm } from './geo.js'
import {
  decodeRoadNetwork,
  encodeRoadNetwork,
  nearestRoadNode,
  roadRouteLine,
  type RoadNetwork,
} from './road-network.js'
import { roadRoutes, roadSearchTree, roadSearchWave, treeRoute } from './road-search.js'

type Point = [number, number]
const spots: Point[] = [
  [-122, 54],
  [-121.9, 54.02],
  [-121.8, 54],
  [-121.9, 53.97],
  [-122, 53.9],
  [-121.85, 53.975],
]
/** Two ways from node 0 to node 2, over node 1 and (a little longer) nodes 3 and 5; node 4 is a dead end. */
function build(): RoadNetwork {
  const link = (from: number, to: number, bend?: Point) => {
    const points = [spots[from], ...(bend ? [bend] : []), spots[to]]
    const lengthMetres = points.slice(1).reduce((sum, p, i) => sum + distanceKm(points[i], p) * 1000, 0)
    return {
      from,
      to,
      lengthMetres,
      roadClass: 0,
      name: 1,
      flags: from,
      points,
      elevations: points.map((_, i) => 600 + i),
    }
  }
  const bytes = encodeRoadNetwork({
    nodes: spots.flat(),
    edges: [link(0, 1), link(2, 1, [-121.85, 54.012]), link(0, 3), link(3, 5), link(0, 4), link(5, 2)],
    classes: ['highway'],
    names: ['', 'Yellowhead Highway'],
    meta: { source: 'test' },
  })
  return decodeRoadNetwork(bytes.buffer as ArrayBuffer)
}
const network = build()
const metres = (arc: number) => network.edgeLength[arc >> 1]

describe('road networks', () => {
  it('reads back what it wrote', () => {
    expect(network.nodeCount).toBe(6)
    expect(network.edgeCount).toBe(6)
    expect(network.names[network.edgeName[1]]).toBe('Yellowhead Highway')
    expect([...network.edgeFlags]).toEqual([0, 2, 0, 3, 0, 5])
    expect([...network.points.slice(network.pointStart[1] * 2, network.pointStart[2] * 2)]).toEqual([
      -121.8, 54, -121.85, 54.012, -121.9, 54.02,
    ])
    expect([...(network.elevations as Int16Array)].slice(0, 5)).toEqual([600, 601, 600, 601, 602])
    expect(network.meta).toEqual({ source: 'test' })
  })

  it('refuses other files', () => {
    expect(() => decodeRoadNetwork(new Uint8Array([1, 0, 0, 0, 65]).buffer)).toThrow('not a road network')
    expect(() => decodeRoadNetwork(new ArrayBuffer(0))).toThrow('not a road network')
  })

  it('finds the nearest junction, leaving some out when told', () => {
    expect(nearestRoadNode(network, [-122.001, 54])?.node).toBe(0)
    expect(nearestRoadNode(network, [-122.001, 54], (node) => node > 0)?.node).not.toBe(0)
  })

  it('draws a route through edges in either direction, with one distance a point', () => {
    const line = roadRouteLine(network, [0, 3])
    expect(line.coordinates).toEqual([spots[0], spots[1], [-121.85, 54.012], spots[2]])
    expect(line.elevations).toEqual([600, 601, 601, 600])
    expect(line.distances.at(-1)).toBeCloseTo(network.edgeLength[0] + network.edgeLength[1], 0)
  })
})

describe('road searches', () => {
  it('finds the lowest cost both ways round', () => {
    const forward = roadSearchTree(network, 0, metres)
    const backward = roadSearchTree(network, 2, metres, { backwards: true })
    expect(forward.cost[2]).toBeCloseTo(backward.cost[0], 6)
    expect(treeRoute(network, forward, 2)).toEqual([0, 3])
    expect(treeRoute(network, backward, 0, true)).toEqual([0, 3])
  })

  it('charges an arc by its own direction', () => {
    // Node 1 to node 2 is edge 1 backwards (arc 3); close only that.
    const oneWay = (arc: number) => (arc === 3 ? Infinity : metres(arc))
    expect(roadRoutes(network, 0, 2, oneWay).routes[0].arcs).toEqual([4, 6, 10])
    expect(roadRoutes(network, 2, 0, oneWay).routes[0].arcs).toEqual([2, 1])
  })

  it('offers the other way round as an alternative and never the dead end', () => {
    const { routes } = roadRoutes(network, 0, 2, metres)
    expect(routes.map((route) => route.arcs)).toEqual([
      [0, 3],
      [4, 6, 10],
    ])
    expect(roadRoutes(network, 0, 2, metres, { maxStretch: 1.001 }).routes).toHaveLength(1)
  })

  it('has no routes where nothing connects', () => {
    const search = roadRoutes(network, 0, 2, () => Infinity)
    expect(search.routes).toEqual([])
    expect(roadSearchWave(network, search, metres).times).toHaveLength(0)
  })

  it('spreads a wave from both ends that meets halfway', () => {
    const wave = roadSearchWave(network, roadRoutes(network, 0, 2, metres), metres)
    expect(wave.positions).toHaveLength(wave.times.length * 2)
    const starts = [...wave.times].filter((_, i) => i % 2 === 0)
    expect(starts.filter((t) => t === 0).length).toBeGreaterThanOrEqual(4)
    expect(Math.max(...starts)).toBeLessThan(1)
    for (let i = 0; i < wave.times.length; i += 2) expect(wave.times[i + 1]).toBeGreaterThan(wave.times[i])
  })
})
