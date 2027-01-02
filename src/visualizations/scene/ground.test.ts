import { describe, expect, it, vi } from 'vitest'
import { projectPoint, sceneView, type SceneView } from './camera.js'
import { clearBox, groundBox, groundLayer } from './ground.js'
import type { PointSceneProps, SceneGround } from './types.js'

type XYZ = [number, number, number]
const plot = {
  bounds: [0, 0, 0, 50, 50, 30] as PointSceneProps['bounds'],
  positions: new Float32Array(30000),
  camera: { azimuth: -30, elevation: 28, zoom: 1, panX: 0, panY: 0 },
}
/** Two triangles 600 m across round the plot, with a 40 m hill in one corner. */
const ground: SceneGround = {
  positions: new Float32Array([-275, -275, 0, 325, -275, 0, 325, 325, 40, -275, -275, 0, 325, 325, 40, -275, 325, 0]),
  uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 1, 1, 0, 0, 0]),
  image: {} as ImageBitmap,
}
const corners: XYZ[] = [
  [-275, -275, 0],
  [325, -275, 0],
  [325, 325, 40],
  [-275, 325, 0],
]
const windowDepth = ({ matrix: m, origin }: SceneView, p: XYZ) => {
  const at = (i: number) => m[i + 12] + [0, 1, 2].reduce((sum, k) => sum + m[4 * k + i] * (p[k] - origin[k]), 0)
  return { depth: (1 + at(2) / at(3)) / 2, w: at(3) }
}
const columns = ({ matrix }: SceneView) => [0, 1, 3].map((row) => [0, 4, 8, 12].map((col) => matrix[row + col]))

describe('ground outside the scene', () => {
  it.each([0, 60])('widens only the depth range at a field of view of %s', (fieldOfView) => {
    for (const elevation of [4, 28, 90])
      for (const azimuth of [-30, 45, 180]) {
        const props = { ...plot, fieldOfView, camera: { ...plot.camera, azimuth, elevation, zoom: 1.7, panX: 12 } }
        const bare = sceneView(props, 900, 600)
        const view = sceneView({ ...props, ground, groundHeight: -6 }, 900, 600)
        // Screen position, size and eye stay as they were. Only the row that makes depth changes.
        expect(columns(view)).toEqual(columns(bare))
        expect([view.diameter, view.eye, view.perspective?.focalPixels]).toEqual([
          bare.diameter,
          bare.eye,
          bare.perspective?.focalPixels,
        ])
        for (const [x, y, z] of corners) {
          const { depth, w } = windowDepth(view, [x, y, z - 6])
          // In perspective the nearest ground can be behind the eye. The rest is inside the clip planes.
          if (w > 0.06) {
            expect(depth).toBeGreaterThan(0)
            expect(depth).toBeLessThan(1)
          }
        }
      }
  })

  it('draws every corner of the ground that is before the eye, where the scene alone would clip it', () => {
    const far: XYZ = [325, 325, 40]
    expect(
      windowDepth(sceneView({ ...plot, camera: { ...plot.camera, azimuth: 45 } }, 900, 600), far).depth,
    ).toBeGreaterThan(1)
    const camera = { ...plot.camera, azimuth: 45, elevation: 0, zoom: 0.5 }
    expect(projectPoint(sceneView({ ...plot, camera }, 2400, 900), far)).toBeNull()
    expect(projectPoint(sceneView({ ...plot, camera, ground }, 2400, 900), far)).not.toBeNull()
  })

  it.each([0, 60])('keeps the eye-dome response of the points at a field of view of %s', (fieldOfView) => {
    const response = (view: SceneView) => {
      const a = windowDepth(view, [25, 25, 15]).depth
      const b = windowDepth(view, [25.3, 25.4, 15.2]).depth
      // The same arithmetic as the lighting shader.
      const { perspective, pixelsPerDepth } = view
      return perspective
        ? ((a - b) / (perspective.depthOrigin - b)) * perspective.focalPixels
        : (a - b) * pixelsPerDepth
    }
    const bare = response(sceneView({ ...plot, fieldOfView }, 900, 600))
    const draped = response(sceneView({ ...plot, fieldOfView, ground }, 900, 600))
    expect(Math.abs(draped / bare - 1)).toBeLessThan(0.002)
  })

  it('resolves a few tenths of a millimetre at the plot with a 24-bit depth buffer', () => {
    for (const fieldOfView of [0, 60]) {
      const view = sceneView({ ...plot, fieldOfView, ground }, 900, 600)
      const step = windowDepth(view, [25, 25, 14]).depth - windowDepth(view, [25, 25, 15]).depth
      expect(2 ** -24 / Math.abs(step)).toBeLessThan(0.0005)
    }
  })

  it('rejects broken coordinates and an unusable height', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, NaN, 0, 1, 0])
    expect(() => sceneView({ ...plot, ground: { ...ground, positions } }, 90, 60)).toThrow(/Ground coordinates/)
    expect(() => sceneView({ ...plot, ground, groundHeight: NaN }, 90, 60)).toThrow(/camera/)
    expect(groundBox(ground.positions)).toEqual([-275, -275, 0, 325, 325, 40])
  })

  it('protects the scene above its base, not the ground it stands on', () => {
    expect(clearBox([0, 0, -2, 50, 50, 30], 0, [25, 25, 14])).toEqual({ low: [-25, -25, -12.5], high: [25, 25, 16] })
    expect(clearBox([0, 0, 0, 50, 50, 30], -40, [0, 0, 0]).low[2]).toBe(1.5)
  })
})

/** Counts the calls that cost memory. Everything else answers with a harmless value. */
function fakeContext() {
  const calls: string[] = []
  const gl = new Proxy({} as Record<string, unknown>, {
    get(target, name: string) {
      if (name in target) return target[name]
      if (/^[A-Z_0-9]+$/.test(name)) return name === 'NO_ERROR' ? 0 : name.length
      return (target[name] = vi.fn(() => {
        calls.push(name)
        if (name.startsWith('create')) return {}
        if (name === 'getProgramParameter') return true
        if (name === 'getError') return 0
        return null
      }))
    },
  }) as unknown as WebGL2RenderingContext
  const count = (pattern: RegExp) => calls.filter((name) => pattern.test(name)).length
  return { gl, count, clear: () => calls.splice(0) }
}

describe('ground buffers', () => {
  const view = sceneView({ ...plot, ground }, 900, 600)
  it('uploads each array and the image once, whatever the camera, height and opacity do', () => {
    const { gl, count, clear } = fakeContext()
    const layer = groundLayer(gl)
    layer.draw(ground, 0, plot.bounds, view, 'plain')
    expect([count(/^bufferData$/), count(/^texImage2D$/), count(/^generateMipmap$/)]).toEqual([2, 1, 1])
    clear()
    layer.draw({ ...ground, opacity: 0.4 }, -12, plot.bounds, view, 'lit')
    layer.draw(ground, 3, plot.bounds, view, 'picking')
    expect(count(/^(bufferData|texImage2D)$/)).toBe(0)
    // Solid pixels and then faded ones, but solid ones alone for picking.
    expect(count(/^drawArrays$/)).toBe(3)
    layer.draw({ ...ground, image: {} as ImageBitmap }, 0, plot.bounds, view, 'plain')
    expect([count(/^bufferData$/), count(/^texImage2D$/)]).toEqual([0, 1])
  })

  it('frees everything it made and refuses mismatched arrays', () => {
    const { gl, count, clear } = fakeContext()
    const layer = groundLayer(gl)
    expect(() => layer.draw({ ...ground, uvs: new Float32Array(4) }, 0, plot.bounds, view, 'plain')).toThrow(/UV pair/)
    clear()
    layer.release()
    layer.release()
    expect([
      count(/^deleteTexture$/),
      count(/^deleteBuffer$/),
      count(/^deleteProgram$/),
      count(/^deleteVertexArray$/),
    ]).toEqual([1, 2, 1, 1])
  })
})
