import { groundBox } from './ground.js'
import type { PointSceneProps, SceneCamera } from './types.js'

type XYZ = [number, number, number]
export interface SceneView {
  origin: XYZ
  /** Local XYZ relative to origin -> WebGL clip space, stored column-major. */
  matrix: Float32Array
  /** Reflect the cube's three positive faces toward the eye. */
  faces: XYZ
  width: number
  height: number
  diameter: number
  /** CSS pixels per unit of window depth at the scene centre. */
  pixelsPerDepth: number
  /** Homogeneous position of the eye relative to origin. W is 0 for an orthographic view's direction. */
  eye: [number, number, number, number]
  /** Focal length in CSS pixels and the window depth at infinite distance, far / (far - near). */
  perspective?: { focalPixels: number; depthOrigin: number }
}

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))
const clampZoom = (zoom: number) => clamp(zoom, 0.5, 30)

export function sceneView(
  {
    camera,
    bounds,
    positions,
    overlayPoints,
    voxelSize = 0,
    columnHeights,
    pointSize,
    fieldOfView = 0,
    ground,
    groundHeight = 0,
  }: Pick<
    PointSceneProps,
    | 'camera'
    | 'bounds'
    | 'positions'
    | 'overlayPoints'
    | 'voxelSize'
    | 'columnHeights'
    | 'pointSize'
    | 'fieldOfView'
    | 'ground'
    | 'groundHeight'
  >,
  width: number,
  height: number,
): SceneView {
  const { azimuth, elevation, zoom, panX, panY } = camera
  if (
    ![width, height, azimuth, elevation, zoom, panX, panY, voxelSize, groundHeight, pointSize ?? 1].every(
      Number.isFinite,
    ) ||
    width <= 0 ||
    height <= 0 ||
    voxelSize < 0 ||
    (pointSize ?? 1) <= 0
  )
    throw Error('Invalid scene size or camera settings.')
  if (fieldOfView !== 0 && !(Number.isFinite(fieldOfView) && fieldOfView >= 10 && fieldOfView <= 100))
    throw Error('Perspective fieldOfView must be between 10 and 100 degrees, or 0 for orthographic projection.')
  if (fieldOfView && voxelSize) throw Error('Perspective projection is unavailable for voxels or columns.')
  const origin: XYZ = [0, 0, 0]
  const span: XYZ = [0, 0, 0]
  for (let i = 0; i < 3; i++) {
    const min = bounds[i],
      max = bounds[i + 3]
    if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) throw Error('Invalid scene bounds.')
    origin[i] = (min + max) / 2
    span[i] = max - min + (i === 2 && columnHeights ? 0 : voxelSize)
  }
  const a = (azimuth * Math.PI) / 180,
    e = (clamp(elevation, -90, 90) * Math.PI) / 180
  const sa = Math.sin(a),
    ca = Math.cos(a),
    se = Math.sin(e),
    ce = Math.cos(e)
  const right: XYZ = [ca, -sa, 0]
  const up: XYZ = [sa * se, ca * se, ce]
  const toward: XYZ = [-sa * ce, -ca * ce, se]
  const extent = (axis: XYZ, minimum = 1e-5) =>
    Math.max(minimum, Math.abs(axis[0]) * span[0] + Math.abs(axis[1]) * span[1] + Math.abs(axis[2]) * span[2])
  // Ground reaches far outside the scene's box. It may only widen the depth range, never the fit.
  const surroundings = ground?.positions.length ? groundBox(ground.positions) : null
  /** Farthest and nearest reach of the scene and its ground toward the eye, in metres from the origin. */
  const reach = (half: number): [number, number] => {
    if (!surroundings) return [-half, half]
    let far = 0,
      near = 0
    for (let i = 0; i < 3; i++) {
      const lift = (i === 2 ? groundHeight : 0) - origin[i]
      const a = toward[i] * (surroundings[i] + lift),
        b = toward[i] * (surroundings[i + 3] + lift)
      far += Math.min(a, b)
      near += Math.max(a, b)
    }
    const spare = 0.005 * (near - far)
    return [Math.min(-half, far - spare), Math.max(half, near + spare)]
  }
  const magnification = clampZoom(zoom)
  const extra = (overlayPoints?.positions.length ?? 0) / 3
  const sprites = extra && voxelSize ? extra : extra + positions.length / 3
  const spacing = Math.sqrt((width * height) / Math.max(1, sprites))
  const diameter = pointSize ?? clamp(1.35 * spacing * Math.sqrt(magnification), 1.4, 6)
  const shortest = Math.min(width, height)
  const margin = Math.min(0.2 * shortest, Math.max(8, 0.05 * shortest, diameter / 2 + 2))
  if (fieldOfView) {
    // WebGL uploads origin as floats. Retain its rounding residual in the matrix so
    // projectPoint and the shader agree even when the midpoint lies between floats.
    const offset: XYZ = [0, 0, 0]
    for (let i = 0; i < 3; i++) {
      const centre = origin[i]
      const low = Math.min(bounds[i], Math.fround(bounds[i]))
      const high = Math.max(bounds[i + 3], Math.fround(bounds[i + 3]))
      if (!Number.isFinite(high - low)) throw Error('Perspective bounds exceed the Float32 coordinate range.')
      span[i] = 2 * Math.max(centre - low, high - centre)
      origin[i] = Math.fround(centre)
      offset[i] = origin[i] - centre
    }
    // At zoom 1, a corner at transverse coordinate x and depth z toward the eye
    // must satisfy focal*|x| + radius*d <= available*(d-z). The extrema of both
    // signed inequalities occur at box corners. Neither pan nor zoom moves the eye.
    const focal = height / (2 * Math.tan((fieldOfView * Math.PI) / 360))
    const radius = Math.min(0.2 * shortest, (pointSize ?? clamp(1.35 * spacing, 1.4, 6)) / 2)
    const fit = (axis: XYZ, available: number, side: number) => {
      let sum = 0
      for (let i = 0; i < 3; i++) sum += Math.abs(available * toward[i] + side * focal * axis[i]) * (span[i] / 2)
      return sum / (available - radius)
    }
    const halfWidth = width / 2 - margin
    const halfHeight = height / 2 - margin
    const depth = 0.505 * extent(toward, Math.max(1, ...span) * 1e-12)
    const distance = Math.max(
      1.1 * depth,
      fit(right, halfWidth, -1),
      fit(right, halfWidth, 1),
      fit(up, halfHeight, -1),
      fit(up, halfHeight, 1),
    )
    // Symmetric clip planes d ± depth give zClip = depth/d - z/depth and
    // w = 1 - z/d. This avoids subtracting nearly equal distances on flat sheets.
    const ratio = depth / distance
    // Depth of the clip planes before the eye. Ground may widen the range, and then it is no longer symmetric.
    const [behind, ahead] = reach(depth)
    const far = distance - behind
    const near = surroundings ? Math.min(distance - depth, Math.max(0.05 * distance, distance - ahead)) : 0
    const zScale = surroundings ? (far + near) / ((far - near) * distance) : 1 / depth
    const zCentre = surroundings ? (distance * (far + near) - 2 * far * near) / ((far - near) * distance) : ratio
    const focalPixels = focal * magnification
    const px = (2 * panX) / width,
      py = (-2 * panY) / height
    const matrix = new Float32Array(16)
    matrix.set([px, py, zCentre, 1], 12)
    for (let i = 0; i < 3; i++) {
      const j = 4 * i
      const w = -toward[i] / distance
      matrix[j] = (2 * focalPixels * right[i]) / (width * distance) + px * w
      matrix[j + 1] = (2 * focalPixels * up[i]) / (height * distance) + py * w
      matrix[j + 2] = -toward[i] * zScale
      matrix[j + 3] = w
      for (let k = 0; k < 4; k++) matrix[12 + k] += matrix[j + k] * offset[i]
    }
    return {
      origin,
      matrix,
      faces: toward.map((v) => (v < 0 ? -1 : 1)) as XYZ,
      width,
      height,
      diameter,
      eye: [toward[0] * distance, toward[1] * distance, toward[2] * distance, 1],
      pixelsPerDepth: surroundings
        ? (focalPixels * distance * (far - near)) / (far * near)
        : (2 * focalPixels * ratio) / (1 - ratio * ratio),
      perspective: { focalPixels, depthOrigin: surroundings ? far / (far - near) : (1 + 1 / ratio) / 2 },
    }
  }
  // Fit the projected *box*, including the half-cubes on its edges, never just its diagonal or its XY footprint.
  const pixelsPerMetre =
    magnification * Math.min((width - 2 * margin) / extent(right), (height - 2 * margin) / extent(up))
  const sx = (2 * pixelsPerMetre) / width,
    sy = (2 * pixelsPerMetre) / height,
    half = extent(toward) / 2
  const [behind, ahead] = reach(half)
  const sz = -1.98 / (ahead - behind)
  const matrix = new Float32Array([
    right[0] * sx,
    up[0] * sy,
    toward[0] * sz,
    0,
    right[1] * sx,
    up[1] * sy,
    toward[1] * sz,
    0,
    0,
    up[2] * sy,
    toward[2] * sz,
    0,
    (2 * panX) / width,
    (-2 * panY) / height,
    (-sz * (ahead + behind)) / 2,
    1,
  ])
  return {
    origin,
    matrix,
    faces: toward.map((v) => (v < 0 ? -1 : 1)) as XYZ,
    width,
    height,
    diameter,
    eye: [...toward, 0],
    pixelsPerDepth: (-2 * pixelsPerMetre) / sz,
  }
}

export function projectPoint({ origin, matrix: m, width, height }: SceneView, position: XYZ): [number, number] | null {
  const x = position[0] - origin[0],
    y = position[1] - origin[1],
    z = position[2] - origin[2]
  const axis = (i: number) => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]
  const w = axis(3)
  if (!(w > 0 && Math.abs(axis(2)) <= w)) return null
  const u = axis(0) / w,
    v = axis(1) / w
  if (!(Math.abs(u) <= 1 && Math.abs(v) <= 1)) return null
  return [((1 + u) * width) / 2, ((1 - v) * height) / 2]
}

export function orbit(camera: SceneCamera, da: number, de: number): SceneCamera {
  return {
    ...camera,
    azimuth: ((((camera.azimuth + da) % 360) + 540) % 360) - 180,
    elevation: clamp(camera.elevation + de, -90, 90),
  }
}

export function translate(camera: SceneCamera, dx: number, dy: number): SceneCamera {
  return { ...camera, panX: camera.panX + dx, panY: camera.panY + dy }
}

/** Anchor relative to the centre, not the canvas corner. */
export function zoomAt(camera: SceneCamera, factor: number, x = 0, y = 0): SceneCamera {
  const current = clampZoom(camera.zoom)
  const zoom = clampZoom(current * factor)
  const ratio = zoom / current
  return { ...camera, zoom, panX: x + (camera.panX - x) * ratio, panY: y + (camera.panY - y) * ratio }
}
