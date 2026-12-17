import { describe, expect, it } from 'vitest'
import { OrthographicCamera, Scene } from 'three'
import { createLocalMesh, localFitZoom } from './local-scene.js'

const triangle = {
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 0, 2, 0]),
  colors: new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255]),
  indices: new Uint16Array([0, 1, 2]),
}

describe('local model', () => {
  it('fits projected dimensions, keeps the display colours and detaches on disposal', () => {
    const scene = new Scene()
    const mesh = createLocalMesh(triangle)
    scene.add(mesh.object)
    const camera = new OrthographicCamera()
    const { geometry } = mesh.object
    expect(geometry.getAttribute('color').getX(0)).toBe(1)
    expect(geometry.groups).toEqual([{ start: 0, count: 3, materialIndex: 0 }])
    expect(localFitZoom(geometry, camera, { width: 400, height: 300 })).toBe(100)
    camera.rotateZ(Math.PI / 2)
    expect(localFitZoom(geometry, camera, { width: 400, height: 300 })).toBeCloseTo(75)
    mesh.dispose()
    expect(scene.children).toHaveLength(0)
  })
  it('rejects a bad index, an incomplete colour or a non-finite position before allocating the drawing', () => {
    expect(() => createLocalMesh({ ...triangle, indices: new Uint32Array([0, 1, 3]) })).toThrow(RangeError)
    expect(() => createLocalMesh({ ...triangle, colors: new Uint8Array(7) })).toThrow(RangeError)
    expect(() => createLocalMesh({ ...triangle, positions: triangle.positions.map(() => NaN) })).toThrow(RangeError)
  })
})
