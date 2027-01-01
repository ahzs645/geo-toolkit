import { describe, expect, it } from 'vitest'
import { polygonAreaMeters, pointInPolygon } from '../calculations/polygon.js'
import { offsetPoint, siteRectangle } from './site.js'
import { dateTimeInZone, shadowSweep, solarPosition, type ShadowSweep } from './sun.js'

const origin: [number, number] = [12, 54]
const footprint = siteRectangle(origin, 20, 14)
const east = { azimuth: 90, altitude: 45 }

function shaded({ faces }: ShadowSweep, x: number, y: number) {
  const [lng, lat] = offsetPoint(origin, x, y)
  return faces.some((coordinates) => pointInPolygon({ type: 'Polygon', coordinates }, lng, lat))
}

describe('solar position', () => {
  it('resolves seasonal offsets and rejects non-existent local times or dates', () => {
    expect(dateTimeInZone('2025-10-16', 720, 'Europe/London')?.toISOString()).toBe('2025-10-16T11:00:00.000Z')
    expect(dateTimeInZone('2025-11-16', 720, 'Europe/London')?.toISOString()).toBe('2025-11-16T12:00:00.000Z')
    expect(dateTimeInZone('2025-03-30', 90, 'Europe/London')).toBeNull()
    expect(dateTimeInZone('2025-02-29', 0, 'UTC')).toBeNull()
    expect(dateTimeInZone('2025-07-31', 1440, 'UTC')).toBeNull()
  })

  it('uses clockwise azimuth from true north and geometric elevation above the horizon', () => {
    const observer = { lng: 0, lat: 51.5 }
    const noon = solarPosition(new Date('2026-06-21T12:00:00Z'), observer)
    expect(noon.altitude).toBeCloseTo(61.94, 0)
    expect(noon.azimuth).toBeGreaterThan(178)
    expect(noon.azimuth).toBeLessThan(182)
    expect(solarPosition(new Date('2026-06-21T00:00:00Z'), observer).altitude).toBeLessThan(0)
  })
})

describe('horizontal building shadow sweep', () => {
  it('uses height divided by tan(elevation), directed away from the sun', () => {
    const shade = shadowSweep(footprint, 8, east)
    expect(shade.lengthM).toBeCloseTo(8)
    expect(shade.faces).toHaveLength(1)
    expect(polygonAreaMeters({ type: 'Polygon', coordinates: shade.faces[0] })).toBeCloseTo(14 * 8)
    expect(shaded(shade, -17, 0)).toBe(true)
    expect(shaded(shade, -19, 0)).toBe(false)
    expect(shaded(shade, 12, 0)).toBe(false)
    const low = shadowSweep(footprint, 8, { azimuth: 180, altitude: 30 })
    expect(low.lengthM).toBeCloseTo(8 * Math.sqrt(3))
    expect(shaded(low, 0, 19)).toBe(true)
    expect(shadowSweep(footprint, 8, { ...east, altitude: 90 })).toEqual({ lengthM: 0, faces: [] })
  })

  it('projects into courtyards independent of winding and leaves gaps between components', () => {
    const inner = siteRectangle(origin, 10, 6).coordinates[0]
    const neighbour = siteRectangle(offsetPoint(origin, 0, 20), 10, 6)
    for (const ring of [inner, [...inner].reverse()]) {
      const shade = shadowSweep(
        { type: 'MultiPolygon', coordinates: [[footprint.coordinates[0], ring], neighbour.coordinates] },
        3,
        east,
      )
      expect(shaded(shade, 4, 0)).toBe(true)
      expect(shaded(shade, -4, 0)).toBe(false)
      expect(shaded(shade, -6, 20)).toBe(true)
      expect(shaded(shade, -6, 14)).toBe(false)
    }
  })

  it('declines unusable lighting or geometry instead of inventing a projection', () => {
    expect(() => shadowSweep(footprint, NaN, east)).toThrow(/height/)
    expect(() => shadowSweep(footprint, 8, { ...east, altitude: 0 })).toThrow(/elevation/)
    expect(() => shadowSweep(footprint, 8, { ...east, azimuth: Infinity })).toThrow(/azimuth/)
    expect(() => shadowSweep({ type: 'Polygon', coordinates: [] }, 8, east)).toThrow(/nonempty/)
    const nearDateLine = siteRectangle([-179.9998, 0], 10, 10)
    expect(() => shadowSweep(nearDateLine, 100, east)).toThrow(/date line/)
  })
})
