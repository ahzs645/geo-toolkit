import { describe, expect, it } from 'vitest'
import { haversineKm } from '../calculations/geo.js'
import { buildingFloorCount, siteLineLengthM, summarizeBuildings } from './metrics.js'
import type { StudyBuilding } from './types.js'

const site: GeoJSON.Polygon = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
      [0, 0.01],
      [0, 0],
    ],
    [
      [0.004, 0.004],
      [0.004, 0.006],
      [0.006, 0.006],
      [0.006, 0.004],
      [0.004, 0.004],
    ],
  ],
}

function building(values: Partial<StudyBuilding> = {}): StudyBuilding {
  return {
    id: 'A',
    name: 'A',
    source: 'Example',
    footprintM2: 100,
    geometry: site,
    floors: null,
    heightM: null,
    use: null,
    ...values,
  }
}

describe('buildingFloorCount', () => {
  it('preserves reported floors and rounds a height only with a valid assumption', () => {
    expect(buildingFloorCount(building({ floors: 3, heightM: 21 }), 0)).toBe(3)
    expect(buildingFloorCount(building({ heightM: 8 }), 3.2)).toBe(3)
    expect(buildingFloorCount(building({ heightM: 1 }), 3.2)).toBe(1)
    expect(buildingFloorCount(building({ heightM: 8 }), -3)).toBeNull()
    expect(buildingFloorCount(building({ floors: 0, heightM: Infinity }), 3)).toBeNull()
    expect(buildingFloorCount(building({ floors: 1.5 }), 3)).toBeNull()
  })
})

describe('summarizeBuildings', () => {
  it('keeps incomplete floors and heights distinct, counting only positive intersections', () => {
    const records = [
      building({ floors: 3, use: 'A' }),
      building({ footprintM2: 150, heightM: 6, use: 'B' }),
      building({ footprintM2: 50 }),
      building({ footprintM2: 0, floors: 100 }),
      building({ footprintM2: NaN }),
    ]
    const summary = summarizeBuildings(records, 1_000, 3)
    expect(summary).toMatchObject({
      count: 3,
      footprintM2: 300,
      floorAreaM2: 600,
      coverage: 0.3,
      far: 0.6,
      layers: 2.4,
      knownFloors: 1,
      estimatedFloors: 1,
      missingFloors: 1,
      heightCount: 1,
      meanHeightM: 6,
      maxHeightM: 6,
      mix: 1,
    })
    expect(summary.byUse).toEqual([
      { use: 'B', count: 1, footprintM2: 150, floorAreaM2: 300, missingFloors: 0 },
      { use: 'A', count: 1, footprintM2: 100, floorAreaM2: 300, missingFloors: 0 },
      { use: null, count: 1, footprintM2: 50, floorAreaM2: 0, missingFloors: 1 },
    ])
    expect(summarizeBuildings(records, 1_000, 6).floorAreaM2).toBe(450)
    expect(records[1].floors).toBeNull()
  })

  it('distinguishes an empty site from missing measurements and a missing denominator', () => {
    expect(summarizeBuildings([], 100, 3)).toMatchObject({ count: 0, coverage: 0, far: 0, layers: null })
    expect(summarizeBuildings([building()], 200, 3)).toMatchObject({
      count: 1,
      coverage: 0.5,
      missingFloors: 1,
      layers: null,
      far: null,
      meanHeightM: null,
      maxHeightM: null,
      mix: null,
    })
    expect(summarizeBuildings([building({ floors: 1 })], 0, 3)).toMatchObject({
      coverage: null,
      far: null,
      floorAreaM2: 100,
      layers: 1,
    })
  })

  it('keeps overlaps and excludes unknown uses from normalized entropy', () => {
    const records = [
      building({ use: ' Shop  ', floors: 1 }),
      building({ use: 'shop', floors: 2 }),
      building({ use: '  ', floors: 1 }),
    ]
    const one = summarizeBuildings(records, 200, 3)
    expect(one.coverage).toBe(1.5)
    expect(one.byUse[0]).toMatchObject({ use: 'Shop', count: 2, floorAreaM2: 300 })
    expect(one.mix).toBe(0)
    const two = summarizeBuildings([...records, building({ use: 'Library', floors: 1 })], 200, 3)
    expect(two.mix).toBeCloseTo(-0.75 * Math.log2(0.75) - 0.25 * Math.log2(0.25))
  })
})

function lines(...coordinates: GeoJSON.Position[][]): GeoJSON.Feature<GeoJSON.MultiLineString> {
  return { type: 'Feature', geometry: { type: 'MultiLineString', coordinates }, properties: {} }
}

describe('siteLineLengthM', () => {
  it('preserves long crossings when ring vertices span many index rows', () => {
    const dense: GeoJSON.Polygon = {
      type: 'Polygon',
      coordinates: site.coordinates.map((ring) =>
        [
          ...ring
            .slice(0, -1)
            .flatMap(([x, y], i) =>
              Array.from({ length: 64 }, (_, k) => [
                x + ((ring[i + 1][0] - x) * k) / 64,
                y + ((ring[i + 1][1] - y) * k) / 64,
              ]),
            ),
          ring[0],
        ].reverse(),
      ),
    }
    const paths = lines(
      [
        [0.005, -0.012],
        [0.005, 0.02],
      ],
      [
        [0.012, 0.02],
        [-0.003, -0.011],
      ],
      [
        [0, 0],
        [0, 0.01],
      ],
    )
    expect(siteLineLengthM(dense, [paths])).toBeCloseTo(siteLineLengthM(site, [paths]), 5)
  })

  it('clips crossings with both endpoints outside and excludes the hole', () => {
    const line = lines([
      [-0.01, 0.005],
      [0.02, 0.005],
    ])
    expect(siteLineLengthM(site, [line])).toBeCloseTo(2 * haversineKm(0.005, 0, 0.005, 0.004) * 1_000, 5)
  })

  it('sums line parts, includes edges, and ignores repeated points and tangencies', () => {
    const paths = lines(
      [
        [0.02, 0],
        [-0.01, 0],
      ],
      [
        [0.005, 0.0045],
        [0.005, 0.005],
      ],
      [
        [0, 0],
        [-0.001, 0.001],
      ],
      [
        [0, 0],
        [0, 0],
        [0, 0.003],
      ],
    )
    expect(siteLineLengthM(site, [paths])).toBeCloseTo(
      (haversineKm(0, 0, 0, 0.01) + haversineKm(0, 0, 0.003, 0)) * 1_000,
      5,
    )
  })

  it('counts both arms of a concave site and no length outside it', () => {
    const concave: GeoJSON.Polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [3, 0],
          [3, 3],
          [2, 3],
          [2, 1],
          [1, 1],
          [1, 3],
          [0, 3],
          [0, 0],
        ],
      ],
    }
    const line: GeoJSON.Feature<GeoJSON.LineString> = {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'LineString',
        coordinates: [
          [-1, 2],
          [4, 2],
          [4, -1],
        ],
      },
    }
    expect(siteLineLengthM(concave, [line])).toBeCloseTo(haversineKm(2, 0, 2, 1) * 2_000)
    expect(siteLineLengthM(site, [])).toBe(0)
  })
})

describe('level allocations', () => {
  it('assigns the ground once, attributes every floor and counts each use once per building', () => {
    const records = [
      building({
        floors: 6,
        use: 'Residential',
        floorUses: [
          { first: 1, last: 1, use: 'Shop' },
          { first: 3, last: 4, use: 'shop' },
        ],
      }),
    ]
    const study = summarizeBuildings(records, 200, 3)
    expect(study).toMatchObject({ count: 1, footprintM2: 100, floorAreaM2: 600, far: 3, mix: 1 })
    expect(study.byUse).toEqual([
      { use: 'Shop', count: 1, footprintM2: 100, floorAreaM2: 300, missingFloors: 0 },
      { use: 'Residential', count: 1, footprintM2: 0, floorAreaM2: 300, missingFloors: 0 },
    ])
  })
  it('keeps unassigned levels distinct from explicitly allocated levels', () => {
    const records = [building({ floors: 3, floorUses: [{ first: 2, last: 3, use: 'Office' }] })]
    const study = summarizeBuildings(records, 500, 4)
    expect(study.byUse).toMatchObject([
      { use: null, footprintM2: 100, floorAreaM2: 100 },
      { use: 'Office', footprintM2: 0, floorAreaM2: 200 },
    ])
  })
  it('rejects overlaps, negative and out-of-range levels and assignments based on estimated counts', () => {
    const range = { first: 1, last: 2, use: 'Shop' }
    for (const floorUses of [
      [range, range],
      [{ ...range, first: 0 }],
      [{ ...range, last: 2.5 }],
      [{ ...range, last: 4 }],
      [{ ...range, use: ' ' }],
    ]) {
      expect(() => summarizeBuildings([building({ floors: 3, floorUses })], 100, 3)).toThrow(RangeError)
    }
    expect(() => summarizeBuildings([building({ heightM: 12, floorUses: [range] })], 100, 3)).toThrow(/floor count/)
  })
})
