import { describe, expect, it } from 'vitest'
import {
  catchmentPolygon,
  delineateCatchment,
  delineateWatersheds,
  downstream,
  drainageCellCentre,
  drainageCellIndexAt,
  extractStreams,
  fillDepressions,
  flowAccumulation,
  flowDirections,
  MISSING,
  OUTLET,
  snapPourPoint,
  upstreamMask,
  type DrainageCoordinate,
  type DrainageSurface,
} from './index.js'

const identity = (xy: DrainageCoordinate) => xy
const base: DrainageSurface = {
  origin: [0, 8],
  width: 5,
  height: 5,
  cellM: 2,
  values: new Float64Array([9, 8, 8, 8, 9, 8, 7, 5, 7, 8, 7, 6, 2, 6, 7, 5, 4, 4, 4, 5, 4, 3, 1, 3, 4]),
}

describe('D8 surface drainage', () => {
  it('preserves the original square-grid routing, areas, stream geometry and catchment exactly', () => {
    // Snapshot from the original standalone implementation before extraction.
    const { filled, depth } = fillDepressions(base)
    expect(base.values[12]).toBe(2)
    expect(filled.origin).not.toBe(base.origin)
    expect(filled.values[12]).toBe(4.00001)
    expect(depth.filter(Boolean)).toStrictEqual(new Float64Array([4.00001 - 2]))
    const directions = flowDirections(filled)
    expect(directions).toStrictEqual(
      new Int8Array([1, 1, 2, 3, 3, 1, 1, 2, 3, 3, 1, 2, 2, 2, 3, 1, 1, 2, 3, 3, 0, 0, -1, 4, 4]),
    )
    const areas = flowAccumulation(directions, base)
    expect(areas).toStrictEqual(
      new Float64Array([4, 4, 4, 4, 4, 4, 8, 16, 8, 4, 4, 8, 36, 8, 4, 4, 16, 40, 16, 4, 4, 12, 100, 12, 4]),
    )
    expect(extractStreams(areas, directions, base, identity, { thresholdM2: 36 })).toStrictEqual({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { id: 'stream-1', areaHa: 0.01, lengthM: 4 },
          geometry: {
            type: 'LineString',
            coordinates: [
              [4, 4],
              [4, 2],
              [4, 0],
            ],
          },
        },
      ],
    })
    const result = delineateCatchment(
      base,
      directions,
      areas,
      { coordinate: [4.1, 2], surface: 'existing', snapRadiusM: 0 },
      identity,
      identity,
    )
    expect(result.outletCell).toBe(17)
    expect(result.snappedCoordinate).toEqual([4, 2])
    expect(result.feature.properties).toStrictEqual({
      id: 'catchment',
      role: 'catchment',
      surface: 'existing',
      cells: 10,
      areaHa: 0.004,
      outlet: [4, 2],
      touchesGridEdge: true,
      touchesNoData: false,
      truncated: true,
    })
    expect(result.feature.geometry).toStrictEqual({
      type: 'Polygon',
      coordinates: [
        [
          [-1, 9],
          [-1, 7],
          [1, 7],
          [1, 5],
          [3, 5],
          [3, 1],
          [5, 1],
          [5, 5],
          [7, 5],
          [7, 7],
          [9, 7],
          [9, 9],
          [-1, 9],
        ],
      ],
    })
  })

  it('uses both spacings for slopes, ground area, stream lengths, snapping and polygons', () => {
    const grid: DrainageSurface = {
      origin: [0, 4],
      cellM: 3,
      cellHeightM: 4,
      width: 2,
      height: 2,
      values: new Float64Array([10, 6, 5, 9]),
    }
    // East drops 4 m per 3 m of travel, steeper than the 5 m drop south over 4 m.
    expect(flowDirections(grid)[0]).toBe(0)
    expect(flowDirections({ ...grid, cellHeightM: 3 })[0]).toBe(2)
    expect(drainageCellCentre(grid, 3)).toEqual([3, 0])
    expect(drainageCellIndexAt(grid, 3, 1.9)).toBe(3)
    const dirs = new Int8Array([1, 2, 0, OUTLET])
    const acc = flowAccumulation(dirs, grid)
    expect([...acc]).toEqual([12, 12, 12, 48])
    expect(
      extractStreams(acc, dirs, grid, identity, { thresholdM2: 12, minLengthM: 0 }).features.map(
        (f) => f.properties.lengthM,
      ),
    ).toEqual([5, 4, 3])
    expect(snapPourPoint(grid, dirs, acc, [3, 4], 3.9).cell).toBe(1)
    expect(snapPourPoint(grid, dirs, acc, [3, 4], 4)).toEqual({ cell: 3, distanceM: 4 })
    const basins = delineateWatersheds(grid, dirs, identity, { minAreaHa: 0.004 })
    expect(basins.features[0].properties.areaHa).toBe(0.0048)
    expect(basins.features[0].geometry).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [-1.5, 6],
          [-1.5, -2],
          [4.5, -2],
          [4.5, 6],
          [-1.5, 6],
        ],
      ],
    })
  })

  it('counts each supported cell once at the terminal outlets and flags contact with gaps', () => {
    const values = new Float64Array(25).fill(7)
    values[12] = NaN
    const { filled, depth } = fillDepressions({ ...base, values })
    const dirs = flowDirections(filled)
    const acc = flowAccumulation(dirs, filled)
    expect(depth[12]).toBeNaN()
    expect(dirs[12]).toBe(MISSING)
    expect(acc[12]).toBe(0)
    let total = 0
    for (let i = 0; i < dirs.length; i++) {
      const j = downstream(dirs, 5, i)
      if (j >= 0) expect(filled.values[j]).toBeLessThan(filled.values[i])
      if (dirs[i] === OUTLET) total += acc[i]
    }
    expect(total).toBe(24 * 4)
    const local = catchmentPolygon(base, dirs, upstreamMask(base, dirs, 6), 6, identity)
    expect(local.properties).toMatchObject({ touchesGridEdge: false, touchesNoData: true, truncated: true })
    expect(() => snapPourPoint(base, dirs, acc, [4, 4], 0)).toThrow(/no sampled terrain/)
    const empty = { ...base, values: new Float64Array(25).fill(NaN) }
    expect(flowDirections(fillDepressions(empty).filled).every((d) => d === MISSING)).toBe(true)
  })

  it('rejects malformed grids, cyclic directions and east-west wrap between rows', () => {
    expect(() => fillDepressions({ ...base, cellHeightM: 0 })).toThrow(/grid/)
    expect(() => flowDirections({ ...base, width: 10 })).toThrow(/grid/)
    expect(() => flowAccumulation(new Int8Array([0, 4]), { width: 2, cellM: 1 })).toThrow(/cycle/)
    expect(() => flowAccumulation(new Int8Array([-1, 0, -1, -1]), { width: 2, cellM: 1 })).toThrow(/outside/)
    expect(() => flowAccumulation(new Int8Array([0, MISSING]), { width: 2, cellM: 1 })).toThrow(/outside/)
  })
})
