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
  /** Where the eye is relative to origin, in a view from a map: near boxes do not all show it the same faces. */
  viewpoint?: XYZ
  /** Focal length in CSS pixels and the window depth at infinite distance, far / (far - near). */
  perspective?: { focalPixels: number; depthOrigin: number }
}

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))
/** Diameter in CSS pixels of the smallest point that is chosen for a scene. */
export const LEAST = 1.4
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
    fillGaps,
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
    | 'fillGaps'
  >,
  width: number,
  height: number,
): SceneView {
  const { azimuth, elevation, zoom, panX, panY } = camera
  if (
    ![width, height, azimuth, elevation, zoom, panX, panY, voxelSize, pointSize ?? 1].every(Number.isFinite) ||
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
  const magnification = clampZoom(zoom)
  const extra = (overlayPoints?.positions.length ?? 0) / 3
  const sprites = extra && voxelSize ? extra : extra + positions.length / 3
  const spacing = Math.sqrt((width * height) / Math.max(1, sprites))
  const diameter = pointSize ?? (fillGaps ? LEAST : clamp(1.35 * spacing * Math.sqrt(magnification), LEAST, 6))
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
    const focalPixels = focal * magnification
    const px = (2 * panX) / width,
      py = (-2 * panY) / height
    const matrix = new Float32Array(16)
    matrix.set([px, py, ratio, 1], 12)
    for (let i = 0; i < 3; i++) {
      const j = 4 * i
      const w = -toward[i] / distance
      matrix[j] = (2 * focalPixels * right[i]) / (width * distance) + px * w
      matrix[j + 1] = (2 * focalPixels * up[i]) / (height * distance) + py * w
      matrix[j + 2] = -toward[i] / depth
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
      pixelsPerDepth: (2 * focalPixels * ratio) / (1 - ratio * ratio),
      perspective: { focalPixels, depthOrigin: (1 + 1 / ratio) / 2 },
    }
  }
  // Fit the projected *box*, including the half-cubes on its edges, never just its diagonal or its XY footprint.
  const pixelsPerMetre =
    magnification * Math.min((width - 2 * margin) / extent(right), (height - 2 * margin) / extent(up))
  const sx = (2 * pixelsPerMetre) / width,
    sy = (2 * pixelsPerMetre) / height,
    sz = -1.98 / extent(toward)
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
    0,
    1,
  ])
  return {
    origin,
    matrix,
    faces: toward.map((v) => (v < 0 ? -1 : 1)) as XYZ,
    width,
    height,
    diameter,
    pixelsPerDepth: (-2 * pixelsPerMetre) / sz,
  }
}

export function projectPoint(
  { origin, matrix: m, width, height }: SceneView,
  position: XYZ,
  beyond = false,
): [number, number] | null {
  const x = position[0] - origin[0],
    y = position[1] - origin[1],
    z = position[2] - origin[2]
  const axis = (i: number) => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]
  const w = axis(3)
  if (!(w > (beyond ? 1e-3 : 0)) || (!beyond && Math.abs(axis(2)) > w)) return null
  const u = axis(0) / w,
    v = axis(1) / w
  if (!beyond && !(Math.abs(u) <= 1 && Math.abs(v) <= 1)) return null
  return [((1 + u) * width) / 2, ((1 - v) * height) / 2]
}

/** CSS pixels per metre in the middle of a scene. */
export const pixelsPerMetre = ({ matrix: m, width }: SceneView) => (Math.hypot(m[0], m[4], m[8]) * width) / 2

/** CSS pixels per metre at the nearest corner of a box, or null when the whole box is outside the view. */
export function boxScale(view: SceneView, box: PointSceneProps['bounds']) {
  const { origin, matrix: m } = view
  // A box is out of view when all of its corners are past the same side.
  const outside = [0, 0, 0, 0, 0]
  let nearest = Infinity
  for (let corner = 0; corner < 8; corner++) {
    const at = [0, 1, 2].map((i) => box[i + (corner & (1 << i) ? 3 : 0)] - origin[i])
    const [x, y, , w] = [0, 1, 2, 3].map((i) => m[i] * at[0] + m[i + 4] * at[1] + m[i + 8] * at[2] + m[i + 12])
    outside[0] += +(x < -w)
    outside[1] += +(x > w)
    outside[2] += +(y < -w)
    outside[3] += +(y > w)
    outside[4] += +(w <= 0)
    nearest = Math.min(nearest, w)
  }
  // The eye can be inside the box. Closer than this nothing gets any larger, as in the shader.
  return outside.includes(8) ? null : pixelsPerMetre(view) / Math.max(0.05, nearest)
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
