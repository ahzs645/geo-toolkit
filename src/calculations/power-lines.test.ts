import { describe, it, expect } from 'vitest'
import { powerRoute, spanView, powerGeometry, wireElevation, type Support } from './power-lines'
import { detectSupports, fitWireBands, vegetationProfile, type LineReturn } from './power-scan'

const base: Support = {
  point: [0, 0],
  design: 'delta',
  height: 30,
  attachments: [
    [-10, 24],
    [0, 24],
    [10, 24],
  ],
  sag: [8, 7, 8],
}
const last: Support = { ...base, point: [0.003, 0], sag: undefined }
describe('ordered power supports', () => {
  it('retains mapped spacing and follows a right angle in both camera orientations', () => {
    const route = powerRoute([base, { ...base, point: [0.003, 0] }, { ...last, point: [0.003, 0.002] }])
    expect(route[1].metres).toBeCloseTo(333.585, 2)
    expect(route[2].span).toBeNull()
    expect(route[1].axis).toBeCloseTo(Math.PI / 4)
    expect(spanView(route, 0).center).toEqual([0.0015, 0])
    expect(spanView(route, 1, 0.25, true)).toEqual({ center: [0.003, 0.0005], bearing: 90 })
    expect(() => spanView(route, 2)).toThrow()
  })
  it.each(['delta', 'pole', 'lattice'] as const)('connects %s endpoints and preserves sag on a slope', (design) => {
    const route = powerRoute([
      { ...base, design },
      { ...last, design },
    ])
    const segments = powerGeometry(route, [100, 110], { sections: 12 })
    const lines = segments.filter((s) => s.band === 1)
    expect(lines).toHaveLength(12)
    expect(lines[0].a).toEqual([0, 0, 124])
    expect(lines[5].b[2]).toBeCloseTo(122)
    expect(lines[11].b).toEqual([0.003, 0, 134])
    expect(segments.some((s) => s.part === 'structure')).toBe(true)
  })
  it('does not bridge missing terrain or missing wire records', () => {
    const route = powerRoute([base, { ...base, point: [0.001, 0] }, last])
    expect(powerGeometry(route, [90, null, 30]).some((s) => s.part === 'wire')).toBe(false)
    expect(powerGeometry(powerRoute([{ ...base, sag: undefined }, last]), [1, 2]).some((s) => s.band != null)).toBe(
      false,
    )
    expect(() => powerRoute([base, { ...last, point: base.point }])).toThrow()
    expect(() => powerRoute([{ ...base, sag: [1] }, last])).toThrow()
  })
})
describe('aligned scan', () => {
  const a = { x: 0, y: 0, top: 32, ground: 0 }
  const b = { ...a, x: 300, top: 42 }
  const points: LineReturn[] = Array.from({ length: 300 }, (_, i) => ({
    x: i,
    y: 0,
    z: wireElevation(26, 36, 7, i / 300),
    ground: 0,
  }))
  it('locates dense supports without counting isolated wire points', () => {
    const clouds = [0, 300].flatMap((x) =>
      Array.from({ length: 180 }, (_, i) => ({ x, y: i % 2 ? 5 : -5, z: 14 + i / 10, ground: 0 })),
    )
    const s = detectSupports([...points, ...clouds], { halfWidth: 10, minHeight: 10, minReturns: 100, minSpacing: 40 })
    expect(s.map((r) => r.x)).toEqual([0, 300])
  })
  it('rejects empty bands and resists contaminated bins', () => {
    const samples = points.map((p) => (p.x > 150 && p.x < 170 ? { ...p, z: p.z + 7 } : p))
    const fit = fitWireBands(samples, a, b, [0, 10], { radius: 1, minHeight: 10, endBuffer: 3 })
    expect(fit[0]?.sag).toBeCloseTo(7, 1)
    expect(fit[1]).toBeNull()
  })
  it('keeps missing samples and signed gaps distinct', () => {
    const fit = fitWireBands(points, a, b, [0], { radius: 1, minHeight: 10, endBuffer: 3 })
    const veg = [
      { ...points[150], z: 25, vegetation: true },
      { ...points[150], z: 22, vegetation: true },
      { ...points[60], y: 5, vegetation: true },
    ]
    const gaps = vegetationProfile([...points, ...veg], a, b, fit, { bins: 3, radius: 1, endBuffer: 2 })
    expect(gaps[0]).toBeNull()
    expect(gaps[1]?.gap).toBeCloseTo(-1, 1)
    expect(gaps[2]).toBeNull()
  })
})
