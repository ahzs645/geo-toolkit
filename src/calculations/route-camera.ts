/** Local routes in longitude/latitude. Distances are cumulative horizontal metres. */
type Point = [number, number]
export interface RouteStation {
  point: Point
  metres: number
  bearing: number
}
export interface CameraPose {
  center: Point
  bearing: number
  pitch: number
  zoom: number
}

const clamp = (v: number) => Math.min(1, Math.max(0, v))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const ease = (t: number) => t * t * (3 - 2 * t)
function turn(a: number, b: number, t: number) {
  const d = (b - a) % 360
  return a + (d > 180 ? d - 360 : d < -180 ? d + 360 : d) * t
}

/** Interpolate local camera keyframes. Resolve heading across north via the shorter arc. */
export function blendCamera(a: CameraPose, b: CameraPose, fraction: number): CameraPose {
  if (!Number.isFinite(fraction)) throw new RangeError('Expected a finite camera fraction')
  const t = ease(clamp(fraction))
  return {
    center: [mix(a.center[0], b.center[0], t), mix(a.center[1], b.center[1], t)],
    bearing: turn(a.bearing, b.bearing, t),
    zoom: mix(a.zoom, b.zoom, t),
    pitch: mix(a.pitch, b.pitch, t),
  }
}

/** Compile once. Sample by distance, independently of frame rate and direction of scrubbing.
 * The target stays on the polyline while heading eases through a bend. */
export function routeCamera(route: readonly RouteStation[], turnMetres: number) {
  if (route.length < 2 || !Number.isFinite(turnMetres) || turnMetres <= 0)
    throw new RangeError('Expected a route and a positive turning distance')
  route.forEach(({ point: [x, y], metres, bearing }, i) => {
    if (
      ![x, y, metres, bearing].every(Number.isFinite) ||
      Math.abs(x) > 180 ||
      Math.abs(y) >= 90 ||
      (i === 0 ? metres !== 0 : metres <= route[i - 1].metres || Math.abs(x - route[i - 1].point[0]) > 180)
    )
      throw new RangeError('Invalid local station at ' + i)
  })
  const last = route.length - 1
  const radius = route.map((p, i) =>
    i === 0 || i === last
      ? 0
      : Math.min(turnMetres, (p.metres - route[i - 1].metres) / 2, (route[i + 1].metres - p.metres) / 2),
  )
  return (metres: number) => {
    if (!Number.isFinite(metres)) throw new RangeError('Expected a finite distance')
    let i = 0,
      end = last
    while (end - i > 1) {
      const mid = (i + end) >>> 1
      if (metres >= route[mid].metres) i = mid
      else end = mid
    }
    const a = route[i],
      b = route[end]
    const t = clamp((metres - a.metres) / (b.metres - a.metres))
    const center: Point = [mix(a.point[0], b.point[0], t), mix(a.point[1], b.point[1], t)]
    let bearing = a.bearing
    if (radius[i] && metres < a.metres + radius[i])
      bearing = turn(route[i - 1].bearing, a.bearing, ease(0.5 + (metres - a.metres) / (2 * radius[i])))
    else if (radius[end] && metres > b.metres - radius[end])
      bearing = turn(a.bearing, b.bearing, ease(0.5 + (metres - b.metres) / (2 * radius[end])))
    return { center, bearing, index: i, fraction: t }
  }
}

/** Reduce tilt where the ground behind the target rises towards the camera.
 * Unknown terrain retains the host's nominal pitch. This is a framing aid only. */
export function terrainPitch(pitch: number, run: number, behind: number | null, target: number | null) {
  if (!Number.isFinite(run) || run <= 0 || !Number.isFinite(pitch) || pitch < 0 || pitch >= 90)
    throw new RangeError('Invalid pitch or horizontal run')
  if (behind == null || target == null || !Number.isFinite(behind) || !Number.isFinite(target)) return pitch
  return Math.max(0, pitch - (Math.atan2(Math.max(0, behind - target), run) * 180) / Math.PI)
}
