import { describe, expect, it } from 'vitest'
import {
  computeViewshed,
  dateTimeInZone,
  destination,
  solarPosition,
  sunVisibility,
  viewshedBounds,
  type ViewshedSettings,
} from './viewshed.js'
import { haversineMeters } from './sightline.js'

const SETTINGS: ViewshedSettings = { observer: { lng: 0, lat: 0 }, radiusMeters: 500, heightA: 1.2, heightB: 1.7 }
const FLAT = { elevationAt: () => 100 }

describe('terrain viewshed', () => {
  it('sees flat nearby terrain from both heights and clips to the radius', () => {
    const result = computeViewshed(FLAT, SETTINGS, 20, 24)
    expect(result.counts.total).toBeGreaterThan(400)
    expect(result.counts.total).toBeLessThan(24 * 24)
    expect(result.counts.visibleA).toBe(result.counts.total)
    expect(result.counts.visibleB).toBe(result.counts.total)
    expect(result.counts.unknown).toBe(0)
    expect(result.cells[0]).toBe(0)
  })

  it('a ridge blocks seated sightlines while a taller observer sees over it', () => {
    const source = { elevationAt: (lng: number) => (lng > 0.0008 && lng < 0.0016 ? 110 : 100) }
    const result = computeViewshed(source, { ...SETTINGS, heightB: 30 }, 10, 32)
    expect(result.counts.visibleB).toBeGreaterThan(result.counts.visibleA)
    expect(Array.from(result.cells)).toContain(3)
    expect(sunVisibility(result, { azimuth: 90, altitude: 2 }, 'A').status).toBe('blocked')
    expect(sunVisibility(result, { azimuth: 90, altitude: 2 }, 'B').status).toBe('clear')
  })

  it('gives each eye the answer it gets alone, whichever is the higher', () => {
    // Ridges, a gap in the terrain and ground that rises, so every pair of verdicts turns up.
    const source = {
      elevationAt: (lng: number, lat: number) =>
        lng < -0.003 && lat > 0.001 ? NaN : 100 + 12 * Math.sin(lng * 9000) * Math.cos(lat * 7000) + lng * 4000,
    }
    const alone = (height: number) =>
      computeViewshed(source, { ...SETTINGS, heightA: height, heightB: height }, 10, 48, false).cells
    const low = alone(1.2),
      high = alone(15)
    const pair = (a: Uint8Array, b: Uint8Array) =>
      Array.from(a, (cell, i) =>
        !cell ? 0 : cell === 5 || b[i] === 5 ? 5 : [1, 3, 2, 4][+(cell === 4) * 2 + +(b[i] === 4)],
      )
    const run = (heightA: number, heightB: number) =>
      Array.from(computeViewshed(source, { ...SETTINGS, heightA, heightB }, 10, 48, false).cells)
    expect(new Set(run(1.2, 15))).toEqual(new Set([0, 1, 3, 4, 5]))
    expect(run(1.2, 15)).toEqual(pair(low, high))
    expect(run(15, 1.2)).toEqual(pair(high, low))
  })

  it('missing ground never produces a clear viewshed or a clear sun', () => {
    const result = computeViewshed({ elevationAt: () => NaN }, SETTINGS, 30, 16)
    expect(result.counts.unknown).toBe(result.counts.total)
    expect(result.counts.visibleA).toBe(0)
    expect(sunVisibility(result, { azimuth: 90, altitude: 10 }, 'B').status).toBe('unknown')
  })

  it('clips a north-facing sector and accepts equivalent wrapped bearings', () => {
    const sector = computeViewshed(FLAT, { ...SETTINGS, fieldOfView: { bearing: 0, width: 90 } }, 20, 24, false)
    const all = computeViewshed(FLAT, SETTINGS, 20, 24, false)
    expect(sector.counts.total).toBeGreaterThan(all.counts.total / 5)
    expect(sector.counts.total).toBeLessThan(all.counts.total / 3)
    expect(Array.from(sector.cells.slice(12 * 24))).toEqual(Array(12 * 24).fill(0))
    expect(
      computeViewshed(FLAT, { ...SETTINGS, fieldOfView: { bearing: -1080, width: 90 } }, 20, 24, false).cells,
    ).toEqual(sector.cells)
  })

  it('uses target height to see over a ridge without treating no-data as visible', () => {
    const source = { elevationAt: (lng: number) => (lng > 0.0008 && lng < 0.0016 ? 110 : 100) }
    const ground = computeViewshed(source, SETTINGS, 10, 32, false)
    const raised = computeViewshed(source, { ...SETTINGS, targetOffsetMeters: 50 }, 10, 32, false)
    expect(raised.counts.visibleA).toBeGreaterThan(ground.counts.visibleA)
    const unknown = computeViewshed({ elevationAt: () => NaN }, { ...SETTINGS, targetOffsetMeters: 50 }, 20, 16, false)
    expect(unknown.counts.unknown).toBe(unknown.counts.total)
  })

  it('rejects invalid target heights and field-of-view settings', () => {
    for (const targetOffsetMeters of [-1, 1001, Infinity])
      expect(() => computeViewshed(FLAT, { ...SETTINGS, targetOffsetMeters }, 20, 16, false)).toThrow('Target height')
    for (const width of [0, -1, 361, NaN])
      expect(() => computeViewshed(FLAT, { ...SETTINGS, fieldOfView: { bearing: 0, width } }, 20, 16, false)).toThrow(
        'Field of view',
      )
  })

  it('unknown terrain beyond a known ridge cannot erase that obstruction', () => {
    const result = computeViewshed(
      { elevationAt: (lng: number) => (lng > 0.002 ? NaN : lng > 0.0008 ? 140 : 100) },
      SETTINGS,
      20,
      16,
    )
    expect(sunVisibility(result, { azimuth: 90, altitude: 2 }, 'A').status).toBe('blocked')
    expect(sunVisibility(result, { azimuth: 90, altitude: 85 }, 'A').status).toBe('unknown')
  })

  it('uses metre distances at northern latitudes and rejects unsupported footprints', () => {
    const origin = { lng: -122, lat: 54 }
    expect(haversineMeters(origin, destination(origin, 90, 5000))).toBeCloseTo(5000, 5)
    const box = viewshedBounds({ ...SETTINGS, observer: origin })
    expect(box[0]).toBeLessThan(origin.lng)
    expect(box[3]).toBeGreaterThan(origin.lat)
    expect(() => viewshedBounds({ ...SETTINGS, observer: { lng: 180, lat: 0 } })).toThrow('date line')
    expect(() => viewshedBounds({ ...SETTINGS, radiusMeters: Infinity })).toThrow('radius')
  })
})

describe('sun planning', () => {
  it('places the solstice noon sun south of Greenwich with the expected altitude', () => {
    const sun = solarPosition(new Date('2026-06-21T12:00:00Z'), { lng: 0, lat: 51.5 })
    expect(sun.altitude).toBeCloseTo(61.94, 0)
    expect(sun.azimuth).toBeGreaterThan(178)
    expect(sun.azimuth).toBeLessThan(182)
    expect(solarPosition(new Date('2026-06-21T00:00:00Z'), { lng: 0, lat: 51.5 }).altitude).toBeLessThan(0)
  })

  it('applies the selected date’s Vancouver DST offset', () => {
    expect(dateTimeInZone('2026-06-21', 240, 'America/Vancouver')?.toISOString()).toBe('2026-06-21T11:00:00.000Z')
    expect(dateTimeInZone('2025-12-21', 240, 'America/Vancouver')?.toISOString()).toBe('2025-12-21T12:00:00.000Z')
    expect(dateTimeInZone('2026-03-08', 150, 'America/Vancouver')).toBeNull()
    expect(dateTimeInZone('', 0, 'UTC')).toBeNull()
  })
})
