import { describe, expect, it } from 'vitest'
import { pointClusters, type PointClusterLevel } from './point-clusters.js'

/** A place `x` and `y` pixels from the middle of the world at zoom 10. */
const world = 512 * 2 ** 10
const place = (x: number, y = 0): [number, number] => [
  (x / world) * 360,
  (Math.atan(Math.sinh((-2 * Math.PI * y) / world)) * 180) / Math.PI,
]
const everyone = ({ clusters, singles }: PointClusterLevel) =>
  [...clusters.flatMap((c) => c.members), ...singles].sort((a, b) => a - b)

describe('point clusters', () => {
  it('joins points within the radius on screen, at the middle of all of them', () => {
    const index = pointClusters([place(0), place(30), place(0, 45), place(200)], { radius: 50, maxZoom: 10 })
    const { clusters, singles } = index.at(10.9)
    expect(singles).toEqual([3])
    expect(clusters).toHaveLength(1)
    expect(clusters[0].members).toEqual([0, 1, 2])
    expect(clusters[0].longitude).toBeCloseTo(place(10)[0], 9)
    expect(clusters[0].latitude).toBeCloseTo(place(0, 15)[1], 9)
    // Two zooms out the last is 50 pixels away.
    expect(index.at(7).clusters[0].members).toEqual([0, 1, 2, 3])
  })

  it('splits as the map zooms in, and leaves points alone past the radius', () => {
    const index = pointClusters([place(0), place(30)], { radius: 50 })
    expect(index.at(10).clusters).toHaveLength(1)
    expect(index.at(11)).toEqual({ clusters: [], singles: [0, 1] })
  })

  it('keeps every point once at each zoom, nested in the clusters further out', () => {
    let seed = 7
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const points = Array.from({ length: 3000 }, () => place(random() * 4000, random() * 4000))
    const index = pointClusters(points, { radius: 60, maxZoom: 14 })
    const all = points.map((_, i) => i)
    let closer: PointClusterLevel | undefined
    for (let zoom = 14; zoom >= 0; zoom--) {
      const level = index.at(zoom)
      expect(everyone(level)).toEqual(all)
      const home = new Map(level.clusters.flatMap((c, i) => c.members.map((m) => [m, i] as const)))
      for (const { members } of closer?.clusters ?? []) expect(new Set(members.map((m) => home.get(m))).size).toBe(1)
      // What is still single has no single within the radius.
      const world = 512 * 2 ** (zoom - 10)
      const near = level.singles.some((a, i) =>
        level.singles
          .slice(i + 1)
          .some(
            (b) => Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]) * (world / 360) * 2 ** 10 < 59,
          ),
      )
      expect(near).toBe(false)
      closer = level
    }
    expect(index.at(0).clusters).toHaveLength(1)
  })

  it('joins points at one place at any zoom, and takes no place for none', () => {
    const index = pointClusters([place(5), null, place(5), [Number.NaN, 1]], { radius: 0, maxZoom: 20 })
    expect(everyone(index.at(24))).toEqual([0, 2])
    expect(index.at(24).clusters).toHaveLength(1)
    expect(pointClusters([], { radius: 40 }).at(3)).toEqual({ clusters: [], singles: [] })
  })
})
