import { describe, expect, it } from 'vitest'
import { boxScale, pixelsPerMetre, projectPoint, sceneView } from './camera.js'
import { pointSpacing } from './spacing.js'
import type { PointSceneProps } from './types.js'

const bounds: PointSceneProps['bounds'] = [0, 0, 0, 64, 64, 16]
/** n × n points, evenly over a square metre each side of `at`. */
const square = (x: number, y: number, n: number) =>
  Float32Array.from({ length: n * n * 3 }, (_, i) => {
    const k = Math.floor(i / 3)
    return [x + (k % n) / n, y + Math.floor(k / n) / n, 0.5][i % 3]
  })
const read = (grid: ReturnType<ReturnType<typeof pointSpacing>>, x: number, y: number) =>
  grid.cell * 2 ** ((-10 * grid.values[Math.floor(y / grid.cell) * grid.size[0] + Math.floor(x / grid.cell)]) / 255)

describe('point spacing', () => {
  it('reads the distance between points in each cell', () => {
    const grid = pointSpacing()(bounds, [square(8, 8, 20), square(40, 40, 10)])
    expect(grid.size).toEqual([64, 64, 16])
    expect(grid.cell).toBe(1)
    expect(read(grid, 8.5, 8.5)).toBeCloseTo(1 / 20, 2)
    expect(read(grid, 40.5, 40.5)).toBeCloseTo(1 / 10, 2)
  })
  it('gives an empty neighbour the density beside it, and keeps a stray as small as the rest', () => {
    const grid = pointSpacing()(bounds, [square(8, 8, 20), Float32Array.of(50.5, 50.5, 0.5)])
    expect(read(grid, 9.5, 8.5)).toBeCloseTo(read(grid, 8.5, 8.5), 5)
    expect(read(grid, 50.5, 50.5)).toBeCloseTo(1 / 20, 2)
    const thin = pointSpacing()(bounds, [square(8, 8, 20), square(50, 50, 2)])
    expect(read(thin, 50.5, 50.5)).toBeCloseTo(4 / 20, 1)
    expect(read(grid, 30.5, 30.5)).toBe(1)
  })
  it('adds and removes sets without counting the rest again, and keeps the grid while nothing changes', () => {
    const measure = pointSpacing()
    const coarse = square(8, 8, 10),
      fine = square(8, 8, 20)
    const first = measure(bounds, [coarse])
    expect(measure(bounds, [coarse])).toBe(first)
    const both = measure(bounds, [coarse, fine])
    expect(read(both, 8.5, 8.5)).toBeCloseTo(1 / Math.sqrt(500), 2)
    expect(measure(bounds, [coarse]).values).toEqual(first.values)
  })
})

describe('what a box takes of the view', () => {
  const camera = { azimuth: 0, elevation: 90, zoom: 1, panX: 0, panY: 0 }
  const view = (changes = {}, fieldOfView = 0) =>
    sceneView({ bounds, positions: new Float32Array(), camera: { ...camera, ...changes }, fieldOfView }, 400, 400)
  it('is the scale of the scene from a distance and grows towards the eye', () => {
    expect(boxScale(view(), bounds)).toBeCloseTo(pixelsPerMetre(view()), 6)
    const near = boxScale(view({}, 60), [20, 20, 12, 30, 30, 16])!,
      far = boxScale(view({}, 60), [20, 20, 0, 30, 30, 2])!
    expect(near).toBeGreaterThan(far)
  })
  it('is null only when all of the box is past one side', () => {
    const close = view({ zoom: 8 })
    expect(boxScale(close, [0, 0, 0, 10, 10, 10])).toBeNull()
    expect(boxScale(close, [0, 0, 0, 64, 64, 10])).not.toBeNull()
  })
  it('places a point past the edge only when asked', () => {
    const close = view({ zoom: 8 })
    expect(projectPoint(close, [0, 32, 0])).toBeNull()
    expect(projectPoint(close, [0, 32, 0], true)![0]).toBeLessThan(0)
  })
})
