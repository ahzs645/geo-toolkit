import { describe, expect, it } from 'vitest'
import { buildQueenContiguity, weightsForValues, type ContiguityRegion } from './contiguity.js'

type Square = [number, number, number, number]

function polygon(...rings: number[][][]): GeoJSON.Polygon {
  return { type: 'Polygon', coordinates: rings }
}

function box([x0, y0, x1, y1]: Square): number[][] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
    [x0, y0],
  ]
}

/** Neighbour ids per region id, for readable assertions. */
function neighbourIds(regions: ContiguityRegion[], toleranceMeters?: number): Record<string, string[]> {
  const graph = buildQueenContiguity(regions, { toleranceMeters })
  return Object.fromEntries(graph.ids.map((id, i) => [id, graph.neighbors[i].map((j) => graph.ids[j])]))
}

// About 1.1 m of longitude at 54° N is 1.7e-5 degrees; the tests sit near Prince George.
const LON = -122.75
const LAT = 53.9
const D = 0.01

describe('buildQueenContiguity', () => {
  it('links a shared edge and a shared corner, and nothing else', () => {
    const regions: ContiguityRegion[] = [
      { id: 'a', geometry: polygon(box([LON, LAT, LON + D, LAT + D])) },
      { id: 'edge', geometry: polygon(box([LON + D, LAT, LON + 2 * D, LAT + D])) },
      { id: 'corner', geometry: polygon(box([LON + D, LAT + D, LON + 2 * D, LAT + 2 * D])) },
      { id: 'apart', geometry: polygon(box([LON + 3 * D, LAT, LON + 4 * D, LAT + D])) },
    ]
    expect(neighbourIds(regions)).toEqual({
      a: ['edge', 'corner'],
      edge: ['a', 'corner'],
      corner: ['a', 'edge'],
      apart: [],
    })
    expect(buildQueenContiguity(regions).islands).toEqual(['apart'])
  })

  it('links a T-junction, where one side of the edge has a vertex the other lacks', () => {
    // The tall rectangle has no vertex where the two small squares meet beside it.
    const regions: ContiguityRegion[] = [
      { id: 'tall', geometry: polygon(box([LON, LAT, LON + D, LAT + 2 * D])) },
      { id: 'lower', geometry: polygon(box([LON + D, LAT, LON + 2 * D, LAT + D])) },
      { id: 'upper', geometry: polygon(box([LON + D, LAT + D, LON + 2 * D, LAT + 2 * D])) },
    ]
    expect(neighbourIds(regions, 0)).toEqual({
      tall: ['lower', 'upper'],
      lower: ['tall', 'upper'],
      upper: ['tall', 'lower'],
    })
  })

  it('links a partly overlapping edge with no shared vertex', () => {
    const regions: ContiguityRegion[] = [
      { id: 'left', geometry: polygon(box([LON, LAT, LON + D, LAT + D])) },
      { id: 'shifted', geometry: polygon(box([LON + D, LAT + D / 2, LON + 2 * D, LAT + 1.5 * D])) },
    ]
    expect(neighbourIds(regions, 0)).toEqual({ left: ['shifted'], shifted: ['left'] })
  })

  it('snaps a sliver gap within the tolerance and no wider', () => {
    // A gap of about 1.1 m between the two squares.
    const gap = 1.1 / (111_320 * Math.cos((LAT * Math.PI) / 180))
    const regions: ContiguityRegion[] = [
      { id: 'a', geometry: polygon(box([LON, LAT, LON + D, LAT + D])) },
      { id: 'b', geometry: polygon(box([LON + D + gap, LAT, LON + 2 * D, LAT + D])) },
    ]
    expect(neighbourIds(regions, 0.5)).toEqual({ a: [], b: [] })
    expect(neighbourIds(regions, 2)).toEqual({ a: ['b'], b: ['a'] })
  })

  it('reads every part of a MultiPolygon and the rings of a hole', () => {
    const regions: ContiguityRegion[] = [
      // Its second part, far from the first, touches 'east'.
      {
        id: 'multi',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [[box([LON, LAT, LON + D, LAT + D])], [box([LON + 5 * D, LAT, LON + 6 * D, LAT + D])]],
        },
      },
      { id: 'east', geometry: polygon(box([LON + 6 * D, LAT, LON + 7 * D, LAT + D])) },
      // A ring with a hole, and the region that fills the hole.
      {
        id: 'donut',
        geometry: polygon(
          box([LON, LAT + 3 * D, LON + 3 * D, LAT + 6 * D]),
          box([LON + D, LAT + 4 * D, LON + 2 * D, LAT + 5 * D]),
        ),
      },
      { id: 'filling', geometry: polygon(box([LON + D, LAT + 4 * D, LON + 2 * D, LAT + 5 * D])) },
    ]
    expect(neighbourIds(regions)).toEqual({ multi: ['east'], east: ['multi'], donut: ['filling'], filling: ['donut'] })
  })

  it('reaches along a long edge whose neighbour has only short segments', () => {
    // One straight 40-cell edge against forty small squares: the long segment crosses
    // many grid cells, so it must be found from every one of them.
    const regions: ContiguityRegion[] = [
      {
        id: 'long',
        geometry: polygon([
          [LON, LAT],
          [LON + 40 * D, LAT + 40 * D],
          [LON + 40 * D, LAT + 41 * D],
          [LON, LAT],
        ]),
      },
    ]
    for (let k = 0; k < 40; k += 1) {
      // Each small triangle has a vertex on the long diagonal.
      regions.push({
        id: `t${k}`,
        geometry: polygon([
          [LON + (k + 0.5) * D, LAT + (k + 0.5) * D],
          [LON + (k + 0.6) * D, LAT + (k + 0.2) * D],
          [LON + (k + 0.7) * D, LAT + (k + 0.3) * D],
          [LON + (k + 0.5) * D, LAT + (k + 0.5) * D],
        ]),
      })
    }
    const graph = buildQueenContiguity(regions, { toleranceMeters: 0.01 })
    expect(graph.neighbors[0]).toHaveLength(40)
  })
})

describe('weightsForValues', () => {
  it('drops missing values and reports regions they leave without a neighbour', () => {
    const regions: ContiguityRegion[] = [
      { id: 'a', geometry: polygon(box([LON, LAT, LON + D, LAT + D])) },
      { id: 'b', geometry: polygon(box([LON + D, LAT, LON + 2 * D, LAT + D])) },
      { id: 'c', geometry: polygon(box([LON + 2 * D, LAT, LON + 3 * D, LAT + D])) },
      { id: 'd', geometry: polygon(box([LON + 3 * D, LAT, LON + 4 * D, LAT + D])) },
      { id: 'e', geometry: polygon(box([LON + 4 * D, LAT, LON + 5 * D, LAT + D])) },
    ]
    const graph = buildQueenContiguity(regions)
    const weights = weightsForValues(graph, [
      { id: 'a', value: 1 },
      { id: 'b', value: 2 },
      { id: 'c', value: Number.NaN },
      { id: 'd', value: 4 },
      { id: 'e', value: 5 },
      { id: 'unknown', value: 6 },
    ])
    expect(weights.ids).toEqual(['a', 'b', 'd', 'e'])
    expect(weights.neighbors).toEqual([[1], [0], [3], [2]])
    expect(weights.missing).toEqual(['c', 'unknown'])
    expect(weights.islands).toEqual([])

    const lonely = weightsForValues(graph, [
      { id: 'a', value: 1 },
      { id: 'c', value: 3 },
      { id: 'd', value: 4 },
    ])
    expect(lonely.islands).toEqual(['a'])
    expect(lonely.ids).toEqual(['c', 'd'])
  })
})
