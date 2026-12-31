// SPDX-License-Identifier: Apache-2.0
// Moved from OpenIndoorMaps with the modules it covers.
import { describe, expect, it } from 'vitest'
import { Box3, Frustum, Matrix4, OrthographicCamera, Vector3 } from 'three'
import { blockBounds, indicesPerBlock, type IndoorDrawing } from './geometry.js'
import { sceneBuffer } from './scene-buffer.js'
import { createMesh } from './scene-mesh.js'
import { routeFrame, routeZoom, sceneMotion } from './scene-motion.js'
import { overlapsRoute, placeStops, type ProjectedRoute } from './scene-route.js'

function cameraAt(centre: Vector3, angle: number, zoom: number, phone = false) {
  const w = phone ? 390 : 1280,
    h = phone ? 844 : 800
  const camera = new OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 1, 3000)
  camera.position.setFromSphericalCoords(940, angle, phone ? -0.16 : -1.19).add(centre)
  camera.lookAt(centre)
  camera.zoom = zoom
  camera.setViewOffset(w, h, phone ? 0 : -178, phone ? 189 : 0, w, h)
  camera.updateMatrixWorld()
  return camera
}

function screen(point: Vector3, camera: OrthographicCamera) {
  camera.updateMatrixWorld()
  const p = point.clone().project(camera)
  // Relative to the middle of the canvas, the CSS transform origin.
  return [p.x * camera.right, -p.y * camera.top]
}

it('retargeting zoom keeps the cursor fixed and a drag takes the displayed pose', () => {
  const target = new Vector3()
  const camera = cameraAt(target, 0.76, 4)
  const motion = sceneMotion(camera, target)
  expect(motion.advance(0, false)).toBe(false)
  const anchor = new Vector3(18, 0, 40)
  const [x, y] = screen(anchor, camera)
  function zoomTo(scale: number) {
    const next = anchor.clone().multiplyScalar(1 - 4 / scale)
    camera.position.sub(target).add(next)
    target.copy(next)
    camera.zoom = scale
    camera.updateProjectionMatrix()
  }
  zoomTo(8)
  motion.begin(250, 0)
  expect(motion.advance(70, false)).toBe(true)
  const mid = motion.view.zoom
  expect(mid > 4 && mid < 8).toBe(true)
  zoomTo(16)
  motion.begin(250, 70)
  expect(motion.advance(120, false)).toBe(true)
  expect(motion.view.zoom > mid && motion.view.zoom < 16).toBe(true)
  const [u, v] = screen(anchor, motion.view)
  expect(Math.abs(u - x) < 1e-6 && Math.abs(v - y) < 1e-6).toBe(true)
  const drawn = motion.view.clone()
  motion.interrupt()
  expect(motion.advance(500, false)).toBe(false)
  expect(camera.zoom).toBe(drawn.zoom)
  expect(camera.position).toEqual(drawn.position)
  expect(camera.getWorldDirection(new Vector3()).angleTo(target.sub(camera.position)) < 1e-6).toBe(true)
})

it('plan, tilt and mobile sheet transitions land exactly and respect reduced motion', () => {
  const target = new Vector3()
  const camera = cameraAt(target, 1e-6, 6, true)
  const motion = sceneMotion(camera, target)
  motion.advance(0, false)
  camera.copy(cameraAt(target, 0.76, 12, true))
  camera.setViewOffset(390, 844, 0, 70, 390, 844)
  motion.begin(300, 50)
  expect(motion.advance(130, false)).toBe(true)
  expect(motion.view.view!.offsetY > 70 && motion.view.view!.offsetY < 189).toBe(true)
  expect(motion.view.position.y > camera.position.y && motion.view.position.y < 940).toBe(true)
  expect(motion.advance(350, false)).toBe(false)
  expect(motion.view.position).toEqual(camera.position)
  expect(motion.view.zoom).toBe(12)
  expect(motion.view.view).toEqual(camera.view)
  camera.copy(cameraAt(target, 1e-6, 4, true))
  motion.begin(300, 400)
  expect(motion.advance(401, true)).toBe(false)
  expect(motion.view.zoom).toBe(4)
  expect(motion.view.position).toEqual(camera.position)
})

it('a gesture can take over midway through a sheet resize without a jump', () => {
  const target = new Vector3(5, 1, 4)
  const camera = cameraAt(target, 0.9, 12, true)
  const motion = sceneMotion(camera, target)
  motion.advance(0, false)
  camera.setViewOffset(390, 844, 0, 70, 390, 844)
  motion.begin(300, 40)
  expect(motion.advance(100, false)).toBe(true)
  const anchor = new Vector3(-8, 0, 2)
  const [x, y] = screen(anchor, motion.view)
  motion.interrupt()
  expect(motion.advance(200, false)).toBe(false)
  expect(motion.view.view?.offsetY).toBe(70)
  const [u, v] = screen(anchor, motion.view)
  expect(Math.abs(x - u) < 1e-6 && Math.abs(y - v) < 1e-6).toBe(true)
  motion.begin(300, 300)
  expect(motion.advance(301, false), 'an unchanged focus stays idle').toBe(false)
})

it('successive wheel events make progress even when every frame is retargeted', () => {
  const target = new Vector3()
  const camera = cameraAt(target, 0.76, 6)
  const motion = sceneMotion(camera, target)
  motion.advance(0, false)
  motion.begin(140, 10)
  for (let i = 1; i <= 10; i++) {
    const before = motion.view.zoom
    const now = 16 * i
    motion.begin(140, now)
    camera.zoom *= 1.1
    camera.updateProjectionMatrix()
    expect(motion.advance(now, false)).toBe(true)
    expect(motion.view.zoom > before && motion.view.zoom < camera.zoom).toBe(true)
  }
  expect(motion.advance(300, false)).toBe(false)
  expect(motion.view.zoom).toBe(camera.zoom)
})

it('long trips fit at both tilts and short trips retain their requested zoom', () => {
  const centre = new Vector3(0, 2, 0)
  const route = [new Vector3(-200, 2, 100), new Vector3(140, 20, -160), new Vector3(200, 1, 60)]
  for (const phone of [false, true]) {
    const safe = phone
      ? { left: 32, right: 314, top: 132, bottom: 334 }
      : { left: 420, right: 1194, top: 96, bottom: 720 }
    for (const tilt of [1e-6, 0.76, 1.2]) {
      const camera = cameraAt(centre, tilt, 10, phone)
      const zoom = routeZoom(camera, centre, route, 10, safe)
      expect(zoom > 0 && zoom < 10).toBe(true)
      camera.zoom = zoom
      camera.updateProjectionMatrix()
      for (const point of route) {
        const [dx, dy] = screen(point, camera)
        const x = camera.right + dx,
          y = camera.top + dy
        expect(x >= safe.left - 1e-6 && x <= safe.right + 1e-6).toBe(true)
        expect(y >= safe.top - 1e-6 && y <= safe.bottom + 1e-6).toBe(true)
      }
      expect(routeZoom(camera, centre, [centre, new Vector3(1, 2, 3)], 10, safe)).toBe(10)
    }
  }
})

it('a short leg leaves space between pins, even when tilted towards the viewer', () => {
  const camera = cameraAt(new Vector3(), 0.76, 2, true)
  const stops = [new Vector3(0, 0, -2), new Vector3(0, 0, 2)]
  const { scale } = routeFrame(camera, stops, 0.8, 490, false)
  camera.zoom = scale
  camera.updateProjectionMatrix()
  const [[a, b], [x, y]] = stops.map((p) => screen(p, camera))
  expect(Math.hypot(a - x, b - y) >= 47.99).toBe(true)
  expect(scale <= (242 * 0.72 * 2.5) / 24).toBe(true)
  const shared = routeFrame(camera, [stops[0], stops[0]], 0.8, 490, false)
  expect(Number.isFinite(shared.scale)).toBe(true)
  expect(shared.scale < scale).toBe(true)
})

it('a drag scrolls the same floor image until the margin is used, then restores full detail', () => {
  for (const phone of [false, true]) {
    const canvas = { style: { transform: '' } } as HTMLCanvasElement
    const buffer = sceneBuffer(canvas)
    const camera = cameraAt(new Vector3(), phone ? 0.76 : 1e-6, 11.090_650_480_754_581, phone)
    const buffered = buffer.frame(camera, true)!
    const scale = Number(canvas.style.transform.match(/scale\(([^)]+)/)?.[1])
    expect(scale > 1).toBe(true)
    const point = new Vector3(1.2, 5, 8)
    const [x, y] = screen(point, buffered)
    camera.position.x += 2
    camera.position.z += 0.75
    expect(buffer.frame(camera, true)).toBe(null)
    const delta = canvas.style.transform.match(/translate3d\(([^,]+)px,([^,]+)px/)!
    const [u, v] = screen(point, camera)
    expect(Math.abs(x * scale + Number(delta[1]) - u) < 1e-6).toBe(true)
    expect(Math.abs(y * scale + Number(delta[2]) - v) < 1e-6).toBe(true)
    camera.position.x += 100
    expect(buffer.frame(camera, true)).toBeTruthy()
    camera.zoom *= 1.1
    camera.updateProjectionMatrix()
    expect(buffer.frame(camera, true)).toBe(null)
    camera.lookAt(new Vector3())
    expect(buffer.frame(camera, true)).toBeTruthy()
    buffer.reset()
    expect(buffer.active).toBe(false)
    expect(canvas.style.transform).toBe('')
    expect(buffer.frame(camera, true)).toBeTruthy()
  }
})

it('an anchored zoom reuses the native drawing only while it covers every corner', () => {
  for (const phone of [false, true]) {
    const canvas = { style: { transform: '' } } as HTMLCanvasElement
    const buffer = sceneBuffer(canvas)
    const camera = cameraAt(new Vector3(), 0.76, 8, phone)
    const world = new Vector3(24, 5, 4)
    const [x, y] = screen(world, camera)
    expect(buffer.frame(camera, false)).toBe(camera)
    camera.zoom *= 1.15
    camera.position.x += 0.7
    camera.updateProjectionMatrix()
    expect(buffer.frame(camera, true)).toBe(null)
    const delta = canvas.style.transform.match(/translate3d\(([^,]+)px,([^,]+)px/)!
    const [u, v] = screen(world, camera)
    expect(Math.abs(1.15 * x + Number(delta[1]) - u) < 1e-6).toBe(true)
    expect(Math.abs(1.15 * y + Number(delta[2]) - v) < 1e-6).toBe(true)
    camera.zoom *= 2
    expect(buffer.frame(camera, true)).toBeTruthy()
    expect(buffer.frame(camera, false)).toBe(camera)
    expect(buffer.active).toBe(false)
    camera.zoom /= 2
    expect(buffer.frame(camera, true)).toBeTruthy()
  }
})

it('room numbers give way to the route, endpoints and step cue, but not empty space between floors', () => {
  const line: ProjectedRoute = {
    segments: [
      [
        [0, 0],
        [200, 200],
      ],
      [
        [300, 200],
        [300, 30],
      ],
    ],
    stops: [
      { point: [0, 0], label: 'A', radius: 12 },
      { point: [200, 200], label: 'To 2', radius: 24 },
    ],
    step: [
      [110, 110],
      [120, 120],
    ],
  }
  expect(overlapsRoute(line, 60, 60, 20)).toBe(true)
  expect(overlapsRoute(line, 300, 100, 25)).toBe(true)
  expect(overlapsRoute(line, -30, 0, 20)).toBe(true)
  expect(overlapsRoute(line, 241, 220, 20)).toBe(true)
  expect(overlapsRoute(line, 145, 84, 20)).toBe(true)
  expect(overlapsRoute(line, 250, 200, 20)).toBe(false)
  expect(overlapsRoute(line, 55, 167, 20)).toBe(false)
  expect(overlapsRoute(line, 300, 10, 20)).toBe(false)
})

it('transfer labels make room for lifts and destinations while anchors stay fixed', () => {
  const line: ProjectedRoute = {
    segments: [
      [
        [188, 214],
        [209, 252],
      ],
    ],
    stops: [
      { label: 'From 1', point: [188, 214], radius: 28 },
      { label: 'B', point: [209, 252], radius: 12 },
    ],
    step: [],
  }
  const bounds = { left: 4, right: 328, top: 112, bottom: 350 }
  placeStops(line, [[188, 214]], bounds)
  expect(line.stops[0].caption).toEqual([188, 181])
  expect(line.stops[0].point).toEqual(line.segments[0][0])
  expect(line.stops[1].caption).toBe(undefined)
  expect(overlapsRoute(line, 188, 174, 18)).toBe(true)
  placeStops(line, [], bounds)
  expect(line.stops[0].caption).toBe(undefined)
  // If the two captions compete for the same row, keep the pin in place.
  line.stops[1].point = [200, 228]
  placeStops(line, [], { ...bounds, top: 190 })
  expect(line.stops[1].caption).toBe(undefined)
  expect(line.stops[0].caption).toBeDefined()
  expect(line.stops[1].point).toEqual([200, 228])
})

/** A square floor of small tiles, near ones together as an exporter writes them, with two versions of its end. */
function floor(side = 60, patch = 8): IndoorDrawing {
  const positions: number[] = []
  const indices: number[] = []
  const tiles = Array.from({ length: side * side }, (_, i) => [i % side, Math.floor(i / side)])
  const band = (column: number) => Math.floor(column / patch)
  tiles.sort(([a, b], [c, d]) => band(a) - band(c) || b - d || a - c)
  for (const [column, row] of tiles) {
    const at = positions.length / 3
    for (const [x, z] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ])
      positions.push(column + x - side / 2, ((row + column) % 7) / 7, row + z - side / 2)
    indices.push(at, at + 2, at + 1, at, at + 3, at + 2)
  }
  const drawing = {
    positions: new Float32Array(positions),
    colors: new Uint8Array(positions.length).fill(200),
    indices: new Uint32Array(indices),
    // Inside a block, not at its edge.
    common: 50 * side * 6 + 9,
    solidEnd: 55 * side * 6 + 3,
    labels: [],
  }
  return { ...drawing, bounds: blockBounds(drawing.positions, drawing.indices) }
}

describe('culling', () => {
  it('bounds every block of triangles, the short last one too', () => {
    const { indices, positions, bounds } = floor()
    expect(indices.length % indicesPerBlock).not.toBe(0)
    expect(bounds).toHaveLength(6 * Math.ceil(indices.length / indicesPerBlock))
    indices.forEach((vertex, i) => {
      const block = 6 * Math.floor(i / indicesPerBlock)
      for (let axis = 0; axis < 3; axis++) {
        const value = positions[3 * vertex + axis]
        if (value < bounds![block + axis] || value > bounds![block + 3 + axis]) expect.fail('Outside its block: ' + i)
      }
    })
  })

  it('keeps every triangle that could show, in order, and only the chosen version', () => {
    const data = floor()
    const { indices, positions, common, solidEnd } = data
    const drawing = createMesh(data)
    const box = new Box3()
    const vertex = new Vector3()
    for (const [camera, near] of [
      [cameraAt(new Vector3(), 1e-6, 200), true],
      [cameraAt(new Vector3(8, 2, 22), 0.76, 90, true), true],
      [cameraAt(new Vector3(), 1.2, 0.3), false],
    ] as const) {
      const frustum = new Frustum().setFromProjectionMatrix(
        new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      )
      for (const steps of [false, true]) {
        drawing.prepare(camera, steps)
        const chosen = (i: number) => (steps ? i < common || i >= solidEnd : i < solidEnd)
        const drawn = new Uint8Array(indices.length)
        let last = 0
        for (const { start, count } of drawing.object.geometry.groups) {
          expect(start).toBeGreaterThanOrEqual(last)
          expect([start % 3, count % 3]).toEqual([0, 0])
          last = start + count
          drawn.fill(1, start, last)
        }
        const total = drawn.reduce((sum, value) => sum + value, 0)
        const all = steps ? common + indices.length - solidEnd : solidEnd
        if (near) expect(total).toBeLessThan(all / 2)
        else expect(total).toBe(all)
        for (let i = 0; i < indices.length; i += 3) {
          if (drawn[i]) {
            if (!chosen(i)) expect.fail('The other version was drawn at ' + i)
            continue
          }
          if (!chosen(i)) continue
          box.makeEmpty()
          for (let j = i; j < i + 3; j++) box.expandByPoint(vertex.fromArray(positions, indices[j] * 3))
          if (frustum.intersectsBox(box)) expect.fail('A visible triangle was dropped at ' + i)
        }
      }
    }
    drawing.dispose()
  })

  it('draws a whole floor that came without bounds', () => {
    const data = { ...floor(), bounds: undefined }
    const drawing = createMesh(data)
    drawing.prepare(cameraAt(new Vector3(), 1e-6, 200), false)
    expect(drawing.object.geometry.groups).toEqual([{ start: 0, count: data.solidEnd, materialIndex: 0 }])
    drawing.dispose()
  })
})
