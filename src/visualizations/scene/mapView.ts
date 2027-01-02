import { mercator } from '../../map/layers/point-cloud-renderer.js'
import { LEAST, sceneView, type SceneView } from './camera.js'
import type { SceneRelief } from './renderer.js'
import type { PointSceneProps, SceneCamera } from './types.js'

const EARTH = 40_075_016.6856
const DEGREE = Math.PI / 180
/** MapLibre's tiles are 512 px wide at zoom 0. */
const WORLD = 512
/** Metres along the line of sight, which is about a metre of height on a map tilted as far as 70 degrees. */
const NEARER = 3
const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))

export type ToLngLat = (x: number, y: number) => [number, number]
export type SceneBox = PointSceneProps['bounds']

/** Where a scene's local metres lie on the world. Over the few hundred metres of a scene, straight lines stay straight. */
export interface MapPlace {
  lngLat: [number, number]
  /** Local metres of the middle of the scene: east, north and height. */
  middle: [number, number, number]
  /** Web Mercator, 0 to 1 across the world: the middle, and one metre east, north and up. */
  centre: [number, number]
  east: [number, number]
  north: [number, number]
  perMetre: number
  /** Clockwise bearing of the scene's own north, in degrees. A projected grid turns away from true north. */
  northBearing: number
}

export function mapPlace(bounds: SceneBox, toLngLat: ToLngLat): MapPlace {
  const middle: [number, number, number] = [0, 1, 2].map((i) => (bounds[i] + bounds[i + 3]) / 2) as never
  const reach = Math.max(1, (bounds[3] - bounds[0]) / 2, (bounds[4] - bounds[1]) / 2)
  const at = (x: number, y: number) => mercator(toLngLat(middle[0] + x * reach, middle[1] + y * reach))
  const lngLat = toLngLat(middle[0], middle[1])
  const step = (a: [number, number], b: [number, number]): [number, number] => [
    (a[0] - b[0]) / (2 * reach),
    (a[1] - b[1]) / (2 * reach),
  ]
  const north = step(at(0, 1), at(0, -1))
  const place = {
    lngLat,
    middle,
    centre: mercator(lngLat),
    east: step(at(1, 0), at(-1, 0)),
    north,
    perMetre: 1 / (EARTH * Math.cos(lngLat[1] * DEGREE)),
    northBearing: Math.atan2(north[0], -north[1]) / DEGREE,
  }
  if (![...place.centre, ...place.east, ...north, place.perMetre].every(Number.isFinite))
    throw Error('This scene has no place on the map.')
  return place
}

/** The height of the relief at a place in local metres, as the shader reads it. */
export function reliefAt(
  { heights, columns, rows, box: [west, south, east, north] }: SceneRelief,
  x: number,
  y: number,
) {
  const u = clamp(((x - west) / (east - west)) * (columns - 1), 0, columns - 1)
  const v = clamp(((y - south) / (north - south)) * (rows - 1), 0, rows - 1)
  const [c, r] = [Math.floor(u), Math.floor(v)]
  const at = (column: number, row: number) => heights[Math.min(rows - 1, row) * columns + Math.min(columns - 1, column)]
  const across = (row: number) => at(c, row) + (at(c + 1, row) - at(c, row)) * (u - c)
  return across(r) + (across(r + 1) - across(r)) * (v - r)
}

interface MapFrame {
  /** Web Mercator and its heights to clip space, column-major. */
  matrix: ArrayLike<number>
  width: number
  height: number
  /** Vertical field of view in radians. */
  fov: number
  /** Metres above the map's zero level that the scene's own zero is drawn at. */
  base: number
  /** The part of the depth buffer the map keeps for things that stand on it. */
  depthRange: readonly [number, number]
}

/** A map's camera as a scene is drawn with it. */
export function mapView(
  {
    bounds,
    positions,
    overlayPoints,
    voxelSize,
    pointSize,
    fillGaps,
  }: Pick<PointSceneProps, 'bounds' | 'positions' | 'overlayPoints' | 'voxelSize' | 'pointSize' | 'fillGaps'>,
  place: MapPlace,
  { matrix: m, width, height, fov, base, depthRange }: MapFrame,
): SceneView {
  // The shader subtracts the origin as floats. The rest of the sum is done here in double precision.
  const origin = place.middle.map(Math.fround) as [number, number, number]
  const offset = origin.map((v, i) => v - place.middle[i])
  const x = place.centre[0] + offset[0] * place.east[0] + offset[1] * place.north[0]
  const y = place.centre[1] + offset[0] * place.east[1] + offset[1] * place.north[1]
  const z = (origin[2] + base) * place.perMetre
  const local = new Float64Array(16)
  for (let row = 0; row < 4; row++) {
    local[row] = m[row] * place.east[0] + m[4 + row] * place.east[1]
    local[4 + row] = m[row] * place.north[0] + m[4 + row] * place.north[1]
    local[8 + row] = m[8 + row] * place.perMetre
    local[12 + row] = m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row]
  }
  const row = (i: number) => [local[i], local[4 + i], local[8 + i]] as const
  const focalPixels = height / (2 * Math.tan(fov / 2))
  // Clip w is the distance before the eye. The shaders count it in distances to the middle of the scene, which can lie
  // behind the eye. One metre is the least.
  const distance = Math.max(local[15], Math.hypot(...row(3)))
  for (let i = 0; i < 16; i++) local[i] /= distance
  // Depth is A + B / w, whatever the near and far planes are, and w = 1 in the middle of the scene.
  const away = row(3)
  const a = row(2).reduce((sum, v, i) => sum + v * away[i], 0) / away.reduce((sum, v) => sum + v * v, 0)
  // Terrain is a coarse mesh that cuts through what stands on it. Draw the scene as if it were a step nearer.
  const nearer = (a * local[15] - local[14]) * NEARER * Math.hypot(...away)
  for (let i = 0; i < 16; i += 4) local[i + 2] -= nearer * local[i + 3]
  const pixelsPerMetre = (Math.hypot(...row(0)) * width) / 2
  const footprint = (bounds[3] - bounds[0]) * (bounds[4] - bounds[1]) * pixelsPerMetre ** 2
  const extra = (overlayPoints?.positions.length ?? 0) / 3
  const sprites = extra && voxelSize ? extra : extra + positions.length / 3
  const viewpoint = eyeOf(local)
  return {
    origin,
    matrix: Float32Array.from(local),
    faces: viewpoint.map((v) => (v < 0 ? -1 : 1)) as [number, number, number],
    viewpoint,
    width,
    height,
    diameter: pointSize ?? (fillGaps ? LEAST : clamp(1.35 * Math.sqrt(footprint / Math.max(1, sprites)), LEAST, 6)),
    pixelsPerDepth: 0,
    perspective: {
      focalPixels,
      depthOrigin: depthRange[0] + ((depthRange[1] - depthRange[0]) * (1 + a - nearer)) / 2,
    },
  }
}

/** The one point that a perspective matrix puts at x = y = w = 0. */
function eyeOf(m: Float64Array): [number, number, number] {
  const a = [m[0], m[4], m[8]],
    b = [m[1], m[5], m[9]],
    c = [m[3], m[7], m[11]]
  const cross = (p: number[], q: number[]) => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ]
  const [bc, ca, ab] = [cross(b, c), cross(c, a), cross(a, b)]
  const volume = a[0] * bc[0] + a[1] * bc[1] + a[2] * bc[2]
  return [0, 1, 2].map((i) => -(m[12] * bc[i] + m[13] * ca[i] + m[15] * ab[i]) / volume) as [number, number, number]
}

export interface MapCamera {
  center: [number, number]
  zoom: number
  bearing: number
  pitch: number
  /** Where the middle of the scene's ground is, in CSS pixels from the middle of the map. */
  offset: [number, number]
}
type Fitted = Pick<PointSceneProps, 'bounds' | 'voxelSize' | 'columnHeights'> & {
  /** Metres that the whole scene is raised from its ground. */
  lift?: number
}
interface Size {
  width: number
  height: number
}

/** MapLibre's own field of view, 36.87 degrees, puts its camera 1.5 map heights from the middle of the map. */
const CAMERA_HEIGHTS = 1.5

/**
 * Pixels per metre, in the middle of a scene, at which it fits its view. The map's camera is close enough for the near
 * side of a forest to look larger than its middle, so the scale is for the nearest corner. Seen from its ground the
 * middle is `up` metres higher on the screen and `near` metres closer to the camera.
 */
function fitted(
  { bounds, voxelSize, columnHeights, lift = 0 }: Fitted,
  place: MapPlace,
  view: SceneCamera,
  size: Size,
) {
  const camera = { ...view, zoom: 1, panX: 0, panY: 0 }
  const { matrix } = sceneView(
    { bounds, voxelSize, columnHeights, camera, positions: new Float32Array() },
    size.width,
    size.height,
  )
  const flat = (Math.hypot(matrix[0], matrix[4], matrix[8]) * size.width) / 2
  const [tilt, lean] = [Math.sin(view.elevation * DEGREE), Math.cos(view.elevation * DEGREE)]
  const nearest =
    (Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1]) / 2) * lean + (bounds[5] - place.middle[2]) * tilt
  const away = CAMERA_HEIGHTS * size.height
  return {
    scale: (flat * away) / (away + flat * nearest),
    up: (place.middle[2] + lift) * lean,
    near: (place.middle[2] + lift) * tilt,
    away,
  }
}

/**
 * How much smaller the scale is in the middle of a tilted map than at the ground that lies `down` pixels under it. Near
 * the horizon a few pixels are a long way, and a scene placed by its offset alone would stand right before the camera.
 */
function depthAt(down: number, pitch: number, size: Size) {
  const flat = CAMERA_HEIGHTS * size.height * Math.cos(pitch * DEGREE)
  // Under zero the ground would be over the horizon.
  return clamp(flat / Math.max(flat / 8, flat + down * Math.sin(pitch * DEGREE)), 1 / 8, 8)
}
const wrapped = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180

/** The map's camera that shows a scene as its own camera does. A map is never seen from the ground or from below. */
export function toMapCamera(
  camera: SceneCamera,
  scene: Fitted,
  place: MapPlace,
  size: Size,
  maxPitch: number,
): MapCamera {
  const pitch = clamp(90 - camera.elevation, 0, maxPitch)
  const { scale, up, near, away } = fitted(scene, place, { ...camera, elevation: 90 - pitch }, size)
  const pixels = scale * camera.zoom
  // The scale at the ground under the middle, and where that is on the screen.
  const ground = away / Math.max(away / pixels / 8, away / pixels + near)
  const down = (camera.panY / pixels + up) * ground
  return {
    center: place.lngLat,
    zoom: Math.log2((ground * depthAt(down, pitch, size)) / (WORLD * place.perMetre)),
    bearing: wrapped(camera.azimuth + place.northBearing),
    pitch,
    offset: [(camera.panX / pixels) * ground, down],
  }
}

/** The way back. `offset` is where the middle of the scene's ground is on the map now. */
export function toSceneCamera(
  { zoom, bearing, pitch, offset }: Omit<MapCamera, 'center'>,
  scene: Fitted,
  place: MapPlace,
  size: Size,
): SceneCamera {
  const camera = {
    azimuth: wrapped(bearing - place.northBearing),
    elevation: 90 - pitch,
    zoom: 1,
    panX: 0,
    panY: 0,
  }
  const { scale, up, near, away } = fitted(scene, place, camera, size)
  const ground = (2 ** zoom * WORLD * place.perMetre) / depthAt(offset[1], pitch, size)
  // A camera inside the scene has no scale in its middle. It counts as an eighth of the way from the ground.
  const pixels = away / Math.max(away / ground / 8, away / ground - near)
  const pan = (value: number) => (Number.isFinite(value) ? clamp(value, -4000, 4000) : 0)
  return {
    ...camera,
    zoom: clamp(pixels / scale, 0.5, 30),
    panX: pan((offset[0] / ground) * pixels),
    panY: pan((offset[1] / ground - up) * pixels),
  }
}
