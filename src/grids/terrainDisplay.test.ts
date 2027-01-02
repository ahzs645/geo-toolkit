import { describe, expect, it } from 'vitest'
import { buildTerrainDisplay, TERRAIN_ASPECT_FLAT_COLOR, terrainAspectFromGradient } from './index.js'

const metres = (Math.PI / 180) * 6371008.8
const bounds: [number, number, number, number] = [-16 / metres, -16 / metres, 16 / metres, 16 / metres]
// Keep the renderer independent of a browser canvas and inspect the unencoded preview.
const encodeImage = (_pixels: Uint8ClampedArray, width: number, height: number) => `image-${width}-${height}`

describe('terrain preview', () => {
  it('uses one north-up sampling pass and only counts known heights in the water mask', () => {
    let reads = 0
    const terrain = buildTerrainDisplay(
      {
        elevationAt: (lng, lat) => {
          reads++
          return lng * metres < -8 ? NaN : lat > 0 ? 0 : 2
        },
      },
      bounds,
      32,
      { encodeImage, waterLevel: 0 },
    )
    expect(reads).toBe(32 * 32)
    expect(terrain.totalCells).toBe(reads)
    expect(terrain.coveredCells).toBe(24 * 32)
    expect(terrain.submergedCells).toBe(24 * 16)
    expect(terrain.elevationRange).toEqual([0, 2])
    expect(terrain.grid.dx).toBeCloseTo(1)
    expect(terrain.grid.dy).toBeCloseTo(1)
    expect(terrain.grid.values[0]).toBeNaN()
    expect(terrain.grid.values[8]).toBe(0)
    expect(terrain.grid.values[16 * 32 + 8]).toBe(2)
    expect(terrain.water).toBe('image-32-32')
    for (const pixels of Object.values(terrain.pixels)) {
      expect(pixels![3]).toBe(0)
      expect(pixels![8 * 4 + 3]).toBe(255)
    }
    expect(terrain.pixels.water![4 * (16 * 32 + 8) + 3]).toBe(0)
    const flatColor = [1, 3, 5].map((i) => Number.parseInt(TERRAIN_ASPECT_FLAT_COLOR.slice(i, i + 2), 16))
    expect(Array.from(terrain.pixels.aspect.subarray(32, 35))).toEqual(flatColor)
  })

  it('changes only the lighting when the light moves across a west-facing plane', () => {
    const source = { elevationAt: (lng: number) => lng * metres }
    const west = buildTerrainDisplay(source, bounds, 32, { encodeImage, sunAzimuth: 270 })
    const east = buildTerrainDisplay(source, bounds, 32, { encodeImage, sunAzimuth: 90 })
    const above = buildTerrainDisplay(source, bounds, 32, { encodeImage, sunElevation: 90 })
    expect(west.pixels.hillshade[0]).toBe(255)
    expect(east.pixels.hillshade[0]).toBe(55)
    expect(above.pixels.hillshade[0]).toBe(Math.round(55 + 200 * Math.SQRT1_2))
    expect(west.pixels.slope).toEqual(east.pixels.slope)
    expect(west.grid.values).toEqual(above.grid.values)
    expect(west.contours).toEqual(east.contours)
    expect(west.water).toBeNull()
    expect(west.pixels.water).toBeNull()
    expect(terrainAspectFromGradient(1, 0)).toEqual({ state: 'aspect', degrees: 270 })
  })

  it('stitches decimal contours on both sides of a gap without bridging it', () => {
    const display = buildTerrainDisplay(
      { elevationAt: (lng, lat) => (Math.abs(lng * metres) < 2 ? NaN : (lat * metres) / 10) },
      bounds,
      32,
      { encodeImage, contourInterval: 0.1 },
    )
    expect(display.contourInterval).toBe(0.1)
    expect(display.contoursOmitted).toBe(false)
    const features = display.contours.features
    expect(features).toHaveLength(31)
    const zero = features.find((f) => f.properties?.elevation === 0)!
    expect(zero.properties).toMatchObject({ interval_m: 0.1, index: true })
    expect(zero.geometry.coordinates).toHaveLength(2)
    for (const line of zero.geometry.coordinates) {
      expect(line).toHaveLength(14)
      expect(line.every(([lng]) => Math.sign(lng) === Math.sign(line[0][0]))).toBe(true)
      expect(line.every(([, lat]) => Math.abs(lat) < 1e-12)).toBe(true)
    }
    expect(features.filter((f) => f.properties?.index)).toHaveLength(7)
  })

  it('coarsens the displayed interval before exceeding the segment limit', () => {
    const display = buildTerrainDisplay({ elevationAt: (lng) => lng * metres * 100 }, bounds, 32, {
      encodeImage,
      contourInterval: 1,
    })
    expect(display.contourInterval).toBe(2)
    const segments = display.contours.features.reduce(
      (sum, { geometry }) => sum + geometry.coordinates.reduce((n, line) => n + line.length - 1, 0),
      0,
    )
    expect(segments).toBeGreaterThan(0)
    expect(segments).toBeLessThanOrEqual(60000)
    expect(display.contours.features.every((f) => f.properties?.interval_m === 2)).toBe(true)
  })

  it('detects a zero contour too complex for any spacing', () => {
    const display = buildTerrainDisplay(
      { elevationAt: (lng, lat) => ((Math.floor(lng * metres * 6) + Math.floor(lat * metres * 6)) % 2 ? 1 : -1) },
      bounds,
      192,
      { encodeImage },
    )
    expect(display.contoursOmitted).toBe(true)
    expect(display.contours.features).toHaveLength(0)
    expect(Number.isFinite(display.contourInterval)).toBe(true)
  })

  it('distinguishes an empty source from measured sea level', () => {
    const missing = buildTerrainDisplay({ elevationAt: () => NaN }, bounds, 32, { encodeImage, waterLevel: 0 })
    expect(missing.coveredCells).toBe(0)
    expect(missing.submergedCells).toBe(0)
    expect(missing.contours.features).toHaveLength(0)
    expect(missing.pixels.elevation.every((byte) => byte === 0)).toBe(true)
  })

  it('rejects unusable extents and controls before sampling', () => {
    const source = {
      elevationAt: () => {
        throw new Error('Unexpected sample')
      },
    }
    expect(() => buildTerrainDisplay(source, [1, 0, 0, 1])).toThrow(/extent/)
    for (const options of [{ sunElevation: 91 }, { sunAzimuth: NaN }, { contourInterval: 0 }, { waterLevel: Infinity }])
      expect(() => buildTerrainDisplay(source, bounds, 32, options)).toThrow(RangeError)
  })
})
