import { describe, expect, it } from 'vitest'
import { projectPoint, sceneView, translate, zoomAt, type SceneView } from './camera.js'
import type { PointSceneProps, SceneCamera } from './types.js'

type XYZ = [number, number, number]
type Bounds = PointSceneProps['bounds']
const camera: SceneCamera = { azimuth: 0, elevation: 0, zoom: 1, panX: 0, panY: 0 }
const sample = {
  bounds: [-10, -8, -5, 10, 8, 5] as Bounds,
  camera,
  fieldOfView: 60,
  positions: new Float32Array(30000),
}

function clip({ matrix, origin }: SceneView, point: XYZ, round: (value: number) => number = Number) {
  return [0, 1, 2, 3].map((i) => {
    let value = 0
    for (let k = 0; k < 3; k++) {
      const local = round(round(point[k]) - origin[k])
      value = round(value + round(matrix[4 * k + i] * local))
    }
    return round(value + matrix[i + 12])
  })
}

describe('perspective point camera', () => {
  it('keeps the default orthographic matrix byte-for-byte and rejects unsupported projections', () => {
    const legacy = { ...sample, fieldOfView: undefined, voxelSize: 0.5 }
    const view = sceneView(legacy, 800, 450)
    expect(view.perspective).toBeUndefined()
    expect(sceneView({ ...legacy, fieldOfView: 0 }, 800, 450)).toEqual(view)
    expect(() => sceneView({ ...sample, voxelSize: 1 }, 800, 450)).toThrow(/perspective.*voxels/i)
    for (const fieldOfView of [-60, 0.1, 9.99, 100.01, NaN, Infinity])
      expect(() => sceneView({ ...sample, fieldOfView }, 800, 450)).toThrow(/fieldOfView/)
    expect(() => sceneView({ ...sample, bounds: [0, 0, 0, 1e100, 1, 1] }, 800, 450)).toThrow(/bounds/)
  })

  it('matches a pinhole camera on each depth plane and projects CSS pixels after the w divide', () => {
    const view = sceneView(sample, 800, 450)
    const { focalPixels, depthOrigin } = view.perspective!
    const distance = 1 / view.matrix[7]
    const halfDepth = 1 / view.matrix[6]
    const near = distance - halfDepth
    const far = distance + halfDepth
    expect(focalPixels).toBeCloseTo(225 * Math.sqrt(3), 10)
    expect(depthOrigin).toBeCloseTo(far / (far - near), 5)
    const depths = []
    for (const y of [-8, 0, 8]) {
      const point: XYZ = [2, y, 1]
      const [x, yScreen] = projectPoint(view, point)!
      const projectedMetre = focalPixels / (distance + y)
      expect(x - 400).toBeCloseTo(2 * projectedMetre, 4)
      expect(225 - yScreen).toBeCloseTo(projectedMetre, 4)
      const [, , z, w] = clip(view, point)
      expect(w).toBeCloseTo((distance + y) / distance, 6)
      const depth = (1 + z / w) / 2
      expect(depth).toBeGreaterThan(0)
      expect(depth).toBeLessThan(1)
      expect(depth).toBeCloseTo(depthOrigin - (far * near) / ((far - near) * (distance + y)), 5)
      depths.push(depth)
    }
    expect(depths[0]).toBeLessThan(depths[1])
    expect(depths[1]).toBeLessThan(depths[2])
    expect((depths[1] - depths[0]) / (depthOrigin - depths[0])).toBeCloseTo(8 / distance, 5)
    expect(projectPoint(view, [0, -distance, 0])).toBeNull()
    expect(projectPoint(view, [0, -2 * distance, 0])).toBeNull()
    expect(projectPoint(view, [0, halfDepth + 1, 0])).toBeNull()
    expect(projectPoint(view, [0, -halfDepth - 1, 0])).toBeNull()
    expect(projectPoint(view, [1e6, 0, 0])).toBeNull()
    expect(projectPoint(view, [0, NaN, 0])).toBeNull()
  })

  it('keeps points at every depth under the cursor when panning and zooming to both limits', () => {
    const frames = (camera: SceneCamera) => sceneView({ ...sample, camera }, 515, 842)
    const initial = { ...camera, azimuth: -30, elevation: 28 }
    const panned = translate(initial, 18, -22)
    const view = frames(panned)
    for (const point of [
      [-3, -4, 2],
      [2, 1, -3],
      [0, 0, 0],
    ] as XYZ[]) {
      const [x, y] = projectPoint(view, point)!
      const [x0, y0] = projectPoint(frames(initial), point)!
      expect(x - x0).toBeCloseTo(18, 4)
      expect(y - y0).toBeCloseTo(-22, 4)
      for (const factor of [0.001, 1.8, 999]) {
        const zoomed = zoomAt(panned, factor, x - 515 / 2, y - 421)
        const next = frames(zoomed)
        const [u, v] = projectPoint(next, point)!
        expect(u).toBeCloseTo(x, 3)
        expect(v).toBeCloseTo(y, 3)
        expect(next.perspective!.focalPixels).toBe(view.perspective!.focalPixels * zoomed.zoom)
        expect(next.perspective!.depthOrigin).toBe(view.perspective!.depthOrigin)
      }
    }
  })

  it('fits all eight corners and sprite radii on narrow, flat and offset scenes, including the poles', () => {
    const boxes: Bounds[] = [
      sample.bounds,
      [2, 3, 4, 2, 3, 4],
      [-1e-9, -2e-9, -3e-9, 1e-9, 2e-9, 3e-9],
      [0, 0, -1e6, 0, 0, 1e6],
      [-2e12, -1, 0, 2e12, 1, 0.001],
      [1e8, 5e6, 0, 1e8 + 8, 5e6 + 1.5, 1],
      [-400, 121.04, 1, 700, 121.04, 18],
    ]
    const angles = [
      [0, 0],
      [90, 0],
      [180, -90],
      [-42, 90],
      [-30, 28],
      [71, -48],
    ]
    let worstMargin = Infinity
    let largestDepth = 0
    for (const bounds of boxes)
      for (const [width, height] of [
        [320, 900],
        [1500, 177],
        [720, 720],
      ])
        for (const fieldOfView of [10, 60, 100])
          for (const [azimuth, elevation] of angles) {
            const view = sceneView(
              { ...sample, bounds, fieldOfView, camera: { ...camera, azimuth, elevation } },
              width,
              height,
            )
            const centre = [0, 1, 2].map((i) => (bounds[i] + bounds[i + 3]) / 2) as XYZ
            expect(clip(view, centre)[3]).toBeCloseTo(1, 5)
            const [cx, cy] = projectPoint(view, centre)!
            expect(cx).toBeCloseTo(width / 2, 3)
            expect(cy).toBeCloseTo(height / 2, 3)
            for (const x of [bounds[0], bounds[3]])
              for (const y of [bounds[1], bounds[4]])
                for (const z of [bounds[2], bounds[5]]) {
                  const point: XYZ = [x, y, z]
                  const [u, v, depth, w] = clip(view, point, Math.fround)
                  if (!(w > 0 && projectPoint(view, point))) throw Error('Clipped a scene corner')
                  const edge = Math.min(((1 - Math.abs(u / w)) * width) / 2, ((1 - Math.abs(v / w)) * height) / 2)
                  worstMargin = Math.min(worstMargin, edge - view.diameter / (2 * w) - 0.05 * Math.min(width, height))
                  largestDepth = Math.max(largestDepth, Math.abs(depth / w))
                }
          }
    expect(worstMargin).toBeGreaterThan(-0.001)
    expect(largestDepth).toBeLessThan(1)
  })
})
