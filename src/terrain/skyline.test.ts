import { describe, expect, it, vi } from 'vitest'
import type { DemTileLoad, GroundWindow, TerrainAnalysisDem } from './dem-grid.js'
import { groundWindowLngLat } from './dem-grid.js'
import {
  apparentAltitude,
  computeSkyline,
  loadSkylineRing,
  localSphere,
  peakVisibility,
  planSkyline,
  seaHorizon,
  seenGroundRgba,
  SKYLINE_FLAG,
  skylineAt,
  skylineLines,
  type SkylineRing,
} from './skyline.js'
import { demResolutionMeters, lngLatToMercator, mercatorToLngLat } from './terrain.js'

const PLACE: [number, number] = [-122.75, 53.917]

/** A window of made-up ground: `ground(east bearing, metres away)` at every cell. */
function madeWindow(
  center: [number, number],
  radius: number,
  zoom: number,
  ground: (bearing: number, meters: number) => number,
): GroundWindow {
  const sphere = localSphere(...center)
  const cell = demResolutionMeters(center[1], zoom)
  const half = Math.ceil(radius / cell) + 2,
    size = 2 * half + 1,
    world = 256 * 2 ** zoom
  const [mx, my] = lngLatToMercator(...center)
  const col0 = Math.floor(mx * world) - half,
    row0 = Math.floor(my * world) - half
  const [west, north] = mercatorToLngLat(col0 / world, row0 / world)
  const [east, south] = mercatorToLngLat((col0 + size) / world, (row0 + size) / world)
  const window: GroundWindow = {
    width: size,
    height: size,
    elevations: new Float32Array(size * size),
    cellSizeMeters: cell,
    center,
    bounds: [west, south, east, north],
    centerCell: [mx * world - 0.5 - col0, my * world - 0.5 - row0],
    demZoom: zoom,
  }
  for (let r = 0; r < size; r++)
    for (let c = 0; c < size; c++) {
      const { bearing, distanceMeters } = sphere.to(...groundWindowLngLat(window, c, r))
      window.elevations[r * size + c] = ground(bearing, distanceMeters)
    }
  return window
}

const ring = (window: GroundWindow, fromMeters: number, toMeters: number): SkylineRing => ({
  window,
  fromMeters,
  toMeters,
})
const observer = { lng: PLACE[0], lat: PLACE[1], eyeMeters: 1.6 }

/** A cone of a height standing at a bearing and distance, on whatever ground is under it. */
function cone(center: [number, number], bearing: number, meters: number, height: number, foot: number) {
  const top = localSphere(...localSphere(...center).from(bearing, meters))
  const from = localSphere(...center)
  return (b: number, d: number) => Math.max(0, height * (1 - top.to(...from.from(b, d)).distanceMeters / foot))
}

// Whole sweeps of real-sized ground: seconds of arithmetic on a busy machine.
vi.setConfig({ testTimeout: 30_000 })

describe('distances and bearings', () => {
  it('matches the published geodesic from Flinders Peak to Buninyong', () => {
    // Geoscience Australia's worked example on GRS80: 54 972.271 m at 306° 52′ 05.37″.
    const dms = (d: number, m: number, s: number) => d + m / 60 + s / 3600
    const flinders: [number, number] = [dms(144, 25, 29.5244), -dms(37, 57, 3.7203)]
    const buninyong: [number, number] = [dms(143, 55, 35.3839), -dms(37, 39, 10.1561)]
    const { distanceMeters, bearing } = localSphere(...flinders).to(...buninyong)
    expect(distanceMeters).toBeCloseTo(54972.271, 1)
    expect(Math.abs(bearing - dms(306, 52, 5.37)) * 3600).toBeLessThan(1)
  })

  it('comes back to where it started at 200 km', () => {
    const sphere = localSphere(...PLACE)
    for (const bearing of [0, 37, 90, 181, 290]) {
      const answer = sphere.to(...sphere.from(bearing, 200_000))
      expect(answer.distanceMeters).toBeCloseTo(200_000, 3)
      expect(answer.bearing).toBeCloseTo(bearing, 7)
    }
  })
})

describe('apparent altitude', () => {
  it('agrees with the usual (1 − k) d² / 2R drop', () => {
    // 20 km: 27.3 m with k = 0.13 (the figure lidar-lens checks).
    const altitude = apparentAltitude(100, 100, 20_000)
    expect(Math.tan((altitude * Math.PI) / 180) * 20_000).toBeCloseTo(-27.3, 1)
  })
  it('puts the sea horizon where the closed form does', () => {
    // From 100 m with no refraction the horizon is 35.7 km off and dips 0.321° (Bowditch: 0.0293·√h).
    const { altitude, distanceMeters } = seaHorizon(100, { refraction: 0 })
    expect(distanceMeters).toBeCloseTo(35696, -1)
    expect(altitude).toBeCloseTo(-0.321, 3)
    expect(apparentAltitude(100, 0, distanceMeters, { refraction: 0 })).toBeCloseTo(altitude, 6)
  })
})

describe('computeSkyline', () => {
  it('finds the horizon of a level plain by dip and distance', () => {
    // An eye 30 m up on a plain at sea level; the plain itself is the skyline.
    const plain = madeWindow(PLACE, 40_000, 9, () => 0)
    for (const refraction of [0, 0.13, 0.25]) {
      const skyline = computeSkyline({ ...observer, eyeMeters: 30 }, [ring(plain, 0, 40_000)], {
        refraction,
        bearings: 24,
      })!
      const sea = seaHorizon(30, { radiusMeters: localSphere(...PLACE).radiusMeters, refraction })
      for (let i = 0; i < 24; i++) {
        expect(skyline.altitude[i]).toBeCloseTo(sea.altitude, 4)
        expect(Math.abs(skyline.distance[i] - sea.distanceMeters)).toBeLessThan(800)
        expect(skyline.flags[i]).toBe(0)
      }
    }
  })

  it('finds a cone of known height at its bearing and distance', () => {
    const rise = cone(PLACE, 63, 12_000, 1500, 3000)
    const window = madeWindow(PLACE, 16_000, 11, (b, d) => 600 + rise(b, d))
    const skyline = computeSkyline(observer, [ring(window, 0, 16_000)])!
    const top = skylineAt(skyline, 63)
    const expected = apparentAltitude(601.6, 2100, 12_000)
    // The cone's tip falls between cells, which lose up to half a cell of its 1-in-2 side (23 m, 0.1°).
    expect(top.altitude).toBeLessThanOrEqual(expected + 0.001)
    expect(expected - top.altitude).toBeLessThan(0.1)
    expect(Math.abs(top.distanceMeters - 12_000)).toBeLessThan(80)
    let highest = 0
    skyline.altitude.forEach((value, i) => value > skyline.altitude[highest] && (highest = i))
    expect(Math.abs(highest / 4 - 63)).toBeLessThanOrEqual(0.25)
  })

  it('hides a cone behind the curve of the Earth past the right distance', () => {
    // From 1.6 m over a level sea, a 200 m top shows to √(2R'·1.6) + √(2R'·200) = 59.1 km with k = 0.13.
    const reach = seaHorizon(1.6).distanceMeters + seaHorizon(200).distanceMeters
    expect(reach).toBeGreaterThan(58_500)
    expect(reach).toBeLessThan(59_700)
    for (const [meters, seen] of [
      [reach - 20_000, true],
      [reach + 14_000, false],
    ] as const) {
      const rise = cone(PLACE, 120, meters, 200, 4000)
      const window = madeWindow(PLACE, 78_000, 9, rise)
      const skyline = computeSkyline(observer, [ring(window, 0, 78_000)], { bearings: 360 })!
      const away = skylineAt(skyline, 120).distanceMeters
      if (seen) expect(Math.abs(away - meters)).toBeLessThan(400)
      else expect(away).toBeLessThan(10_000)
      const [lng, lat] = localSphere(...PLACE).from(120, meters)
      const [sight] = peakVisibility([{ name: 'Cone', lng, lat }], skyline, { rings: [ring(window, 0, 78_000)] })
      expect(sight.status).toBe(seen ? 'visible' : 'hidden')
      expect(sight.bearing).toBeCloseTo(120, 0)
    }
  })

  it('gives the same skyline from nested rings as from one fine window', () => {
    const rise = cone(PLACE, 200, 3000, 300, 1200)
    const ground = (b: number, d: number) => 500 + rise(b, d) + 20 * Math.sin(d / 400)
    const one = computeSkyline(observer, [ring(madeWindow(PLACE, 5000, 13, ground), 0, 5000)], { bearings: 360 })!
    const nested = computeSkyline(
      observer,
      [ring(madeWindow(PLACE, 1500, 13, ground), 0, 1500), ring(madeWindow(PLACE, 5000, 12, ground), 1500, 5000)],
      { bearings: 360 },
    )!
    for (let i = 0; i < 360; i++) expect(Math.abs(one.altitude[i] - nested.altitude[i])).toBeLessThan(0.15)
  })

  it('marks missing ground, a rival ridge and the end of the range', () => {
    // North: a gap in the ground. East: ridges at 2 km and 8 km of nearly one altitude. South: rising ever steeper to the edge.
    const near = 600,
      far = 600 + (8000 / 2000) * 100 + 5
    const window = madeWindow(PLACE, 10_000, 12, (b, d) => {
      if ((b < 20 || b > 340) && d > 4000) return NaN
      if (b > 70 && b < 110) return Math.abs(d - 2000) < 60 ? near + 100 : Math.abs(d - 8000) < 60 ? far : 600
      if (b > 160 && b < 200) return 600 + d ** 2 / 50_000
      return 600
    })
    const skyline = computeSkyline(observer, [ring(window, 0, 10_000)], { bearings: 360 })!
    expect(skyline.flags[0]).toBe(SKYLINE_FLAG.missingGround)
    expect(skyline.flags[90]).toBe(SKYLINE_FLAG.rivalRidge)
    const pair = [skyline.distance[90], skyline.rivalDistance[90]].sort((a, b) => a - b)
    expect(Math.abs(pair[0] - 2000)).toBeLessThan(80)
    expect(Math.abs(pair[1] - 8000)).toBeLessThan(80)
    expect(skyline.flags[180]).toBe(SKYLINE_FLAG.rangeEnd)
    expect(skyline.flags[270]).toBe(0)
    expect(skylineAt(skyline, 270).certain).toBe(true)
  })

  it('marks the ground seen and hidden round a bank', () => {
    // lidar-lens' own case: a 30 m bank 500 to 520 m east on a level plain. Its face is seen, what is behind is not.
    const sphere = localSphere(...PLACE)
    const window = madeWindow(PLACE, 1000, 16, (b, d) => {
      const east = d * Math.sin((b * Math.PI) / 180)
      return east >= 500 && east < 520 ? 130 : 100
    })
    const skyline = computeSkyline({ ...observer, eyeMeters: 1.5 }, [ring(window, 0, 1000)], {
      seenGround: { maxCells: 4096 },
    })!
    expect(skylineAt(skyline, 90).altitude).toBeCloseTo(3.26, 1)
    const [mask] = skyline.seenGround
    const at = (bearing: number, meters: number) => {
      const [lng, lat] = sphere.from(bearing, meters)
      const [x, y] = lngLatToMercator(lng, lat)
      const [x0, y0] = lngLatToMercator(mask.bounds[0], mask.bounds[3])
      const [x1, y1] = lngLatToMercator(mask.bounds[2], mask.bounds[1])
      return mask.cells[
        Math.floor(((y - y0) / (y1 - y0)) * mask.height) * mask.width + Math.floor(((x - x0) / (x1 - x0)) * mask.width)
      ]
    }
    expect([at(90, 300), at(90, 501), at(90, 514), at(90, 700), at(270, 700), at(45, 920)]).toEqual([1, 1, 2, 2, 1, 2])
    expect(mask.groundSquareMeters / (Math.PI * 1000 ** 2)).toBeCloseTo(1, 2)
    expect(seenGroundRgba(mask, { hidden: [1, 2, 3, 4] }).length).toBe(mask.cells.length * 4)
    // Thinned to fewer cells it says the same.
    const thin = computeSkyline({ ...observer, eyeMeters: 1.5 }, [ring(window, 0, 1000)], {
      seenGround: { maxCells: 256 },
    })!.seenGround[0]
    expect(thin.width).toBeLessThanOrEqual(256)
    expect(thin.seenSquareMeters / mask.seenSquareMeters).toBeCloseTo(1, 1)
  })

  it('is null with no ground underfoot', () => {
    expect(
      computeSkyline(observer, [
        ring(
          madeWindow(PLACE, 500, 14, () => NaN),
          0,
          500,
        ),
      ]),
    ).toBeNull()
    expect(computeSkyline(observer, [])).toBeNull()
  })
})

describe('skylineLines', () => {
  it('breaks where the ridge jumps and closes over north', () => {
    const window = madeWindow(PLACE, 6000, 12, (b, d) => {
      const at = b > 90 && b < 270 ? 5000 : 1500
      return Math.abs(d - at) < 80 ? 700 : 600
    })
    const skyline = computeSkyline(observer, [ring(window, 0, 6000)], { bearings: 720 })!
    const { features } = skylineLines(skyline)
    expect(features).toHaveLength(2)
    for (const { properties } of features)
      expect(properties.farthestMeters / properties.nearestMeters).toBeLessThan(1.1)
    const north = features.find((each) => each.properties.nearestMeters < 2000)!
    expect(north.properties.fromBearing).toBeCloseTo(270, 0)
    expect(north.properties.toBearing).toBeCloseTo(450, 0)
  })
  it('goes all the way round a bowl', () => {
    const window = madeWindow(PLACE, 3000, 13, (_, d) => (Math.abs(d - 2000) < 50 ? 700 : 600))
    const { features } = skylineLines(computeSkyline(observer, [ring(window, 0, 3000)], { bearings: 360 })!)
    expect(features).toHaveLength(1)
    expect(features[0].geometry.coordinates).toHaveLength(361)
  })
})

describe('peakVisibility', () => {
  const wall = (b: number, d: number) => (b > 80 && b < 100 && Math.abs(d - 3000) < 60 ? 900 : 600)
  const seen = cone(PLACE, 270, 9000, 900, 2500),
    behind = cone(PLACE, 90, 9000, 700, 2500),
    over = cone(PLACE, 90, 9000, 1000, 2500)
  const place = (bearing: number) => localSphere(...PLACE).from(bearing, 9000)
  const peak = (name: string, bearing: number, elevationMeters?: number) => {
    const [lng, lat] = place(bearing)
    return { name, lng, lat, elevationMeters }
  }
  it('says visible, hidden and by how much, from the ground or from given heights', () => {
    const low = [
      ring(
        madeWindow(PLACE, 12_000, 12, (b, d) => wall(b, d) + seen(b, d) + behind(b, d)),
        0,
        12_000,
      ),
    ]
    const skyline = computeSkyline(observer, low)!
    const front = apparentAltitude(601.6, 900, 2950)
    for (const options of [{ rings: low }, {}]) {
      const [west, east] = peakVisibility([peak('West', 270, 1500), peak('East', 90, 1300)], skyline, options)
      expect(west.status).toBe('visible')
      expect(west.altitude).toBeCloseTo(apparentAltitude(601.6, 1500, 9000), 1)
      expect(west.distanceMeters).toBeGreaterThan(8900)
      expect(east.status).toBe('hidden')
      expect(east.marginArcminutes / 60).toBeCloseTo(apparentAltitude(601.6, 1300, 9000) - front, 0)
    }
    const high = [
      ring(
        madeWindow(PLACE, 12_000, 12, (b, d) => wall(b, d) + over(b, d)),
        0,
        12_000,
      ),
    ]
    expect(peakVisibility([peak('East', 90)], computeSkyline(observer, high)!, { rings: high })[0].status).toBe(
      'visible',
    )
  })
  it('leaves out what is out of range or has no height', () => {
    const rings = [
      ring(
        madeWindow(PLACE, 6000, 12, () => 600),
        0,
        6000,
      ),
    ]
    expect(peakVisibility([peak('Far', 90)], computeSkyline(observer, rings)!, { rings })).toEqual([])
  })
})

describe('planSkyline and loadSkylineRing', () => {
  const dem: TerrainAnalysisDem = { tiles: ['x'], encoding: 'terrarium', tileSize: 512, maxZoom: 15 }

  it('reaches the range within each budget, with cells growing with distance', () => {
    for (const maxTiles of [48, 112])
      for (const rangeMeters of [5000, 25_000, 100_000, 200_000]) {
        const plan = planSkyline({ center: PLACE, rangeMeters, dem, maxTiles })
        expect(plan.tiles).toBeLessThanOrEqual(maxTiles)
        expect(plan.rings[0].fromMeters).toBe(0)
        expect(plan.rings.at(-1)!.toMeters).toBe(rangeMeters)
        plan.rings.slice(1).forEach((each, i) => {
          expect(each.fromMeters).toBe(plan.rings[i].toMeters)
          expect(each.zoom).toBeLessThan(plan.rings[i].zoom)
          // No coarser than half a degree at the near edge of a ring.
          expect(each.cellMeters / each.fromMeters).toBeLessThan(0.0087)
        })
      }
    expect(planSkyline({ center: PLACE, rangeMeters: 200_000, dem, maxTiles: 12 }).tiles).toBeLessThanOrEqual(48)
  })

  it('reads just the ring, and coarser ground where a zoom stops', async () => {
    const plan = planSkyline({ center: PLACE, rangeMeters: 8000, dem, maxTiles: 48 })
    const asked: string[] = []
    // Ground that is its own longitude in thousandths of a degree, with nothing finer than zoom 13.
    const load: DemTileLoad = async (_, { z, x, y }) => {
      asked.push(`${z}/${x}/${y}`)
      if (z > 13) return null
      const out = new Float32Array(512 * 512)
      for (let i = 0; i < out.length; i++)
        out[i] = 1000 * (mercatorToLngLat((x + ((i % 512) + 0.5) / 512) / 2 ** z, 0.3)[0] - PLACE[0])
      return out
    }
    for (const each of plan.rings) {
      const loaded = (await loadSkylineRing({ ring: each, center: PLACE, dem, load }))!
      expect(loaded.window.cellSizeMeters).toBeCloseTo(each.cellMeters, 6)
      const sphere = localSphere(...PLACE)
      for (const bearing of [10, 95, 200, 300])
        for (const share of [0.02, 0.5, 0.98]) {
          const place = sphere.from(bearing, each.fromMeters + share * (each.toMeters - each.fromMeters))
          const [x0, y0] = lngLatToMercator(loaded.window.bounds[0], loaded.window.bounds[3])
          const [x1, y1] = lngLatToMercator(loaded.window.bounds[2], loaded.window.bounds[1])
          const [x, y] = lngLatToMercator(...place)
          const col = Math.floor(((x - x0) / (x1 - x0)) * loaded.window.width)
          const row = Math.floor(((y - y0) / (y1 - y0)) * loaded.window.height)
          expect(loaded.window.elevations[row * loaded.window.width + col]).toBeCloseTo(
            1000 * (groundWindowLngLat(loaded.window, col, row)[0] - PLACE[0]),
            0,
          )
        }
    }
    expect(new Set(asked.filter((tile) => tile.startsWith('13/'))).size).toBeGreaterThan(0)
  })

  it('carries on past a tile that fails and stops when cancelled', async () => {
    const [first] = planSkyline({ center: PLACE, rangeMeters: 8000, dem, maxTiles: 48 }).rings
    const failing: DemTileLoad = async (_, { z }) => {
      if (z > 12) throw new Error('offline')
      return new Float32Array(512 * 512).fill(700)
    }
    const loaded = await loadSkylineRing({ ring: first, center: PLACE, dem, load: failing })
    expect(loaded!.window.elevations.filter((value) => value === 700).length).toBeGreaterThan(1000)
    const cancelled = AbortSignal.abort()
    await expect(
      loadSkylineRing({ ring: first, center: PLACE, dem, load: failing, signal: cancelled }),
    ).rejects.toThrow()
    expect(await loadSkylineRing({ ring: first, center: PLACE, dem, load: async () => null })).toBeNull()
  })
})
