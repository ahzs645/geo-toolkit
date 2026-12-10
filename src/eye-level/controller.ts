/**
 * The eye-level camera's lifecycle, independent of React and of MapLibre: it takes a structural map
 * (`EyeLevelMap`, which a MapLibre `Map` satisfies) and is tested with a deterministic clock.
 */
import type { ElevationSource } from '../terrain/terrain.js'
import {
  fixedLookRotation,
  horizonSafePitch,
  lookAheadOnPath,
  nearestStation,
  offsetPosition,
  placeAlongPath,
  smoothAngle,
  viewRotation,
  type FixedLook,
  type LngLat,
  type LookAt,
  type PathStation,
  type PathVertex,
  type WalkOffset,
} from './geometry.js'

export type EyeLevelPose = {
  distanceMeters: number
  stationIndex: number
  /** Where the eye stands: the station of the view, never the map's centre, which is kilometres out at the horizon. */
  lng: number
  lat: number
  groundElevationMeters: number
  eyeElevationMeters: number
  /** The eye stands at the elevation `eyeElevationAt` gave, not the terrain's ground + eye height. */
  eyeElevationGiven?: boolean
  bearing: number
  pitch: number
  /** How far the walker has stepped off the line, metres; 0 on it. */
  offRoadMeters?: number
}
export type EyeLevelStatus = 'waiting-for-terrain' | 'ready' | 'invalid-camera'
export type EyeLevelOptions = {
  playing: boolean
  speedMetersPerSecond: number
  eyeHeightMeters: number
  /**
   * An eye elevation of the application's own (a surveyed eye, say), metres above sea level, for the point the eye
   * stands at, or null where it gives none: the eye then stands at the terrain's ground + `eyeHeightMeters`.
   */
  eyeElevationAt?: ((point: LngLat) => number | null) | null
  lookAt: LookAt | null
  /** The bearing a single-point line looks along. */
  spotBearing: number
  yaw: number
  tilt: number
  /**
   * Hold the view on a fixed bearing and pitch (degrees above the horizon) instead of looking along the line, with
   * its roll when it has one. Yaw and tilt still apply on top, so the view can be nudged into line.
   */
  fixedLook?: FixedLook | null
  /**
   * Stepped off the line while paused: the eye stands this far east and north of the line position, on the same
   * ground. Playback ignores it.
   */
  walk?: WalkOffset | null
  /** Called at most every 100 ms. Round it before it reaches React state. */
  onPosition: (pose: EyeLevelPose) => void
  onReachEnd?: () => void
  onStatus?: (status: EyeLevelStatus) => void
}
type Gesture = { isEnabled(): boolean; disable(): unknown; enable(): unknown }
export type EyeLevelCameraOptions = {
  center?: { lng: number; lat: number } | [number, number]
  zoom?: number
  bearing?: number
  pitch?: number
  roll?: number
  elevation?: number
  padding?: unknown
}
/** The part of a MapLibre map the controller uses. */
export type EyeLevelMap = {
  getCenter(): { lng: number; lat: number }
  getZoom(): number
  getBearing(): number
  getPitch(): number
  getRoll?(): number
  getElevation?(): number
  getCenterElevation?(): number
  getCameraTargetElevation?(): number
  getPadding?(): unknown
  /**
   * The canvas, for its size. MapLibre keeps the zoom and centre through a resize, which moves an eye-level camera
   * off its station (a taller canvas puts it further back from the target), so a resize places the camera again.
   */
  getCanvas?(): { clientWidth: number; clientHeight: number }
  /**
   * The vertical field of view. MapLibre keeps the zoom through a change of field as it does through a resize, which
   * moves the camera along its view (a narrower lens stands it further back), so a new lens places the camera again.
   */
  getVerticalFieldOfView?(): number
  getMaxPitch(): number
  setMaxPitch(value: number): unknown
  getCenterClampedToGround(): boolean
  setCenterClampedToGround(value: boolean): unknown
  getTerrain(): unknown
  queryTerrainElevation(point: [number, number]): number | null
  calculateCameraOptionsFromTo?(
    from: { lng: number; lat: number },
    altitudeFrom: number,
    to: { lng: number; lat: number },
    altitudeTo: number,
  ): EyeLevelCameraOptions
  calculateCameraOptionsFromCameraLngLatAltRotation(
    point: { lng: number; lat: number },
    altitude: number,
    bearing: number,
    pitch: number,
    roll: number,
  ): EyeLevelCameraOptions
  jumpTo(options: EyeLevelCameraOptions): unknown
  stop(): unknown
  dragPan?: Gesture
  dragRotate?: Gesture
  scrollZoom?: Gesture
  boxZoom?: Gesture
  doubleClickZoom?: Gesture
  keyboard?: Gesture
  touchZoomRotate?: Gesture
  touchPitch?: Gesture
}
const gestureNames = [
  'dragPan',
  'dragRotate',
  'scrollZoom',
  'boxZoom',
  'doubleClickZoom',
  'keyboard',
  'touchZoomRotate',
  'touchPitch',
] as const
export function finiteCamera(camera: EyeLevelCameraOptions): boolean {
  const center = camera.center,
    xy = Array.isArray(center) ? center : center ? [center.lng, center.lat] : []
  return (
    xy.length === 2 &&
    xy.every(Number.isFinite) &&
    [camera.zoom, camera.bearing, camera.pitch, camera.roll, camera.elevation ?? 0].every(Number.isFinite)
  )
}
/**
 * Stands a camera on a line over terrain and keeps it there, frame by frame (`tick`). `start` takes over the map
 * (gestures off, pitch past 85°, the centre unclamped from the ground) and `stop` gives it back as it was.
 *
 * Ground is read from `elevation` when given (a fixed decoded mosaic: MapLibre's own reading follows the rendered
 * level of detail and returns 0 for an unloaded tile), or from the map's terrain when `elevation` is undefined; null
 * means no ground source, and the camera waits. It never falls back to sea level.
 */
export class EyeLevelController {
  private distance = 0
  private lastTime: number | null = null
  private lastReport = -Infinity
  private lastPoseKey = ''
  private rotation: { bearing: number; pitch: number } | null = null
  /** Where the camera was last stood, exactly. */
  private placedAt: { lng: number; lat: number } | null = null
  private ended = false
  private started = false
  private status: EyeLevelStatus | null = null
  private snapshot: EyeLevelCameraOptions | null = null
  private maxPitch = 85
  private clamped = true
  private enabled = new Map<Gesture, boolean>()
  constructor(
    private map: EyeLevelMap,
    private path: PathVertex[],
    private stations: PathStation[],
    private elevation?: ElevationSource | null,
  ) {}
  start(distance: number) {
    if (this.started) return
    this.started = true
    const center = this.map.getCenter()
    this.snapshot = {
      center: [center.lng, center.lat],
      zoom: this.map.getZoom(),
      bearing: this.map.getBearing(),
      pitch: this.map.getPitch(),
      roll: this.map.getRoll?.() ?? 0,
    }
    const elevation =
      this.map.getCenterElevation?.() ?? this.map.getElevation?.() ?? this.map.getCameraTargetElevation?.() ?? 0
    if (Number.isFinite(elevation)) this.snapshot.elevation = elevation
    const padding = this.map.getPadding?.()
    if (padding) this.snapshot.padding = padding
    this.maxPitch = this.map.getMaxPitch()
    this.clamped = this.map.getCenterClampedToGround()
    this.map.stop()
    this.map.setCenterClampedToGround(false)
    this.map.setMaxPitch(110)
    for (const name of gestureNames) {
      const handler = this.map[name]
      if (handler) {
        this.enabled.set(handler, handler.isEnabled())
        handler.disable()
      }
    }
    this.seek(distance)
  }
  seek(distance: number) {
    this.distance = Math.max(
      0,
      Math.min(this.path[this.path.length - 1]?.distanceAlongMeters ?? 0, Number.isFinite(distance) ? distance : 0),
    )
    this.lastTime = null
    this.rotation = null
    this.lastPoseKey = ''
    this.lastReport = -Infinity
    this.ended = false
  }
  /** The last status reported: a view still waiting for terrain keeps ticking. */
  get currentStatus(): EyeLevelStatus | null {
    return this.status
  }
  private setStatus(status: EyeLevelStatus, options: EyeLevelOptions) {
    if (status !== this.status) {
      this.status = status
      options.onStatus?.(status)
    }
  }
  tick(now: number, options: EyeLevelOptions): void {
    if (!this.started || !Number.isFinite(now)) return
    const gap = this.lastTime === null ? 0 : Math.max(0, (now - this.lastTime) / 1000)
    // Preserve real travel speed at low frame rates. A long browser stall or
    // unavailable terrain holds position rather than accumulating a leap.
    const elapsed = this.status === 'ready' && gap <= 0.5 ? gap : 0
    this.lastTime = now
    const total = this.path[this.path.length - 1]?.distanceAlongMeters ?? 0
    const next = Math.max(
      0,
      Math.min(total, this.distance + (options.playing ? Math.max(0, options.speedMetersPerSecond) * elapsed : 0)),
    )
    const onLine = placeAlongPath(this.path, next)
    if (!onLine) return
    const walk = options.playing ? null : (options.walk ?? null)
    const placement = offsetPosition(onLine, walk)
    const offRoadMeters = walk ? Math.hypot(walk.east, walk.north) : 0
    const terrainAt = (point: { lng: number; lat: number }) =>
      this.elevation === undefined
        ? this.map.queryTerrainElevation([point.lng, point.lat])
        : (this.elevation?.elevationAt(point.lng, point.lat) ?? null)
    // MapLibre can return 0 (not null) for an unloaded camera tile. A fixed
    // decoded mosaic avoids a false sea-level camera and terrain-LOD bobbing.
    const ground = this.map.getTerrain() ? terrainAt(placement) : null
    // No sea-level fallback, no accumulated jump while terrain is loading.
    if (ground === null || !Number.isFinite(ground)) {
      this.setStatus('waiting-for-terrain', options)
      return
    }
    if (!Number.isFinite(options.eyeHeightMeters) || options.eyeHeightMeters <= 0) {
      this.setStatus('invalid-camera', options)
      return
    }
    const given = options.eyeElevationAt?.(placement) ?? null
    const eye = given ?? ground + options.eyeHeightMeters
    const ahead = lookAheadOnPath(this.path, next, Math.max(15, options.speedMetersPerSecond * 1.5))
    const beforeGround = ahead ? terrainAt(ahead.before) : null
    const afterGround = ahead ? terrainAt(ahead.after) : null
    const grade =
      ahead &&
      ahead.span > 1 &&
      beforeGround !== null &&
      afterGround !== null &&
      Number.isFinite(beforeGround) &&
      Number.isFinite(afterGround)
        ? (Math.atan2(afterGround - beforeGround, ahead.span) * 180) / Math.PI
        : 0
    // A fixed look reaches further down than a line look (a photo from the air) and keeps its roll.
    const fixed = options.fixedLook ? fixedLookRotation(options.fixedLook, options.yaw, options.tilt) : null
    const desired = fixed
      ? { bearing: fixed.bearing, pitch: fixed.pitch }
      : viewRotation(
          placement,
          eye,
          options.lookAt,
          this.path.length > 1 ? (ahead?.bearing ?? placement.travelBearing) : options.spotBearing,
          options.yaw,
          // Off the line the line's grade says nothing about the ground underfoot.
          options.tilt + (options.lookAt || offRoadMeters > 0 ? 0 : grade),
        )
    // Damping the direction preserves the actual position and eye clearance.
    // Paused look controls stay immediate; seek resets the filter completely.
    const amount = 1 - Math.exp(-elapsed / 0.18)
    const rotation =
      this.rotation && options.playing
        ? {
            bearing: smoothAngle(this.rotation.bearing, desired.bearing, amount),
            pitch: this.rotation.pitch + (desired.pitch - this.rotation.pitch) * amount,
          }
        : desired
    this.rotation = rotation
    const roll = fixed?.roll ?? 0
    // The canvas size is part of the pose: after a resize the same zoom stands the camera somewhere else. Going
    // fullscreen once put it 29 m behind the station, with what stood behind the station drawn in front of it. The
    // field of view is too, for the same reason: a lens change keeps the zoom.
    const canvas = this.map.getCanvas?.()
    const key = [
      placement.lng,
      placement.lat,
      eye,
      rotation.bearing,
      rotation.pitch,
      roll,
      canvas?.clientWidth,
      canvas?.clientHeight,
      this.map.getVerticalFieldOfView?.(),
    ].join('|')
    if (key !== this.lastPoseKey) {
      // Keep the map target close to the eye. The rotation-only helper targets
      // kilometres away near the horizon, giving a near clip plane hundreds of
      // metres out: it clips the line and everything drawn beside it.
      const metres = 40,
        radians = (rotation.bearing * Math.PI) / 180
      const target = {
        lng: placement.lng + (Math.sin(radians) * metres) / (111320 * Math.cos((placement.lat * Math.PI) / 180)),
        lat: placement.lat + (Math.cos(radians) * metres) / 111320,
      }
      const pitch = horizonSafePitch(rotation.pitch)
      const targetElevation = eye + Math.tan(((pitch - 90) * Math.PI) / 180) * metres
      // Roll is passed every time, never left out: an omitted roll reaches `jumpTo` as undefined and leaves the
      // transform's matrices null from then on. It turns the camera about its own axis, so the eye stays put.
      const camera = this.map.calculateCameraOptionsFromTo
        ? { ...this.map.calculateCameraOptionsFromTo(placement, eye, target, targetElevation), roll }
        : this.map.calculateCameraOptionsFromCameraLngLatAltRotation(placement, eye, rotation.bearing, pitch, roll)
      if (!finiteCamera(camera)) {
        this.setStatus('invalid-camera', options)
        return
      }
      this.map.jumpTo(camera)
      this.lastPoseKey = key
    }
    this.distance = next
    this.placedAt = { lng: placement.lng, lat: placement.lat }
    this.setStatus('ready', options)
    if (now - this.lastReport > 100) {
      this.lastReport = now
      options.onPosition({
        distanceMeters: next,
        stationIndex: nearestStation(this.stations, next),
        lng: placement.lng,
        lat: placement.lat,
        groundElevationMeters: ground,
        eyeElevationMeters: eye,
        ...(given !== null ? { eyeElevationGiven: true } : {}),
        ...rotation,
        offRoadMeters,
      })
    }
    if (options.playing && next === total && total > 0 && !this.ended) {
      this.ended = true
      options.onReachEnd?.()
    }
    if (!options.playing && next < total) this.ended = false
  }
  /** Where the camera stands now, exactly; null before the first pose is placed. */
  get placed(): { lng: number; lat: number } | null {
    return this.placedAt
  }
  /** The bearing the camera looks along now, for walking forward; null before the first frame. */
  viewBearing(): number | null {
    return this.rotation?.bearing ?? null
  }
  /**
   * Whether the walker can stand at this offset from the current line position: the ground must be loaded there.
   * Walking off the loaded ground holds the walker rather than dropping the eye to sea level.
   */
  canStand(offset: WalkOffset): boolean {
    const onLine = placeAlongPath(this.path, this.distance)
    if (!onLine) return false
    const point = offsetPosition(onLine, offset)
    const ground =
      this.elevation === undefined
        ? this.map.queryTerrainElevation([point.lng, point.lat])
        : (this.elevation?.elevationAt(point.lng, point.lat) ?? null)
    return ground !== null && Number.isFinite(ground)
  }
  stop() {
    if (!this.started) return
    this.started = false
    this.map.stop()
    // Restore in an order that does not clamp the eye-level view before restoring its centre.
    if (this.snapshot) this.map.jumpTo(this.snapshot)
    this.map.setMaxPitch(this.maxPitch)
    this.map.setCenterClampedToGround(this.clamped)
    for (const [handler, wasEnabled] of this.enabled) if (wasEnabled) handler.enable()
    this.enabled.clear()
    this.lastTime = null
  }
}
