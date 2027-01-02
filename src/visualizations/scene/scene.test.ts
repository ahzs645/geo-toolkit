import { describe, expect, it } from 'vitest'
import { orbit, projectPoint, sceneView, translate, zoomAt } from './camera.js'
import { keyboardCamera } from './interactions.js'
import {
  filledPreviewLimit,
  isDense,
  nearestId,
  pickRadiusPixels,
  pointPreviewLimit,
  previewIndices,
  primitiveIds,
} from './renderer.js'
import { batchSize, sceneTextureRows } from './shader.js'
import { coveredWalls } from './walls.js'
import type { SceneCamera, PointSceneProps } from './types.js'

const camera: SceneCamera = { azimuth: 0, elevation: 0, zoom: 1, panX: 0, panY: 0 }
const cloud = {
  camera,
  bounds: [-5, -7, -9, 5, 7, 9] as PointSceneProps['bounds'],
  positions: new Float32Array(9),
}
type XYZ = [number, number, number]
const origin: XYZ = [0, 0, 0]
const east: XYZ = [1, 0, 0]
const north: XYZ = [0, 1, 0]
const up: XYZ = [0, 0, 1]

it('fits dense point and voxel scenes on minimum WebGL 2 texture limits', () => {
  const limit = 2048
  for (const count of [0, 1, batchSize - 1, batchSize, batchSize + 1, 538823, 750000, 1_000_000]) {
    const rows = sceneTextureRows(count, limit)
    expect(rows).toBeLessThanOrEqual(limit)
    expect(rows * batchSize).toBeGreaterThanOrEqual(count)
    expect(rows * batchSize - count).toBeLessThanOrEqual(batchSize)
  }
  expect(batchSize * 12).toBeLessThan(65536)
  expect(() => sceneTextureRows(limit * batchSize + 1, limit)).toThrow(/Too many points/)
})

describe('equal-scale local metre view', () => {
  it.each([
    [0, 0, east, up, north],
    [0, 90, east, north, [0, 0, -1]],
    [0, -90, east, [0, -1, 0], up],
    [180, 0, [-1, 0, 0], up, [0, -1, 0]],
    [90, 0, [0, -1, 0], up, east],
    [-90, 0, north, up, [-1, 0, 0]],
  ] as [number, number, XYZ, XYZ, XYZ][])(
    'preserves right, up and depth at azimuth %s and elevation %s',
    (azimuth, elevation, right, above, behind) => {
      const view = sceneView({ ...cloud, camera: { ...camera, azimuth, elevation } }, 640, 480)
      const [x, y] = projectPoint(view, origin)!
      const [xr, yr] = projectPoint(view, right)!
      const [xa, ya] = projectPoint(view, above)!
      const [xb, yb] = projectPoint(view, behind)!
      expect(xr).toBeGreaterThan(x)
      expect(yr).toBeCloseTo(y)
      expect(xa).toBeCloseTo(x)
      expect(ya).toBeLessThan(y)
      expect(xr - x).toBeCloseTo(y - ya)
      expect(xb).toBeCloseTo(x)
      expect(yb).toBeCloseTo(y)
      expect(behind.reduce((d, v, i) => d + v * view.matrix[i * 4 + 2], 0)).toBeGreaterThan(0)
    },
  )

  it('keeps the eye-dome depth scale invariant under uniform changes of world units', () => {
    const view = sceneView(cloud, 600, 400)
    const scaled = sceneView({ ...cloud, bounds: [-50, -70, -90, 50, 70, 90] }, 600, 400)
    const zoomed = sceneView({ ...cloud, camera: { ...camera, zoom: 2 } }, 600, 400)
    expect(scaled.pixelsPerDepth).toBeCloseTo(view.pixelsPerDepth)
    expect(zoomed.pixelsPerDepth).toBeCloseTo(2 * view.pixelsPerDepth)
    expect((view.pixelsPerDepth * view.matrix[6]) / 2).toBeCloseTo(300 * view.matrix[0])
  })

  it('fits every outer cube corner on short and narrow screens at varied angles', () => {
    const bounds: PointSceneProps['bounds'] = [2, -50, 130, 8, 90, 210]
    for (const [w, h] of [
      [320, 860],
      [1050, 180],
      [550, 550],
    ]) {
      for (const [azimuth, elevation] of [
        [-30, 28],
        [90, -25],
        [180, 0],
        [44, 90],
        [-70, -90],
      ]) {
        const view = sceneView({ ...cloud, bounds, voxelSize: 2, camera: { ...camera, azimuth, elevation } }, w, h)
        for (const x of [1, 9])
          for (const y of [-51, 91])
            for (const z of [129, 211]) {
              const [sx, sy] = projectPoint(view, [x, y, z])!
              expect(Math.min(sx, sy, w - sx, h - sy)).toBeGreaterThanOrEqual(7)
            }
      }
    }
  })

  it('uses the supplied vertical extent for a column, including its base and top', () => {
    const view = sceneView(
      { ...cloud, bounds: [0, 0, 0, 0, 0, 10], voxelSize: 4, columnHeights: new Float32Array([10]) },
      400,
      400,
    )
    expect(projectPoint(view, [0, 0, 0])![1]).toBeCloseTo(380)
    expect(projectPoint(view, [0, 0, 10])![1]).toBeCloseTo(20)
  })

  it('handles coincident points, static attributes and very dense samples without changing source data', () => {
    const view = sceneView({ ...cloud, bounds: [3, 1, 7, 3, 1, 7] }, 300, 600)
    expect(projectPoint(view, [3, 1, 7])).toEqual([150, 300])
    expect(projectPoint(view, [3, 1, 8])).toBeNull()
    expect(projectPoint(view, [NaN, 1, 7])).toBeNull()
    const dense = { ...cloud, positions: new Float32Array(300000 * 3) }
    expect(sceneView(dense, 300, 600).diameter).toBeLessThan(view.diameter)
    expect(sceneView({ ...dense, pointSize: 3 }, 300, 600).diameter).toBe(3)
    expect(() => sceneView({ ...cloud, bounds: [1, 0, 0, 0, 0, 0] }, 320, 240)).toThrow(/bounds/)
    expect(() => sceneView({ ...cloud, voxelSize: -1 }, 320, 240)).toThrow(/camera/)
  })

  it('sizes sprites by overlay density in a column scene and respects an explicit diameter', () => {
    const positions = new Float32Array(3 * 180000)
    const overlayPoints = { positions, colors: new Uint8Array(positions.length) }
    const mixed = { ...cloud, voxelSize: 1, columnHeights: Float32Array.of(1, 2, 3), overlayPoints }
    const alone = sceneView({ ...cloud, positions }, 640, 480)
    expect(sceneView(mixed, 640, 480).diameter).toBe(alone.diameter)
    expect(sceneView({ ...mixed, pointSize: 5 }, 640, 480).diameter).toBe(5)
    expect(sceneView({ ...cloud, positions, overlayPoints }, 640, 480).diameter).toBeLessThan(alone.diameter)
  })

  it('pins the world location under the cursor during pan and zoom, including at zoom limits', () => {
    const frames = (camera: SceneCamera) => sceneView({ ...cloud, camera }, 720, 540)
    const initial = translate(orbit(camera, -30, 28), 20, 40)
    const [x, y] = projectPoint(frames(initial), [2, -3, 1])!
    for (const ratio of [0.001, 1.6, 100]) {
      const next = zoomAt(initial, ratio, x - 360, y - 270)
      const [x1, y1] = projectPoint(frames(next), [2, -3, 1])!
      expect(x1).toBeCloseTo(x, 3)
      expect(y1).toBeCloseTo(y, 3)
      expect(next.zoom).toBeGreaterThanOrEqual(0.5)
      expect(next.zoom).toBeLessThanOrEqual(30)
    }
  })

  it('handles keyboard camera commands without altering the supplied camera', () => {
    expect(keyboardCamera(camera, 'ArrowRight', false)?.azimuth).toBe(5)
    expect(keyboardCamera(camera, 'ArrowUp', false)?.elevation).toBe(5)
    expect(keyboardCamera(camera, 'ArrowLeft', true)?.panX).toBe(-20)
    expect(keyboardCamera(camera, 'ArrowDown', true)?.panY).toBe(20)
    expect(keyboardCamera(camera, '+', false)?.zoom).toBe(1.25)
    expect(keyboardCamera(camera, '-', false)?.zoom).toBe(0.8)
    expect(keyboardCamera(camera, 'Home', false)).toEqual({ ...camera, azimuth: -30, elevation: 28 })
    expect(keyboardCamera(camera, 'Tab', false)).toBeNull()
    expect(orbit(camera, 181, -100)).toEqual({ ...camera, azimuth: -179, elevation: -90 })
    expect(orbit(camera, -181, 100)).toEqual({ ...camera, azimuth: 179, elevation: 90 })
    expect(camera.azimuth).toBe(0)
  })
})

describe('depth-tested ID readback', () => {
  it('distinguishes exact centre picks from nearby marks on mouse and touch screens', () => {
    for (const touch of [false, true]) {
      expect(pickRadiusPixels(0, touch, 2)).toBe(0)
      for (const radius of [undefined, -2, NaN, Infinity]) {
        expect(pickRadiusPixels(radius, touch, 1.5)).toBe(touch ? 15 : 6)
      }
      expect(pickRadiusPixels(1.2, touch, 2)).toBe(3)
      expect(pickRadiusPixels(40, touch, 1)).toBe(12)
      expect(pickRadiusPixels(12, touch, 3)).toBe(24)
    }
    expect(nearestId(new Uint8Array(4), 0)).toBeNull()
    expect(nearestId(Uint8Array.of(1, 0, 0, 0), 0)).toBe(0)
  })
  it('returns the nearest covered pixel within a circular tolerance, including large point indices', () => {
    const pixels = new Uint8Array(5 * 5 * 4)
    const write = (x: number, y: number, index: number) =>
      new DataView(pixels.buffer).setUint32((y * 5 + x) * 4, index + 1, true)
    expect(nearestId(pixels, 2)).toBeNull()
    write(0, 0, 5)
    expect(nearestId(pixels, 2)).toBeNull()
    write(2, 4, 0)
    expect(nearestId(pixels, 2)).toBe(0)
    write(1, 2, 299999)
    expect(nearestId(pixels, 2)).toBe(299999)
    write(2, 2, 0x12345678)
    expect(nearestId(pixels, 2)).toBe(0x12345678)
  })
})

describe('overlay primitive indices', () => {
  it('preserves one identifier per overlay point, including unpickable occluders', () => {
    const ids = primitiveIds(Int32Array.of(80000, -1, 80010), 1)
    expect([...ids]).toEqual([80001, 0, 80011])
  })

  it('draws more points during a gesture where they fill their gaps', () => {
    const positions = new Float32Array(3 * 50000)
    expect(isDense({ positions })).toBe(true)
    expect(isDense({ positions, fillGaps: 'flat' })).toBe(false)
    expect(isDense({ positions: new Float32Array(3 * 200000), fillGaps: true })).toBe(true)
  })
  it('bounds dense overlay previews and covers the full source extent with no duplicate points', () => {
    expect([...previewIndices(3)]).toEqual([0, 1, 2])
    expect(previewIndices(200000, filledPreviewLimit)).toHaveLength(filledPreviewLimit)
    for (const count of [pointPreviewLimit + 1, 200000, 750000]) {
      const indices = previewIndices(count)
      expect(indices.length).toBe(pointPreviewLimit)
      expect(indices.every((v, i) => v < count && (!i || indices[i - 1] < v))).toBe(true)
      expect(indices[0]).toBe(0)
      expect(indices[indices.length - 1]).toBeGreaterThanOrEqual(count - Math.ceil(count / pointPreviewLimit))
    }
  })

  it('encodes triangle and line indices on each vertex, reserving zero for occluders', () => {
    expect([...primitiveIds(new Int32Array([0, 7, -1]), 2)]).toEqual([1, 1, 8, 8, 0, 0])
    expect([...primitiveIds(new Int32Array([2147483647]), 3)]).toEqual([2147483648, 2147483648, 2147483648])
    expect(() => primitiveIds(new Int32Array([-2]), 3)).toThrow(/indices/)
  })
})

describe('regular column wall reduction', () => {
  it('trims only the covered end of each shared wall, in west, east, south, north order', () => {
    const columns = new Float32Array([0, 0, 5, -1, 0, 2, 1, 0, 8, 0, -1, 5, 0, 1, 5])
    const cut = coveredWalls(columns, new Float32Array([10, 4, 4, 12, 2]), 1, 6)!
    expect([...cut.slice(0, 4)]).toEqual([4, -4, 10, 0])
    expect([...cut.slice(4, 8)]).toEqual([0, 4, 0, 0])
    expect([...cut.slice(8, 12)]).toEqual([4, 0, 0, 0])
    expect([...cut.slice(12, 16)]).toEqual([0, 0, 0, 0])
    expect([...cut.slice(16, 20)]).toEqual([0, 0, 2, 0])
    expect([...cut.slice(20)]).toEqual([0, 0, 0, 0])
  })
  it('leaves gaps and row boundaries open', () => {
    const xyz = new Float32Array([0, 0, 0, 0.5, 0, 5, 0, 0.5, 10])
    expect(coveredWalls(xyz, new Float32Array([1, 1, 1]), 0.5, 3)).toEqual(new Float32Array(12))
  })
  it('skips sparse, off-grid and stacked cells', () => {
    for (const coords of [
      [1e5, 0],
      [1.1, 0],
      [1, 0.25],
      [0, 0],
    ]) {
      expect(coveredWalls(new Float32Array([0, 0, 0, ...coords, 1]), new Float32Array([1, 1]), 1, 2)).toBeNull()
    }
  })
})
