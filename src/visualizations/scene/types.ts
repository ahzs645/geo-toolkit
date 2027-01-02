/** Clockwise compass bearing of the view, angle above the horizon, magnification and CSS-pixel offsets. */
export interface SceneCamera {
  azimuth: number
  elevation: number
  zoom: number
  panX: number
  panY: number
}

/** Replace the typed arrays when data changes. Position and colour triplets correspond one to one. */
export interface SceneGeometry {
  /** Local Cartesian metres, X east, Y north, Z up. */
  positions: Float32Array
  /** RGB components in [0, 255]. */
  colors: Uint8Array
  /** Optional index reported by onPick per overlay point, segment or triangle. -1 makes it unpickable. */
  pickIndices?: Int32Array
}

/** An image draped over a mesh. Replace the arrays or the image to change them: each is uploaded once. */
export interface SceneGround {
  /** Local Cartesian metres. Each group of three vertices is a triangle, counterclockwise when seen from above. */
  positions: Float32Array
  /** One pair per vertex. (0, 0) is the image's top left corner and (1, 1) its bottom right. */
  uvs: Float32Array
  /** Transparent pixels show the background. Keep it usable while mounted: it is uploaded again if the
   * graphics context is restored, so do not close an ImageBitmap early. */
  image: TexImageSource
  /** Strength over the background in [0, 1]. Defaults to 1. */
  opacity?: number
}

export interface PointSceneProps extends Pick<SceneGeometry, 'positions' | 'colors'> {
  /** [minX, minY, minZ, maxX, maxY, maxZ] for the entire scene, including overlays. */
  bounds: [number, number, number, number, number, number]
  camera: SceneCamera
  /** Vertical perspective angle at zoom 1, from 10 to 100 degrees. Omit or use 0 for
   * orthographic projection. Perspective supports points, lines and triangle meshes. */
  fieldOfView?: number
  onCameraChange: (next: SceneCamera) => void
  /** Point or voxel index, supplied overlay index, or null for a miss. All share the same index space. */
  onPick?: (index: number | null) => void
  /** Search radius in CSS pixels, from 0 to 12. Zero checks only the pixel under the pointer.
   * Defaults to 4 for mouse and keyboard or 10 for touch. */
  pickRadius?: number
  /** Highlight a primary point or voxel at this index. Use overlay colours for selected overlay primitives. */
  selected?: number | null
  /** Diameter in CSS pixels at the scene centre. If omitted, adapts to density and zoom. */
  pointSize?: number
  shape?: 'circle' | 'square'
  /** A positive edge length in metres switches from point sprites to solid, centred cubes. */
  voxelSize?: number
  /** In voxel mode, optional positive Z lengths per centre. Include bases and tops in the Z bounds. */
  columnHeights?: Float32Array
  /** During an active gesture, briefly draw a subset of centres instead of dense geometry. */
  gesturePreview?: boolean
  /** Leave ordinary wheel input to the page. Only Ctrl or Command + wheel zooms. */
  requireZoomModifier?: boolean
  /** Enhance depth discontinuities using eye-dome lighting. Off by default. */
  eyeDomeLighting?: boolean
  /** Shadow strength in [0, 4]. Defaults to 1. */
  edlStrength?: number
  /** Neighbourhood radius in CSS pixels in [0.5, 5]. Defaults to 1.4. */
  edlRadius?: number
  /** Solid CSS background, or bottom colour of a gradient when backgroundTop is set. */
  background?: string
  /** Optional CSS colour at the top of the scene. Also included in PNG captures. */
  backgroundTop?: string
  label: string
  /** Extra depth-tested point sprites, even in voxel or column mode. Share pointSize, shape and pick IDs. */
  overlayPoints?: SceneGeometry
  /** Each pair of vertices forms one line segment. */
  lines?: SceneGeometry
  /** Each group of three vertices forms a triangle, drawn on both sides. */
  triangles?: SceneGeometry
  /** Textured scenery below everything else. It is never picked or lit, and may reach far outside `bounds`:
   * it never changes the fit. Ground standing between the viewer and `bounds` is left out. */
  ground?: SceneGround
  /** Metres added to the ground's Z. Cheap to change. Defaults to 0. */
  groundHeight?: number
  className?: string
}

export interface PointSceneHandle {
  /** PNG of the current scene, including its background and selection. */
  capture(): Promise<Blob>
  /** Scene-relative CSS pixels, or null if outside the view or unavailable. Does not test occlusion. */
  project(position: [number, number, number]): [number, number] | null
}
