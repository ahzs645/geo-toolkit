import { describe, expect, it } from 'vitest'
import { blendCamera, routeCamera, terrainPitch, type RouteStation } from './route-camera'

const line: RouteStation[] = [
  { point: [0, 0], metres: 0, bearing: 350 },
  { point: [-0.0002, 0.001], metres: 110, bearing: 10 },
  { point: [-0.0001, 0.0015], metres: 165, bearing: 10 },
]
describe('distance camera', () => {
  it('eases through north, keeps the target on the line and clamps at both ends', () => {
    const at = routeCamera(line, 80)
    expect(at(-1).center).toEqual(line[0].point)
    expect(at(55)).toMatchObject({ index: 0, fraction: 0.5, bearing: 350 })
    expect(at(110)).toMatchObject({ index: 1, fraction: 0, bearing: 360, center: line[1].point })
    expect(at(110.01).bearing).toBeCloseTo(at(109.99).bearing, 1)
    expect(at(200)).toMatchObject({ center: line[2].point, index: 1, fraction: 1 })
  })
  it('rejects unsupported routes and invalid distances', () => {
    expect(() => routeCamera([], 1)).toThrow()
    expect(() => routeCamera([line[0], line[0]], 1)).toThrow()
    expect(() => routeCamera(line, 0)).toThrow()
    expect(() => routeCamera(line, 5)(NaN)).toThrow()
  })
  it('uses the short arc and eases into a pose', () => {
    const a = { center: line[0].point, zoom: 10, pitch: 0, bearing: 10 }
    const b = { center: line[1].point, zoom: 18, pitch: 60, bearing: 350 }
    expect(blendCamera(a, b, 0.5)).toMatchObject({ zoom: 14, pitch: 30, bearing: 0 })
    expect(blendCamera(a, b, 0.25).zoom).toBeLessThan(12)
    expect(blendCamera(a, b, 1.2).center).toEqual(b.center)
  })
  it('backs off tilt for rising foreground and preserves unknowns', () => {
    expect(terrainPitch(60, 100, 220, 120)).toBeCloseTo(15)
    expect(terrainPitch(60, 100, 110, 120)).toBe(60)
    expect(terrainPitch(60, 100, 200, null)).toBe(60)
    expect(() => terrainPitch(60, 0, 0, 0)).toThrow()
  })
})
