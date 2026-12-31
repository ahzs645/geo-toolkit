/** A Y-up drawing in local units, independent of geographic coordinates and tiles. */
import * as THREE from 'three'
import { MapControls } from 'three/examples/jsm/controls/MapControls.js'

export interface LocalMeshData {
  positions: Float32Array
  /** Three display RGB bytes per vertex, with no lighting or transfer function applied. */
  colors: Uint8Array
  indices: Uint16Array | Uint32Array
}

export function createLocalMesh({ positions, colors, indices }: LocalMeshData) {
  if (
    !positions.length ||
    positions.length % 3 ||
    colors.length !== positions.length ||
    !indices.length ||
    indices.length % 3
  )
    throw new RangeError('Expected XYZ and RGB triples and indexed triangles')
  for (const index of indices) if (index >= positions.length / 3) throw new RangeError('Vertex index out of range')
  for (const coordinate of positions) if (!Number.isFinite(coordinate)) throw new RangeError('Non-finite vertex')
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3, true))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeBoundingBox()
  const material = new THREE.ShaderMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
    vertexShader: `varying vec3 rgb;
      void main() {
        rgb = color;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: 'varying vec3 rgb; void main() { gl_FragColor = vec4(rgb, 1.0); }',
  })
  // The material array lets the host show alternative sets of triangles via groups.
  geometry.addGroup(0, indices.length, 0)
  const object = new THREE.Mesh(geometry, [material])
  return {
    object,
    dispose() {
      object.removeFromParent()
      geometry.dispose()
      material.dispose()
    },
  }
}

/** A registered grid with immutable source measurements and one drawable mesh.
 * Target heights are absolute local Y coordinates, in vertex order. */
export function createLocalSurface(data: LocalMeshData, heights?: Float32Array) {
  if (heights && (heights.length * 3 !== data.positions.length || !heights.every(Number.isFinite)))
    throw new RangeError('Expected one finite target elevation per vertex.')
  const mesh = createLocalMesh({ ...data, positions: data.positions.slice(), colors: data.colors.slice() })
  const geometry = mesh.object.geometry
  const xyz = geometry.getAttribute('position')
  const rgb = geometry.getAttribute('color')
  let lastHeight = 0,
    lastTint = 0,
    lastColors = data.colors
  /** Interpolate geometry and display colours independently. Keep inputs immutable. */
  function seek(progress: number, colors: Uint8Array = data.colors, tint = progress) {
    if (colors.length !== data.colors.length || !Number.isFinite(progress) || !Number.isFinite(tint))
      throw new RangeError('Expected a finite fraction and one RGB triple per vertex.')
    const t = THREE.MathUtils.clamp(progress, 0, 1)
    const mix = THREE.MathUtils.clamp(tint, 0, 1)
    if (heights && t !== lastHeight) {
      for (let i = 0; i < heights.length; i++) {
        const k = 3 * i + 1
        xyz.array[k] = data.positions[k] + (heights[i] - data.positions[k]) * t
      }
      lastHeight = t
      xyz.needsUpdate = true
      // Let picking recompute bounds after a move, even when the grid contracts.
      geometry.boundingBox = null
      geometry.boundingSphere = null
    }
    if (colors !== lastColors || mix !== lastTint) {
      for (let i = 0; i < colors.length; i++)
        rgb.array[i] = Math.round(data.colors[i] + (colors[i] - data.colors[i]) * mix)
      rgb.needsUpdate = true
      lastTint = mix
      lastColors = colors
    }
  }
  return { ...mesh, seek }
}

export interface LocalFrame {
  /** Dimensions of the usable area, in CSS pixels. */
  width: number
  height: number
  /** Direction from the target to the camera, including distance in local units. */
  offset: THREE.Vector3
}

/** Fit actual projected vertices. An oblique building can occupy much less than its axis-aligned box. */
export function localFitZoom(
  geometry: THREE.BufferGeometry,
  camera: THREE.OrthographicCamera,
  frame: Pick<LocalFrame, 'width' | 'height'>,
) {
  const vertices = geometry.getAttribute('position')
  const point = new THREE.Vector3()
  const bounds = new THREE.Box3()
  camera.updateMatrixWorld()
  for (let i = 0; i < vertices.count; i++) {
    point.fromBufferAttribute(vertices, i).applyMatrix4(camera.matrixWorldInverse)
    bounds.expandByPoint(point)
  }
  const size = bounds.getSize(point)
  const zoom = Math.min(frame.width / size.x, frame.height / size.y)
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1
}

export interface LocalSceneOptions {
  label: string
  /** Stable input area when the drawing canvas is transformed during gestures. */
  input?: HTMLElement
  onChange: () => void
  near?: number
  far?: number
  minTilt?: number
  maxTilt?: number
}

/** Where the camera looks, and from which side. */
export interface LocalPose {
  target: THREE.Vector3
  zoom: number
  /** Radians from straight above. */
  tilt: number
  /** The camera's side of the target about Y, in radians from +Z. Kept when left out. */
  azimuth?: number
}

/** A camera stop centred at a CSS pixel in the same canvas. */
export interface LocalView extends Required<LocalPose> {
  cx: number
  cy: number
}

/** Seek in either direction without restarting an animation or moving either endpoint. */
export function interpolateLocalView(from: LocalView, to: LocalView, progress: number): LocalView {
  if (!Number.isFinite(progress) || !(from.zoom > 0 && to.zoom > 0)) throw new RangeError('Invalid view transition.')
  const t = THREE.MathUtils.clamp(progress, 0, 1)
  const mix = (a: number, b: number) => a + (b - a) * t
  const turn = to.azimuth - from.azimuth
  return {
    target: from.target.clone().lerp(to.target, t),
    zoom: from.zoom * (to.zoom / from.zoom) ** t,
    tilt: mix(from.tilt, to.tilt),
    azimuth: from.azimuth + Math.atan2(Math.sin(turn), Math.cos(turn)) * t,
    cx: mix(from.cx, to.cx),
    cy: mix(from.cy, to.cy),
  }
}

/** The azimuth that puts a direction across the ground at the top of the screen. */
export const facing = (x: number, z: number) => Math.atan2(-x, -z)

/** The host schedules renders and owns the meshes. One canvas serves both plan and oblique views. */
export function createLocalScene({
  label,
  input,
  onChange,
  near = 0.1,
  far = 10000,
  minTilt = 0.01,
  maxTilt = Math.PI / 2,
}: LocalSceneOptions) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  const canvas = renderer.domElement
  canvas.setAttribute('aria-label', label)
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, near, far)
  const controls = new MapControls(camera, input ?? canvas)
  controls.zoomToCursor = true
  controls.minPolarAngle = minTilt
  controls.maxPolarAngle = maxTilt
  controls.enableDamping = false
  controls.addEventListener('change', onChange)
  const ray = new THREE.Raycaster()
  let width = 1,
    height = 1

  let moving = 0
  function still() {
    cancelAnimationFrame(moving)
    moving = 0
  }
  function pose({ target, zoom, tilt, azimuth = 0 }: LocalPose) {
    const orbit = new THREE.Spherical(camera.position.distanceTo(controls.target), Math.max(1e-6, tilt), azimuth)
    controls.minPolarAngle = 1e-6
    controls.maxPolarAngle = maxTilt
    controls.target.copy(target)
    camera.position.copy(target).add(new THREE.Vector3().setFromSpherical(orbit))
    camera.zoom = THREE.MathUtils.clamp(zoom, controls.minZoom, controls.maxZoom)
    camera.updateProjectionMatrix()
    controls.update()
    onChange()
  }
  const current = (): Required<LocalPose> => {
    const { theta, phi } = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target))
    return { target: controls.target.clone(), zoom: camera.zoom, tilt: phi, azimuth: theta }
  }
  /** Moves there over `ms`, the short way round. A touch, or any other camera call, takes over. */
  function move(to: LocalPose, ms: number) {
    still()
    const from = current()
    const tilt = THREE.MathUtils.clamp(to.tilt, 1e-6, maxTilt)
    const turn = THREE.MathUtils.euclideanModulo((to.azimuth ?? from.azimuth) - from.azimuth + Math.PI, 2 * Math.PI)
    const azimuth = from.azimuth + turn - Math.PI
    const settle = () => {
      pose({ ...to, tilt, azimuth })
      const plan = tilt < minTilt
      controls.enableRotate = !plan
      controls.minPolarAngle = plan ? 1e-6 : minTilt
      controls.maxPolarAngle = plan ? 1e-6 : maxTilt
    }
    if (!(ms > 0)) return settle()
    let began: number | undefined
    const step = (now: number) => {
      began ??= now
      const t = Math.min(1, (now - began) / ms)
      const k = t * t * (3 - 2 * t)
      if (t === 1) {
        moving = 0
        return settle()
      }
      moving = requestAnimationFrame(step)
      pose({
        target: from.target.clone().lerp(to.target, k),
        zoom: from.zoom * (to.zoom / from.zoom) ** k,
        tilt: from.tilt + (tilt - from.tilt) * k,
        azimuth: from.azimuth + (azimuth - from.azimuth) * k,
      })
    }
    moving = requestAnimationFrame(step)
  }
  controls.addEventListener('start', still)

  function focus(target: THREE.Vector3, zoom: number) {
    still()
    camera.position.add(target.clone().sub(controls.target))
    controls.target.copy(target)
    camera.zoom = THREE.MathUtils.clamp(zoom, controls.minZoom, controls.maxZoom)
    camera.updateProjectionMatrix()
    controls.update()
    onChange()
  }
  function tilt(radians: number) {
    still()
    const offset = camera.position.clone().sub(controls.target)
    const orbit = new THREE.Spherical().setFromVector3(offset)
    orbit.phi = THREE.MathUtils.clamp(radians, controls.minPolarAngle, controls.maxPolarAngle)
    camera.position.copy(controls.target).add(offset.setFromSpherical(orbit))
    controls.update()
    onChange()
  }
  return {
    canvas,
    scene,
    camera,
    controls,
    focus,
    move,
    /** Seek along a path of local views. Integer positions land on the supplied stops. */
    seek(views: readonly LocalView[], progress: number) {
      if (!views.length || !Number.isFinite(progress))
        throw new RangeError('Expected a local view and finite progress.')
      const t = THREE.MathUtils.clamp(progress, 0, views.length - 1)
      const i = Math.floor(t)
      const next = interpolateLocalView(views[i], views[Math.min(i + 1, views.length - 1)], t - i)
      camera.setViewOffset(width, height, width / 2 - next.cx, height / 2 - next.cy, width, height)
      move(next, 0)
    },
    resize(w: number, h: number, pixelRatio = 1) {
      if (!(w > 0 && h > 0 && pixelRatio > 0)) return
      width = w
      height = h
      renderer.setPixelRatio(pixelRatio)
      renderer.setSize(w, h, false)
      camera.left = -w / 2
      camera.right = w / 2
      camera.top = h / 2
      camera.bottom = -h / 2
      camera.clearViewOffset()
      camera.updateProjectionMatrix()
    },
    /** Set the pose and return the fit scale so the host can apply its own zoom limits. */
    frame(geometry: THREE.BufferGeometry, { offset, width, height }: LocalFrame) {
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      geometry.boundingBox!.getCenter(controls.target)
      camera.position.copy(controls.target).add(offset)
      controls.update()
      camera.lookAt(controls.target)
      return localFitZoom(geometry, camera, { width, height })
    },
    setPlan(plan: boolean, obliqueTilt = Math.PI / 4) {
      controls.enableRotate = !plan
      // OrbitControls keeps a small angle at its pole.
      controls.minPolarAngle = plan ? 1e-6 : minTilt
      controls.maxPolarAngle = plan ? 1e-6 : maxTilt
      tilt(plan ? 1e-6 : obliqueTilt)
    },
    tiltBy(delta: number) {
      tilt(controls.getPolarAngle() + delta)
    },
    project(point: readonly [number, number, number]): [number, number] {
      const ndc = new THREE.Vector3(...point).project(camera)
      return [((1 + ndc.x) * width) / 2, ((1 - ndc.y) * height) / 2]
    },
    pick(object: THREE.Object3D, x: number, y: number, view = camera): THREE.Vector3 | undefined {
      ray.setFromCamera(new THREE.Vector2((2 * x) / width - 1, 1 - (2 * y) / height), view)
      return ray.intersectObject(object, true)[0]?.point
    },
    render(view = camera) {
      renderer.render(scene, view)
    },
    /** Two passes with identical framing. Scissoring only affects the pixels drawn. */
    renderComparison(percent: number, prepare: (side: 'left' | 'right') => void) {
      const split = Math.round((width * THREE.MathUtils.clamp(percent, 0, 100)) / 100)
      renderer.setScissorTest(true)
      try {
        if (split > 0) {
          prepare('left')
          renderer.setScissor(0, 0, split, height)
          renderer.render(scene, camera)
        }
        if (split < width) {
          prepare('right')
          renderer.setScissor(split, 0, width - split, height)
          renderer.render(scene, camera)
        }
      } finally {
        renderer.setScissorTest(false)
      }
    },
    /** Upload a new mesh before the first visible frame. */
    warm() {
      const previous = renderer.getRenderTarget()
      const target = new THREE.WebGLRenderTarget(1, 1)
      try {
        renderer.setRenderTarget(target)
        renderer.render(scene, camera)
      } finally {
        renderer.setRenderTarget(previous)
        target.dispose()
      }
    },
    dispose() {
      still()
      controls.removeEventListener('start', still)
      controls.removeEventListener('change', onChange)
      controls.dispose()
      renderer.dispose()
      canvas.remove()
    },
  }
}
