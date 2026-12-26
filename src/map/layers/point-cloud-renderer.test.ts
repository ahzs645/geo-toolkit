import { describe, expect, it } from 'vitest'
import { pointColumns, type PointCloud } from '../../point-clouds/index.js'
import { mercator, PointPlan } from './point-cloud-renderer.js'

/** 100 000 points over a square of 0.1 degrees, in thousandths of a hundredth. Heights rise to the east. */
function cloud(): PointCloud {
  const count = 100_000
  const made = { ...pointColumns(count, false), count, scale: [1e-5, 1e-5, 0.01], offset: [-123, 49, 100], system: {}, files: [] } as PointCloud // prettier-ignore
  for (let i = 0; i < count; i++) {
    made.x[i] = (i * 7919) % 10_000
    made.y[i] = (i * 104_729) % 9_973
    made.z[i] = made.x[i]
    made.classes[i] = i % 4 ? 5 : 2
  }
  return made
}
const table = Uint8Array.from({ length: 768 }, (_, i) => Math.floor(i / 3))
const plan = (more = {}) => new PointPlan({ cloud: cloud(), toLngLat: (x, y) => [x, y], zMetres: 1, paint: { by: 'z', low: 100, high: 200, table }, limit: 10_000, ...more }) // prettier-ignore
/** A matrix that shows the box between two places, from straight above. */
function above(of: PointPlan, from: [number, number], to: [number, number]) {
  const [a, b] = [mercator(from), mercator(to)].map((p) => p.map((v, i) => v - of.origin[i]))
  const [w, h] = [b[0] - a[0], b[1] - a[1]]
  // prettier-ignore
  return { matrix: Float64Array.of(2 / w, 0, 0, 0, 0, 2 / h, 0, 0, 0, 0, 1, 0, -1 - (2 * a[0]) / w, -1 - (2 * a[1]) / h, 0, 1), zFactor: 0, base: 0 }
}

describe('a point cloud’s plan', () => {
  it('thins a wide view evenly and shows every point of a close one', () => {
    const of = plan()
    const wide = of.choose(above(of, [-123.1, 48.9], [-122.8, 49.2]))
    expect(wide.inView).toBe(100_000)
    expect(wide.shown).toBeGreaterThanOrEqual(10_000)
    expect(wide.shown).toBeLessThan(10_100)
    const close = of.choose(above(of, [-122.9999, 49.0001], [-122.99, 49.01]))
    expect(close.tiles.length).toBeGreaterThan(0)
    expect(close.tiles.length).toBeLessThan(of.tiles.length)
    expect(close.inView).toBeLessThan(40_000)
    expect(of.choose(above(of, [10, 10], [11, 11])).tiles).toHaveLength(0)
  })
  it('puts points where they are, coloured by height, and only those that pass', () => {
    const data = cloud()
    const of = plan({ cloud: data, passes: (i: number) => data.classes[i] === 2 })
    expect(of.tiles.reduce((so, t) => so + t.passing, 0)).toBe(25_000)
    expect([of.low, of.high]).toEqual([100, 199.99])
    let points = 0
    for (const tile of of.tiles) {
      const bytes = of.fill(tile, tile.passing)
      const [numbers, colours] = [new Float32Array(bytes), new Uint8Array(bytes)]
      for (let n = 0; n < tile.passing; n++, points++) {
        const z = numbers[n * 4 + 2]
        // Height gives x back, and x the place it should be at.
        const [x] = mercator([-123 + (z - 100) / 1000, 49])
        expect(Math.abs(numbers[n * 4] + of.origin[0] - x)).toBeLessThan(2e-10)
        expect(Math.abs(colours[n * 16 + 12] - ((z - 100) / 100) * 256)).toBeLessThan(1.01)
      }
    }
    expect(points).toBe(25_000)
  })
})
