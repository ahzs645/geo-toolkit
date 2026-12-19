import { describe, expect, it } from 'vitest'
import { OrthographicCamera, Scene, Vector3 } from 'three'
import { createLocalMesh, createLocalSurface, interpolateLocalView, localFitZoom } from './local-scene.js'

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

describe('continuous local views', () => {
  it('interpolates along the shorter turn with independent framing', () => {
    const a = { cx: 20, cy: 5, tilt: 0, azimuth: Math.PI - 0.1, target: new Vector3(0, 1, 2), zoom: 2 }
    const b = { cx: 50, cy: 9, tilt: 1, azimuth: -Math.PI + 0.1, target: new Vector3(4, 5, 6), zoom: 8 }
    const mid = interpolateLocalView(a, b, 0.5)
    expect(mid.target.toArray()).toEqual([2, 3, 4])
    expect(mid.azimuth).toBeCloseTo(Math.PI)
    expect([mid.cx, mid.cy, mid.tilt, mid.zoom]).toEqual([35, 7, 0.5, 4])
    expect(interpolateLocalView(b, a, 0.5).target).toEqual(mid.target)
    expect(a.target.toArray()).toEqual([0, 1, 2])
    expect(() => interpolateLocalView(a, b, NaN)).toThrow(RangeError)
  })
  it('opens and closes registered surfaces without changing measurements or retaining an old palette', () => {
    const layer = createLocalSurface(triangle, new Float32Array([6, 4, 10]))
    const { geometry } = layer.object
    const black = new Uint8Array(9)
    const height = () => geometry.getAttribute('position').getY(2)
    const red = () => geometry.getAttribute('color').getX(0)
    layer.seek(0.5, black, 1)
    expect(height()).toBe(6)
    expect(red()).toBe(0)
    expect(geometry.boundingBox).toBeNull()
    layer.seek(1, triangle.colors, 1)
    expect(height()).toBe(10)
    expect(red()).toBe(1)
    layer.seek(0)
    expect(height()).toBe(2)
    expect(triangle.positions[7]).toBe(2)
    expect(triangle.colors[0]).toBe(255)
    expect(() => layer.seek(0.5, new Uint8Array(4))).toThrow(RangeError)
    expect(() => createLocalSurface(triangle, new Float32Array([0, NaN, 2]))).toThrow(RangeError)
    layer.dispose()
  })
})
