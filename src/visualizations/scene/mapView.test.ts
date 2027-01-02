import { expect, test } from 'vitest'
import { mercator } from '../../map/layers/point-cloud-renderer.js'
import { projectPoint } from './camera.js'
import { mapPlace, mapView, reliefAt, toMapCamera, toSceneCamera } from './mapView.js'

const D = Math.PI / 180,
  R = 6371008.8,
  at: [number, number] = [-122.75, 53.9]
/** Turned 2 degrees from true north, as a projected grid is away from its middle. */
const turn = 2 * D
const toLngLat = (x: number, y: number): [number, number] => [
  at[0] + (x * Math.cos(turn) + y * Math.sin(turn)) / (R * Math.cos(at[1] * D) * D),
  at[1] + (-x * Math.sin(turn) + y * Math.cos(turn)) / (R * D),
]
const bounds: [number, number, number, number, number, number] = [-30, -20, 0, 30, 20, 24]
const place = mapPlace(bounds, toLngLat)
const size = { width: 900, height: 600 }
const fov = 0.6435

function multiply(a: number[], b: number[]) {
  return Array.from({ length: 16 }, (_, i) =>
    [0, 1, 2, 3].reduce((sum, k) => sum + a[(i % 4) + 4 * k] * b[4 * Math.floor(i / 4) + k], 0),
  )
}
/** A perspective camera over Web Mercator, `distance` from the middle of the scene's ground. */
function matrix(distance: number, pitch: number, near: number, far: number) {
  const f = 1 / Math.tan(fov / 2),
    s = 1 / place.perMetre,
    [c, n] = [Math.cos(pitch * D), Math.sin(pitch * D)]
  const project = [
    (f * 600) / 900,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (far + near) / (near - far),
    -1,
    0,
    0,
    (2 * far * near) / (near - far),
    0,
  ]
  const back = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -distance, 1]
  const tilt = [1, 0, 0, 0, 0, c, -n, 0, 0, n, c, 0, 0, 0, 0, 1]
  const metres = [s, 0, 0, 0, 0, -s, 0, 0, 0, 0, s, 0, -place.centre[0] * s, place.centre[1] * s, 0, 1]
  return multiply(project, multiply(back, multiply(tilt, metres)))
}
const view = (m: number[], base = 0) =>
  mapView({ bounds, positions: new Float32Array(300) }, place, { matrix: m, ...size, fov, base, depthRange: [0, 1] })

test('a scene is drawn where the map has it', () => {
  const m = matrix(150, 55, 5, 2000)
  const shown = view(m, 12)
  for (const [x, y, z] of [
    [0, 0, 0],
    [30, -20, 24],
    [-30, 20, 3],
  ]) {
    const [u, v] = mercator(toLngLat(x, y))
    const w = (z + 12) * place.perMetre
    const clip = [0, 1, 3].map((r) => m[r] * u + m[4 + r] * v + m[8 + r] * w + m[12 + r])
    const point = projectPoint(shown, [x, y, z])!
    expect(point[0]).toBeCloseTo(((clip[0] / clip[2] + 1) / 2) * size.width, 1)
    expect(point[1]).toBeCloseTo(((1 - clip[1] / clip[2]) / 2) * size.height, 1)
  }
})

test('the eye and the depth of the map come out of its matrix', () => {
  const [near, far] = [5, 2000]
  const { viewpoint, perspective, faces, origin } = view(matrix(150, 55, near, far))
  // South of the middle and above it, in a grid turned by 2 degrees.
  const south = 150 * Math.sin(55 * D)
  const eye = viewpoint!.map((v, i) => v + origin[i])
  expect(eye[0]).toBeCloseTo(south * Math.sin(turn), 0)
  expect(eye[1]).toBeCloseTo(-south * Math.cos(turn), 0)
  expect(eye[2]).toBeCloseTo(150 * Math.cos(55 * D), 0)
  expect(faces).toEqual([1, -1, 1])
  // 3 m nearer than it is, about 143 m away.
  expect(perspective!.depthOrigin).toBeCloseTo(far / (far - near) - (near * 3) / 143 ** 2, 5)
  expect(perspective!.focalPixels).toBeCloseTo(300 / Math.tan(fov / 2), 3)
})

test('the scene camera and the map camera turn into each other', () => {
  const scene = { bounds }
  const camera = { azimuth: 40, elevation: 25, zoom: 1.7, panX: 60, panY: -35 }
  const map = toMapCamera(camera, scene, place, size, 85)
  expect(map.pitch).toBe(65)
  expect(map.bearing).toBeCloseTo(40 + place.northBearing, 6)
  expect(Math.abs(place.northBearing)).toBeCloseTo(2, 1)
  const back = toSceneCamera(map, scene, place, size)
  for (const key of ['azimuth', 'elevation', 'zoom', 'panX', 'panY'] as const)
    expect(back[key]).toBeCloseTo(camera[key], 5)
  // A view from below becomes the lowest the map allows.
  expect(toMapCamera({ ...camera, elevation: -40 }, scene, place, size, 85).pitch).toBe(85)
})

test('a scene seen from the side is as large as one seen from above, however low the map looks', () => {
  const scene = { bounds }
  const low = toMapCamera({ azimuth: 0, elevation: 0, zoom: 1, panX: 0, panY: 0 }, scene, place, size, 80)
  // The distance of the camera from the middle of the map, and from the ground under the scene, in pixels of the map.
  const away = 1.5 * size.height
  const tilt = (80 * Math.PI) / 180
  const towards = (low.offset[1] * away) / (away * Math.cos(tilt) + low.offset[1] * Math.sin(tilt))
  const wide =
    (2 ** low.zoom * 512 * place.perMetre * (bounds[3] - bounds[0]) * away) / (away - towards * Math.sin(tilt))
  expect(wide).toBeLessThan(size.width)
  expect(wide).toBeGreaterThan(size.width / 4)
})

test('the middle of a tall scene is in the middle of the map', () => {
  const tall: typeof bounds = [-30, -20, -120, 30, 20, 80]
  const tower = mapPlace(tall, toLngLat)
  for (const elevation of [15, 40, 90]) {
    const { zoom, pitch, offset } = toMapCamera(
      { azimuth: 0, elevation, zoom: 1, panX: 0, panY: 0 },
      { bounds: tall, lift: 120 },
      tower,
      size,
      85,
    )
    const away = 1.5 * size.height
    const scale = 2 ** zoom * 512 * tower.perMetre
    const [c, s] = [Math.cos(pitch * D), Math.sin(pitch * D)]
    // The ground under the scene is `south` pixels towards the camera from the middle of the map.
    const south = (offset[1] * away) / (away * c + offset[1] * s)
    const height = (tower.middle[2] + 120) * scale
    expect(((south * c - height * s) * away) / (away - south * s - height * c)).toBeCloseTo(0, 4)
  }
})

test('heights between the cells of the ground are weighed', () => {
  const relief = { heights: Float32Array.of(0, 10, 20, 50), columns: 2, rows: 2, box: [0, 0, 10, 10] as const }
  expect(reliefAt(relief, 0, 0)).toBe(0)
  expect(reliefAt(relief, 5, 0)).toBe(5)
  expect(reliefAt(relief, 5, 5)).toBe(20)
  expect(reliefAt(relief, 99, 99)).toBe(50)
})

test('a place without coordinates is refused', () => {
  expect(() => mapPlace(bounds, () => [NaN, NaN])).toThrow('no place on the map')
})
