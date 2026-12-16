import { describe, expect, it } from 'vitest'
import { geometryBounds } from './geo.js'
import { isochroneContour, isochroneLines, type IsochroneEdge } from './isochrone.js'

const path: IsochroneEdge = {
  coordinates: [
    [0, 0],
    [0.001, 0],
    [0.001, 0.003],
  ],
  duration: 4,
  fromStart: 2,
}

describe('network isochrones', () => {
  it('cuts by distance along bends and honours directed arrival times', () => {
    expect(isochroneLines([path], 2).coordinates).toEqual([])
    const [line] = isochroneLines([path], 4).coordinates
    expect(line.slice(0, 2)).toEqual(path.coordinates.slice(0, 2))
    expect(line[2][1]).toBeCloseTo(0.001, 8)
    const [back] = isochroneLines([{ ...path, fromStart: undefined, fromEnd: 1 }], 2).coordinates
    expect(back[0]).toEqual(path.coordinates[2])
    expect(back[1][1]).toBeCloseTo(0.002, 8)
    expect(path.coordinates[0]).toEqual([0, 0])
  })

  it('keeps both ends of loops without filling an unreachable gap or double drawing', () => {
    const loop = { ...path, fromEnd: 2 }
    expect(isochroneLines([loop], 3).coordinates).toHaveLength(2)
    expect(isochroneLines([loop], 4).coordinates).toEqual([path.coordinates])
  })

  it('keeps zero costs distinct from missing or unreachable times', () => {
    const zero = { ...path, duration: 0, fromStart: 0 }
    expect(
      isochroneLines([zero, { ...zero, fromStart: Infinity }, { ...zero, fromStart: undefined }], 0).coordinates,
    ).toEqual([path.coordinates])
    expect(isochroneLines([path], NaN).coordinates).toEqual([])
  })

  it('draws closed geographic contours around separated paths, including long segments', () => {
    const lines = isochroneLines(
      [
        path,
        {
          ...path,
          coordinates: [
            [0.02, 0],
            [0.02, 0.01],
          ],
        },
      ],
      6,
    )
    const area = isochroneContour(lines, 20)
    expect(area.coordinates).toHaveLength(2)
    for (const [ring] of area.coordinates) expect(ring[0]).toEqual(ring.at(-1))
    const [west, south, east, north] = geometryBounds(area)!
    expect(west).toBeLessThan(0)
    expect(south).toBeLessThan(0)
    expect(east).toBeGreaterThan(0.02)
    expect(north).toBeGreaterThan(0.01)
    expect(isochroneContour(isochroneLines([], 1)).coordinates).toEqual([])
    expect(() => isochroneContour(lines, 0)).toThrow(RangeError)
  })
})
