import { describe, expect, it } from 'vitest'

import {
  ASPECT_COLORS,
  ASPECT_SECTORS,
  CUSTOM_TERRAIN_COLOR,
  DEFAULT_TERRAIN_ANALYSIS_FILTER,
  ELEVATION_RAMP,
  FLAT_TERRAIN_COLOR,
  SHADE_MAX_ALPHA,
  SLOPE_ANGLE_CLASSES,
  aspectSector,
  shadeGrid,
  slopeAspectGrid,
  sunAngleAt,
  terrainAnalysisLegend,
  terrainAnalysisRgba,
  tileCellSizeMeters,
  type TerrainRaster,
} from './analysis.js'
import { demResolutionMeters } from './terrain.js'

const RAD = Math.PI / 180

/** A plane facing `aspect` (downhill, clockwise from north) at `slope` degrees, `base` m at the centre. */
function plane(
  aspect: number,
  slope: number,
  { size = 9, cell = 10 as number | [number, number], base = 1000 } = {},
): TerrainRaster {
  const [cx, cy] = typeof cell === 'number' ? [cell, cell] : cell
  const grade = Math.tan(slope * RAD)
  const downEast = Math.sin(aspect * RAD),
    downNorth = Math.cos(aspect * RAD)
  const elevations = new Float64Array(size * size)
  const middle = (size - 1) / 2
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++) {
      const east = (col - middle) * cx,
        north = (middle - row) * cy
      elevations[row * size + col] = base - grade * (east * downEast + north * downNorth)
    }
  return { width: size, height: size, elevations, cellSizeMeters: typeof cell === 'number' ? cell : [cx, cy] }
}

const hexBytes = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const pixel = (rgba: Uint8ClampedArray, index: number) => Array.from(rgba.slice(index * 4, index * 4 + 4))

describe('slopeAspectGrid', () => {
  it('measures a plane falling to the east, edges included', () => {
    const raster: TerrainRaster = {
      width: 5,
      height: 4,
      elevations: Array.from({ length: 20 }, (_, i) => 1000 - 0.5 * (i % 5) * 10),
      cellSizeMeters: 10,
    }
    const { slopeDegrees, aspectDegrees } = slopeAspectGrid(raster)
    for (let i = 0; i < 20; i++) {
      expect(slopeDegrees[i]).toBeCloseTo(Math.atan(0.5) / RAD, 4)
      expect(aspectDegrees[i]).toBeCloseTo(90, 4)
    }
  })

  it.each([0, 45, 135, 180, 225, 270, 315])('recovers aspect %i°', (aspect) => {
    const { slopeDegrees, aspectDegrees } = slopeAspectGrid(plane(aspect, 30))
    expect(slopeDegrees[40]).toBeCloseTo(30, 3)
    expect(aspectDegrees[40]).toBeCloseTo(aspect, 3)
    expect(aspectDegrees[0]).toBeCloseTo(aspect, 3)
  })

  it('reports north as 0, not -0 or 360', () => {
    const { aspectDegrees } = slopeAspectGrid(plane(0, 20))
    expect(Object.is(aspectDegrees[40], 0) || Math.abs(aspectDegrees[40]) < 1e-3).toBe(true)
  })

  it('handles rectangular cells', () => {
    const { slopeDegrees, aspectDegrees } = slopeAspectGrid(plane(225, 25, { cell: [10, 30] }))
    expect(slopeDegrees[40]).toBeCloseTo(25, 3)
    expect(aspectDegrees[40]).toBeCloseTo(225, 3)
  })

  it('gives flat ground a slope of 0 and no aspect', () => {
    const { slopeDegrees, aspectDegrees } = slopeAspectGrid(plane(0, 0))
    expect(slopeDegrees[40]).toBe(0)
    expect(aspectDegrees[40]).toBeNaN()
    // Under the 0.5° threshold aspect is still unset.
    expect(slopeAspectGrid(plane(90, 0.3)).aspectDegrees[40]).toBeNaN()
  })

  it('leaves missing cells NaN and steps around missing neighbours', () => {
    const raster = plane(90, 20)
    const elevations = Float64Array.from(raster.elevations)
    elevations[40] = NaN
    const { slopeDegrees, aspectDegrees } = slopeAspectGrid({ ...raster, elevations })
    expect(slopeDegrees[40]).toBeNaN()
    expect(aspectDegrees[40]).toBeNaN()
    // The cell east of the hole uses its east neighbour only and still reads the plane.
    expect(slopeDegrees[41]).toBeCloseTo(20, 3)
    expect(aspectDegrees[41]).toBeCloseTo(90, 3)
  })

  it('is NaN where an axis has no neighbour at all', () => {
    const { slopeDegrees } = slopeAspectGrid({ width: 1, height: 3, elevations: [1, 2, 3], cellSizeMeters: 1 })
    expect(Array.from(slopeDegrees).every(Number.isNaN)).toBe(true)
  })

  it('rejects too few elevations', () => {
    expect(() => slopeAspectGrid({ width: 3, height: 3, elevations: [1, 2], cellSizeMeters: 1 })).toThrow()
  })
})

describe('aspectSector', () => {
  it.each([
    [0, 'N'],
    [22.49, 'N'],
    [22.5, 'NE'],
    [67.49, 'NE'],
    [67.5, 'E'],
    [180, 'S'],
    [292.5, 'NW'],
    [337.49, 'NW'],
    [337.5, 'N'],
    [359.9, 'N'],
    [360, 'N'],
    [-10, 'N'],
    [-45, 'NW'],
  ])('puts %f° in %s', (aspect, sector) => {
    expect(aspectSector(aspect)).toBe(sector)
  })

  it('returns null for no aspect', () => {
    expect(aspectSector(NaN)).toBeNull()
  })

  it('lists the sectors clockwise from north', () => {
    expect(ASPECT_SECTORS).toEqual(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'])
  })
})

describe('shadeGrid', () => {
  const sun = { azimuthDegrees: 90, altitudeDegrees: 40 }

  it('follows the Lambert cosine for slopes facing toward and away from the sun', () => {
    expect(shadeGrid(plane(0, 0), sun)[40]).toBeCloseTo(Math.sin(40 * RAD), 5)
    expect(shadeGrid(plane(90, 20), sun)[40]).toBeCloseTo(Math.sin(60 * RAD), 5)
    expect(shadeGrid(plane(270, 20), sun)[40]).toBeCloseTo(Math.sin(20 * RAD), 5)
    // Steeper than the sun is high, facing away: no direct light.
    expect(shadeGrid(plane(270, 50), sun)[40]).toBe(0)
    // Facing the sun square on.
    expect(shadeGrid(plane(90, 50), sun)[40]).toBeCloseTo(1, 5)
  })

  it('is dark everywhere with the sun below the horizon, and NaN where data is missing', () => {
    const raster = plane(90, 10)
    const elevations = Float64Array.from(raster.elevations)
    elevations[5] = NaN
    const light = shadeGrid({ ...raster, elevations }, { azimuthDegrees: 90, altitudeDegrees: -5 })
    expect(light[5]).toBeNaN()
    expect(light[40]).toBe(0)
  })

  it('exaggerates relief with zFactor', () => {
    const flat = shadeGrid(plane(270, 10), sun)[40]
    const steep = shadeGrid(plane(270, 10), sun, { zFactor: 3 })[40]
    expect(steep).toBeLessThan(flat)
  })

  /** Flat ground at 0 m with a 100 m wall along column 10, 10 m cells. */
  function wall(size = 50) {
    const elevations = new Float64Array(size * size)
    for (let row = 0; row < size; row++) elevations[row * size + 10] = 100
    return { width: size, height: size, elevations, cellSizeMeters: 10 } satisfies TerrainRaster
  }

  it('casts a ridge shadow down-sun as long as the geometry says', () => {
    const raster = wall()
    const sunWest = { azimuthDegrees: 270, altitudeDegrees: 30 }
    const light = shadeGrid(raster, sunWest, { castShadows: true })
    const row = 25 * 50
    // 100 m / tan 30° ≈ 173 m: about 17 cells east of the wall.
    for (let col = 13; col <= 26; col++) expect(light[row + col]).toBe(0)
    for (let col = 29; col < 50; col++) expect(light[row + col]).toBeCloseTo(0.5, 5)
    // Up-sun of the wall stays lit.
    for (let col = 0; col <= 8; col++) expect(light[row + col]).toBeCloseTo(0.5, 5)
    // Without cast shadows the same ground is lit.
    expect(shadeGrid(raster, sunWest)[row + 20]).toBeCloseTo(0.5, 5)
  })

  it('casts the shadow on the other side when the sun moves', () => {
    const raster = wall()
    const light = shadeGrid(raster, { azimuthDegrees: 90, altitudeDegrees: 30 }, { castShadows: true })
    const row = 25 * 50
    expect(light[row + 5]).toBe(0)
    expect(light[row + 30]).toBeCloseTo(0.5, 5)
  })

  it('shadows along a diagonal sun', () => {
    const raster = wall()
    // Sun in the south-west at 45°: the ray reaches the wall after 100 m, 7 cells east of it.
    const light = shadeGrid(raster, { azimuthDegrees: 225, altitudeDegrees: 45 }, { castShadows: true })
    const row = 25 * 50
    for (let col = 12; col <= 16; col++) expect(light[row + col]).toBe(0)
    for (let col = 19; col < 50; col++) expect(light[row + col]).toBeCloseTo(Math.SQRT1_2, 5)
  })

  it('does not shadow a plane that faces the sun or tilts away less than the sun is high', () => {
    for (const aspect of [90, 270]) {
      const light = shadeGrid(plane(aspect, 15, { size: 30 }), sun, { castShadows: true })
      expect(Array.from(light).every((value) => value > 0.3)).toBe(true)
    }
  })

  it('lights a crop as it lights the whole raster, under the shadows of the ground outside it', () => {
    const width = 40,
      height = 30
    const elevations = Float32Array.from({ length: width * height }, (_, i) => {
      const col = i % width,
        row = Math.floor(i / width)
      return 100 * Math.sin(col / 4) * Math.cos(row / 3) + (col === 5 && row === 5 ? NaN : 0)
    })
    const raster: TerrainRaster = { width, height, elevations, cellSizeMeters: [10, 14] }
    const crop = { col: 3, row: 4, width: 21, height: 17 }
    for (const azimuthDegrees of [0, 40, 90, 163, 222, 270, 315])
      for (const altitudeDegrees of [-5, 6, 30]) {
        const sun = { azimuthDegrees, altitudeDegrees }
        const whole = shadeGrid(raster, sun, { castShadows: true })
        const cut = new Float32Array(crop.width * crop.height).map(
          (_, i) => whole[(crop.row + Math.floor(i / crop.width)) * width + crop.col + (i % crop.width)],
        )
        expect(shadeGrid(raster, sun, { castShadows: true, crop })).toEqual(cut)
      }
    expect(() => shadeGrid(raster, sun, { crop: { ...crop, col: 20 } })).toThrow(/not inside/)
  })
})

describe('terrainAnalysisRgba', () => {
  it('colours slope classes and leaves gentle ground clear', () => {
    const orange = SLOPE_ANGLE_CLASSES.find((entry) => entry.min === 30)!
    expect(pixel(terrainAnalysisRgba('slope', plane(90, 32)), 40)).toEqual([...hexBytes(orange.color), 255])
    expect(pixel(terrainAnalysisRgba('slope', plane(90, 20)), 40)).toEqual([0, 0, 0, 0])
    const top = SLOPE_ANGLE_CLASSES[SLOPE_ANGLE_CLASSES.length - 1]
    expect(pixel(terrainAnalysisRgba('slope', plane(90, 60)), 40)).toEqual([...hexBytes(top.color), 255])
    expect(pixel(terrainAnalysisRgba('slope', plane(90, 32), { opacity: 0.5 }), 40)[3]).toBe(128)
  })

  it('accepts custom slope classes', () => {
    const rgba = terrainAnalysisRgba('slope', plane(90, 10), {
      slopeClasses: [{ min: 5, max: 15, color: 'rgb(1, 2, 3)', label: '5–15°' }],
    })
    expect(pixel(rgba, 40)).toEqual([1, 2, 3, 255])
  })

  it('colours aspect sectors, only the chosen ones when given', () => {
    expect(pixel(terrainAnalysisRgba('aspect', plane(180, 20)), 40)).toEqual([...hexBytes(ASPECT_COLORS.S), 255])
    expect(pixel(terrainAnalysisRgba('aspect', plane(180, 20), { filter: { aspects: ['N'] } }), 40)).toEqual([
      0, 0, 0, 0,
    ])
    expect(pixel(terrainAnalysisRgba('aspect', plane(0, 0)), 40)).toEqual([0, 0, 0, 0])
  })

  it('ramps elevation across the band and clears outside it', () => {
    const raster: TerrainRaster = {
      width: 6,
      height: 1,
      elevations: [400, 500, 1250, 2000, 2100, NaN],
      cellSizeMeters: 10,
    }
    const rgba = terrainAnalysisRgba('elevation', raster)
    expect(pixel(rgba, 0)).toEqual([0, 0, 0, 0])
    expect(pixel(rgba, 1)).toEqual([...hexBytes(ELEVATION_RAMP[0]), 255])
    expect(pixel(rgba, 2)[3]).toBe(255)
    expect(pixel(rgba, 3)).toEqual([...hexBytes(ELEVATION_RAMP[ELEVATION_RAMP.length - 1]), 255])
    expect(pixel(rgba, 4)).toEqual([0, 0, 0, 0])
    expect(pixel(rgba, 5)).toEqual([0, 0, 0, 0])
  })

  it('marks flat ground under the threshold', () => {
    const flat = [...hexBytes(FLAT_TERRAIN_COLOR), 255]
    expect(pixel(terrainAnalysisRgba('flat', plane(90, 3)), 40)).toEqual(flat)
    expect(pixel(terrainAnalysisRgba('flat', plane(90, 8)), 40)).toEqual([0, 0, 0, 0])
    expect(pixel(terrainAnalysisRgba('flat', plane(90, 8), { filter: { flatMaxSlope: 10 } }), 40)).toEqual(flat)
  })

  describe('custom', () => {
    const hit = [...hexBytes(CUSTOM_TERRAIN_COLOR), 255]
    const clear = [0, 0, 0, 0]
    const custom = (raster: TerrainRaster, filter = {}) => pixel(terrainAnalysisRgba('custom', raster, { filter }), 40)

    it('needs elevation, slope and aspect all to match (defaults 500–2000 m, 35–45°, N/NE/E)', () => {
      expect(custom(plane(0, 40))).toEqual(hit)
      expect(custom(plane(45, 40))).toEqual(hit)
      expect(custom(plane(90, 40))).toEqual(hit)
      expect(custom(plane(180, 40))).toEqual(clear)
      expect(custom(plane(0, 30))).toEqual(clear)
      expect(custom(plane(0, 50))).toEqual(clear)
      expect(custom(plane(0, 40, { base: 2500 }))).toEqual(clear)
      expect(custom(plane(0, 40, { base: 300 }))).toEqual(clear)
    })

    it('follows a changed filter', () => {
      expect(
        custom(plane(180, 20, { base: 2500 }), { aspects: ['S'], minSlope: 15, maxSlope: 25, maxElevation: 3000 }),
      ).toEqual(hit)
      expect(custom(plane(0, 40), { aspects: [] })).toEqual(clear)
    })

    it('never matches flat ground, which has no aspect', () => {
      expect(custom(plane(0, 0), { minSlope: 0, maxSlope: 10 })).toEqual(clear)
    })
  })

  it('draws shade as black with alpha rising as light falls', () => {
    const night = terrainAnalysisRgba('shade', plane(90, 10), { sun: { azimuthDegrees: 0, altitudeDegrees: -10 } })
    expect(pixel(night, 40)).toEqual([0, 0, 0, Math.round(255 * SHADE_MAX_ALPHA)])
    const facing = terrainAnalysisRgba('shade', plane(90, 50), { sun: { azimuthDegrees: 90, altitudeDegrees: 40 } })
    expect(pixel(facing, 40)).toEqual([0, 0, 0, 0])
    expect(() => terrainAnalysisRgba('shade', plane(90, 10))).toThrow(/sun/)
  })

  it('colours a crop as it colours the whole raster', () => {
    const raster = plane(60, 38, { size: 12 })
    const crop = { col: 2, row: 1, width: 5, height: 7 }
    const options = { sun: { azimuthDegrees: 200, altitudeDegrees: 20 } }
    for (const kind of ['slope', 'aspect', 'elevation', 'flat', 'custom', 'shade'] as const) {
      const whole = terrainAnalysisRgba(kind, raster, options)
      const cut = terrainAnalysisRgba(kind, raster, { ...options, crop })
      expect(cut).toHaveLength(5 * 7 * 4)
      for (let row = 0; row < 7; row++)
        expect(cut.slice(row * 20, row * 20 + 20)).toEqual(
          whole.slice(((row + 1) * 12 + 2) * 4, ((row + 1) * 12 + 7) * 4),
        )
    }
  })

  it('leaves missing data transparent', () => {
    const raster = plane(0, 40)
    const elevations = Float64Array.from(raster.elevations)
    elevations[40] = NaN
    for (const kind of ['slope', 'aspect', 'elevation', 'flat', 'custom'] as const)
      expect(pixel(terrainAnalysisRgba(kind, { ...raster, elevations }), 40)).toEqual([0, 0, 0, 0])
  })
})

describe('terrainAnalysisLegend', () => {
  it('lists the slope classes', () => {
    expect(terrainAnalysisLegend('slope').map((entry) => entry.label)).toEqual([
      '27–30°',
      '30–35°',
      '35–40°',
      '40–45°',
      '45° and over',
    ])
  })

  it('lists all aspects, or the chosen ones in compass order', () => {
    expect(terrainAnalysisLegend('aspect')).toHaveLength(8)
    expect(terrainAnalysisLegend('aspect', { filter: { aspects: ['E', 'N'] } })).toEqual([
      { color: ASPECT_COLORS.N, label: 'North' },
      { color: ASPECT_COLORS.E, label: 'East' },
    ])
  })

  it('labels the elevation ramp in metres across the band', () => {
    const labels = terrainAnalysisLegend('elevation').map((entry) => entry.label)
    expect(labels[0]).toBe('500 m')
    expect(labels[labels.length - 1]).toBe('2000 m')
  })

  it('describes the flat, custom and shade layers', () => {
    expect(terrainAnalysisLegend('flat')).toEqual([{ color: FLAT_TERRAIN_COLOR, label: '0–5°' }])
    expect(terrainAnalysisLegend('custom')).toEqual([
      { color: CUSTOM_TERRAIN_COLOR, label: '500–2000 m · 35–45° · N, NE, E' },
    ])
    expect(terrainAnalysisLegend('shade').map((entry) => entry.label)).toEqual(['Full sun', 'Low sun', 'Shade'])
  })

  it('uses the defaults the brief asked for', () => {
    expect(DEFAULT_TERRAIN_ANALYSIS_FILTER).toEqual({
      minElevation: 500,
      maxElevation: 2000,
      minSlope: 35,
      maxSlope: 45,
      aspects: ['N', 'NE', 'E'],
      flatMaxSlope: 5,
    })
  })
})

describe('tileCellSizeMeters', () => {
  it('is the equatorial pixel size at zoom 0', () => {
    expect(tileCellSizeMeters(0, 0, 256)).toBeCloseTo(156543.03, 1)
  })

  it('matches the DEM resolution at the tile row centre', () => {
    const z = 13,
      tileY = 2650
    const n = Math.PI - (2 * Math.PI * (tileY + 0.5)) / 2 ** z
    const latitude = (180 / Math.PI) * Math.atan(Math.sinh(n))
    expect(tileCellSizeMeters(z, tileY, 256)).toBeCloseTo(demResolutionMeters(latitude, z), 6)
    expect(tileCellSizeMeters(z, tileY, 512)).toBeCloseTo(demResolutionMeters(latitude, z) / 2, 6)
  })
})

describe('sunAngleAt', () => {
  it('puts the solar-noon sun due south in the northern hemisphere', () => {
    // Prince George (53.9° N, 122.75° W) at local solar noon on the June solstice.
    const sun = sunAngleAt(new Date(Date.UTC(2026, 5, 21, 20, 13)), 53.9, -122.75)
    expect(sun.azimuthDegrees).toBeGreaterThan(175)
    expect(sun.azimuthDegrees).toBeLessThan(185)
    expect(sun.altitudeDegrees).toBeCloseTo(90 - 53.9 + 23.44, 0)
  })

  it('rises in the east', () => {
    // Mid-morning at the equinox on the equator: the sun is east of north.
    const sun = sunAngleAt(new Date(Date.UTC(2026, 2, 20, 9, 0)), 0, 0)
    expect(sun.azimuthDegrees).toBeGreaterThan(45)
    expect(sun.azimuthDegrees).toBeLessThan(135)
    expect(sun.altitudeDegrees).toBeGreaterThan(30)
  })
})

describe("Horn's slope and aspect", () => {
  // Rises 1 m per 10 m to the east and 2 m per 10 m to the north.
  const plane = (width: number, height: number) =>
    Array.from({ length: width * height }, (_, i) => (i % width) + 2 * (height - 1 - Math.floor(i / width)))
  const horn = (elevations: number[], width: number, height: number) =>
    slopeAspectGrid({ width, height, elevations, cellSizeMeters: 10 }, { method: 'horn', flatBelowDegrees: 0 })

  it("gives a plane's slope and downhill direction, and nothing in the outer cells", () => {
    const { slopeDegrees, aspectDegrees } = horn(plane(5, 4), 5, 4)
    expect(slopeDegrees[6]).toBeCloseTo((Math.atan(Math.hypot(0.1, 0.2)) * 180) / Math.PI, 4)
    expect(aspectDegrees[6]).toBeCloseTo((Math.atan2(-0.1, -0.2) * 180) / Math.PI + 360, 4)
    expect(slopeDegrees[0]).toBeNaN()
    expect(slopeDegrees[9]).toBeNaN()
  })

  it('weights the diagonal cells, which the four-neighbour method does not read', () => {
    const z = [0, 0, 8, 0, 0, 0, 0, 0, 0]
    expect(Math.tan((horn(z, 3, 3).slopeDegrees[4] * Math.PI) / 180)).toBeCloseTo(Math.hypot(0.1, 0.1), 5)
    expect(slopeAspectGrid({ width: 3, height: 3, elevations: z, cellSizeMeters: 10 }).slopeDegrees[4]).toBe(0)
  })

  it('carries on past one missing neighbour, not two, and gives level ground no aspect', () => {
    const z = plane(3, 3)
    z[0] = NaN
    // A corner left out of a plane changes the mean of its side, so only a value is promised here.
    expect(horn(z, 3, 3).slopeDegrees[4]).toBeGreaterThan(0)
    z[2] = NaN
    expect(horn(z, 3, 3).slopeDegrees[4]).toBeNaN()
    const level = horn(new Array(9).fill(5), 3, 3)
    expect(level.slopeDegrees[4]).toBe(0)
    expect(level.aspectDegrees[4]).toBeNaN()
  })
})
