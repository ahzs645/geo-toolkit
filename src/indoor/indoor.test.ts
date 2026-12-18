import { describe, it, expect } from 'vitest'
import {
  createIndoorRouter,
  createIndoorDirectory,
  openIndoorMapsDirectory,
  indoorOverview,
  floorJourney,
  distanceFromJourney,
  selectIndoorJourney,
  type IndoorPlace,
  type IndoorLink,
  type IndoorNetwork,
  type IndoorPolicy,
  type IndoorProjection,
  type IndoorRouteShape,
} from './index.js'

const policy: IndoorPolicy = { strictExclusions: ['low'], maxGradePercent: 8, maxGapMm: 2, minWidthMetres: 1 }
function link(from: number, to: number, metres: number, options: Partial<IndoorLink> = {}): IndoorLink {
  return { from, to, metres, kind: 'walk', access: 'public', ...options }
}
function office(links: IndoorLink[]): IndoorNetwork {
  return {
    vertices: [
      [0, 0],
      [1, 1],
      [1, 0],
      [2, 0],
      [3, 0],
    ],
    links,
    reference: 0,
    stops: ['front', 'landing', 'lobby', 'studio', 'desk'].map((key, vertex) => ({ key, entries: [{ vertex }] })),
  }
}
describe('independent indoor visitor graph', () => {
  it('preserves exact costs before breaking ties by turns, including reversed trips', () => {
    const links = [link(0, 1, 1), link(1, 3, 1), link(0, 2, 1), link(2, 3, 1)]
    const solve = createIndoorRouter(office(links), policy)
    expect(solve('front', 'studio', { mode: 'walk' })?.vertices).toEqual([0, 2, 3])
    expect(solve('studio', 'front', { mode: 'walk' })?.links).toEqual([3, 2])
    const shorter = createIndoorRouter(office([link(0, 1, 0.999), ...links.slice(1)]), policy)
    expect(shorter('front', 'studio', { mode: 'walk' })?.vertices).toEqual([0, 1, 3])
  })
  it('compares turns across a shared hallway and considers bends within each link', () => {
    const solve = createIndoorRouter(
      office([link(0, 2, 1, { via: [[0.4, 0.1]] }), link(0, 2, 1), link(2, 3, 1), link(3, 4, 1)]),
      policy,
    )
    expect(solve('front', 'desk', { mode: 'walk' })?.links).toEqual([1, 2, 3])
  })
  it('keeps restricted, unmarked and measured links closed except explicit measured walks', () => {
    const route = createIndoorRouter(
      office([
        link(0, 3, 0.1, { access: 'closed' }),
        link(0, 3, 0.2, { access: undefined }),
        link(0, 3, 2, { measuredOnly: true }),
      ]),
      policy,
    )
    for (const mode of ['walk', 'nosteps', 'strict'] as const) expect(route('front', 'studio', { mode })).toBeNull()
    expect(route('front', 'studio', { mode: 'walk', measured: true })?.metres).toBe(2)
    expect(route('front', 'studio', { mode: 'strict', measured: true })).toBeNull()
    expect(() => route('front', 'studio', { mode: 'staff' as 'walk' })).toThrow()
  })
  it('does not connect alternate entrances through a room and respects independent closures', () => {
    const graph = office([link(0, 1, 1), link(2, 3, 1)])
    graph.stops = [
      ...graph.stops,
      {
        key: 'exhibit',
        entries: [
          { vertex: 1, door: 'red' },
          { vertex: 2, door: 'green' },
        ],
      },
    ]
    const route = createIndoorRouter(graph, policy)
    expect(route('front', 'studio', { mode: 'walk' })).toBeNull()
    expect(route('exhibit', 'front', { mode: 'walk', closed: ['red'] })).toBeNull()
    expect(route('exhibit', 'studio', { mode: 'walk', closed: ['red'] })?.local).toBe(true)
    expect(route('exhibit', 'front', { mode: 'walk' })?.metres).toBe(1)
  })
  it('filters stairs, thresholds, flags, and uncertain lifts without changing other profiles', () => {
    const route = createIndoorRouter(
      office([
        link(0, 3, 2, { kind: 'stairs', connector: { id: 'steps' } }),
        link(0, 1, 2, { kind: 'door', thresholdMm: 30, tags: ['west'] }),
        link(1, 3, 2, { tags: ['low'] }),
        link(0, 3, 1, { kind: 'elevator', connector: { id: 'lift', uncertain: true } }),
      ]),
      policy,
    )
    expect(route('front', 'studio', { mode: 'walk' })?.metres).toBe(2)
    expect(route('front', 'studio', { mode: 'nosteps' })?.metres).toBe(4)
    expect(route('front', 'studio', { mode: 'nosteps', avoidSills: true })).toMatchObject({
      metres: 1,
      usesUncertainConnector: true,
      referenceViaUncertainConnector: false,
    })
    expect(route('front', 'studio', { mode: 'nosteps', closed: ['west', 'elevator'] })).toBeNull()
    expect(route('front', 'studio', { mode: 'strict' })).toBeNull()
    expect(route('landing', 'studio', { mode: 'strict' })).toBeNull()
  })
  it('reports uncertain access to an isolated section without inserting a lift ride', () => {
    const route = createIndoorRouter(
      office([link(0, 2, 1, { kind: 'elevator', connector: { id: 'L', uncertain: true } }), link(2, 3, 4)]),
      policy,
    )
    expect(route('lobby', 'studio', { mode: 'walk' })).toMatchObject({
      links: [1],
      metres: 4,
      local: false,
      usesUncertainConnector: false,
      referenceViaUncertainConnector: true,
    })
    expect(route('lobby', 'studio', { mode: 'walk', closed: ['L'] })).toMatchObject({
      local: true,
      usesUncertainConnector: false,
      referenceViaUncertainConnector: false,
    })
  })
  it('uses site ramp limits and rejects unknown clearances under strict checks', () => {
    const route = (gradePercent: number, widthMetres: number, gapMm?: number) =>
      createIndoorRouter(
        office([link(0, 3, 3, { kind: 'ramp', connector: { id: 'incline', gradePercent, widthMetres, gapMm } })]),
        policy,
      )('front', 'studio', { mode: 'strict' })
    expect(route(8, 1, 2)?.metres).toBe(3)
    expect(route(8.1, 1, 2)).toBeNull()
    expect(route(8, 0.9, 2)).toBeNull()
    expect(route(8, 1, 3)).toBeNull()
    expect(route(8, 1)).toBeNull()
  })
  it('rejects invalid measurements and missing connector identities before searching', () => {
    for (const e of [link(2, 5, 1), link(0, 1, 0), link(0, 1, NaN), link(0, 1, 1, { kind: 'elevator' })])
      expect(() => createIndoorRouter(office([e]), policy)).toThrow()
  })
})
describe('alternate directory, levels and entrance connections', () => {
  const rooms: IndoorPlace[] = [
    { key: 'one', name: 'Gallery', description: 'Café', floor: 'G', local: [4, 5] },
    { key: 'two', name: 'Gallery', description: 'Library', floor: 'G', local: [8, 9] },
  ]
  it('searches a second venue and requires a provider decision for repeated labels', () => {
    const directory = createIndoorDirectory(rooms)
    expect(directory.search('cafe')[0].key).toBe('one')
    expect(directory.pick('Gallery', 'G')).toBeUndefined()
    const source = openIndoorMapsDirectory(rooms, ['A', 'A'], [{ number: 'A', floor: 'G', key: 'two' }], () => [
      'two',
      'missing',
      'two',
    ])
    expect(source.pick('A', 'G')).toBe(rooms[1])
    expect(source.search('gallery')).toEqual([rooms[1]])
    expect(() => openIndoorMapsDirectory(rooms, ['A', 'A'], [{ number: 'A', floor: 'attic', key: 'one' }])).toThrow()
  })
  it('clips the floor path at every transfer and preserves bends in the full overview', () => {
    const path: IndoorRouteShape = {
      nodes: [1, 1, 2, 1, 1].map((levelId, i) => ({ levelId, pointFeet: [i, 0, 0] })),
      edges: [0, 1, 2, 3].map((i) => ({
        pointsFeet: [
          [i, 0, 0],
          [i + 0.5, 1, 0],
          [i + 1, 0, 0],
        ],
      })),
    }
    const projection: IndoorProjection<string> = {
      floorOf: (id) => (id === 1 ? 'G' : 'Loft'),
      project: (p) => [p[0], p[2], p[1]],
    }
    const floor = floorJourney(path, 'G', projection)
    expect(floor.segments).toHaveLength(2)
    expect(floor.stops.map((s) => s.label)).toEqual(['A', 'To Loft', 'From Loft', 'B'])
    expect(indoorOverview(path, projection)).toHaveLength(9)
  })
  it('measures on plan how far a room is from the walk on its floor', () => {
    const walk = {
      segments: [
        [
          [0, 0, 0],
          [10, 0, 0],
          [10, 5, 10],
        ] as [number, number, number][],
      ],
      stops: [{ label: 'A', point: [0, 0, 0] as [number, number, number] }],
    }
    expect(distanceFromJourney(walk, [5, 40, 3])).toBeCloseTo(3)
    expect(distanceFromJourney(walk, [14, 0, 13])).toBeCloseTo(5)
    expect(distanceFromJourney({ segments: [], stops: [] }, [0, 0, 0])).toBeUndefined()
  })
  it('chooses distinct entrances by review priority and combined cost', () => {
    const starts = [
      { stop: 'a', entrance: 'left', metres: 2 },
      { stop: 'b', entrance: 'right', metres: 3 },
    ]
    const ends = [
      { stop: 'c', entrance: 'left', metres: 1 },
      { stop: 'd', entrance: 'east', metres: 2 },
    ]
    const best = selectIndoorJourney(starts, ends, (a, b) => ({
      walk: a + b,
      metres: b === 'c' ? 1 : 5,
      priority: a === 'a' ? 0 : 1,
    }))
    expect(best).toMatchObject({ walk: 'ad', metres: 9 })
    expect(selectIndoorJourney(starts, ends, () => null)).toBeUndefined()
  })
})
