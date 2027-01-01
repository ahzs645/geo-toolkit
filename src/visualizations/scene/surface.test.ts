import { describe, expect, it } from 'vitest'
import { sceneView } from './camera.js'
import { voxelSurface } from './surface.js'
import type { PointSceneProps } from './types.js'

const side = 32
const plane = side * side
const size = 0.5
const bounds: PointSceneProps['bounds'] = [-8, -8, 0, 8, 8, 16]
const address = (x: number, y: number, z: number) => x + side * y + plane * z
const xyz = Float32Array.from({ length: 3 * side ** 3 }, (_, i) => {
  const axis = i % 3
  return bounds[axis] + size * (0.5 + (Math.floor(i / (3 * side ** axis)) % side))
})
const omit = (cell: number) => xyz.filter((_, i) => Math.floor(i / 3) !== cell)
const view = (azimuth: number, elevation: number, zoom = 1) =>
  sceneView(
    { camera: { azimuth, elevation, zoom, panX: 0, panY: 0 }, positions: xyz, voxelSize: size, bounds },
    1116,
    749,
  ).matrix

describe('dense voxel draw indices', () => {
  it('keeps the original frontmost voxel IDs and winding on opposite sides of a partially open volume', () => {
    const hole = address(5, 13, side - 1)
    const surface = voxelSurface(omit(hole), size)!
    const top = surface(view(0, 90), bounds)!
    const bottom = surface(view(0, -90), bounds)!
    expect(top.length).toBe(6 * plane)
    expect(bottom.length).toBe(6 * plane)
    const exposed = hole - plane
    expect(top.includes(12 * exposed + 8)).toBe(true)
    expect(bottom.includes(12 * exposed + 8)).toBe(false)
    expect([...bottom.slice(0, 6)]).toEqual([8, 9, 11, 8, 11, 10])
    expect(top.includes(12 * (hole - 2 * plane) + 8)).toBe(false)
  })

  it('requires full coverage of the projected square, preserving oblique neighbours and holes', () => {
    const surface = voxelSurface(xyz, size)!
    const matrix = view(-30, 28)
    const faces = surface(matrix, bounds)!
    expect(faces.length).toBeLessThan(3 * xyz.length)
    const source = address(10, 16, 29)
    const top = 12 * source + 8
    expect(faces.includes(top)).toBe(false)
    expect(faces.includes(top + 12 * plane)).toBe(true)
    // At layer 31 this face covers two X cells and two Y cells. Any missing
    // blocker must keep the face available for both the display and the pick.
    for (const x of [11, 12]) {
      for (const y of [13, 14]) {
        const open = voxelSurface(omit(address(x, y, 31)), size)!
        expect(open(matrix, bounds)!.includes(top)).toBe(true)
      }
    }
    expect(surface(view(-30, 28, 4), bounds)).toBe(faces)
    expect(surface(view(150, -28), bounds)).not.toBe(faces)
    expect(surface(matrix, [-4, -8, 0, 8, 8, 16])).toBeNull()
  })

  it('falls back on sparse, overlapping, imprecise, small or nonregular input', () => {
    expect(voxelSurface(xyz.slice(0, 9), size)).toBeNull()
    expect(voxelSurface(xyz, 0.1)).toBeNull()
    expect(voxelSurface(xyz, 0.125)).toBeNull()
    for (const x of [xyz[3], xyz[0] + size / 2, xyz[0] + 0.0001, NaN, 1e7]) {
      const invalid = xyz.slice()
      invalid[0] = x
      expect(voxelSurface(invalid, size)).toBeNull()
    }
  })
})
