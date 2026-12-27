// Matches position fixes to a planned indoor walk. Keep the coordinates local to one
// map revision. No sensors, storage or network.
type Point = readonly [number, number]
type Venue = { vertices: readonly Point[]; levels: readonly string[] }
type TrackedWalk = { nodes: readonly number[]; connector?: string }
export type IndoorFix = {
  x: number
  z: number
  floor: string
  /** Horizontal uncertainty radius in metres. */
  accuracy: number
  /** Milliseconds on the same clock as update's now argument. */
  time: number
}
export type IndoorPositionState = {
  status: 'tracking' | 'arrived' | 'stale' | 'wrong-floor' | 'coarse' | 'off-route' | 'invalid'
  point: [number, number] | null
  floor: string
  step: number
  /** Index in walk.nodes at or immediately behind the projection. */
  at: number
  progress: number
  remaining: number
}

// Prototype policy. Calibrate against surveyed landmarks and adjacent corridors.
const maxAgeMs = 5000
const maxAccuracy = 5
const maxOffset = 4
const landingRadius = 5
const walkingSpeed = 1.5
const clamp = (f: number) => Math.max(0, Math.min(f, 1))

/** Use one instance per trip and position source. A reroute requires a new tracker. */
export function createIndoorTracker(data: Venue, walk: TrackedWalk, steps: readonly { at: number }[]) {
  if (
    !walk.nodes.length ||
    !steps.length ||
    steps.some(
      (s, i) => !Number.isInteger(s.at) || s.at < 0 || s.at >= walk.nodes.length || (i > 0 && s.at < steps[i - 1].at),
    )
  )
    throw new RangeError('Invalid route or step order')
  let total = 0
  let time = 0
  const path = walk.nodes.map((id, i) => {
    const point = data.vertices[id]
    const floor = data.levels[id]
    if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !floor)
      throw new RangeError('Missing route coordinate or level')
    const [x, z] = point
    if (i > 0) {
      const prev = walk.nodes[i - 1]
      const [px, pz] = data.vertices[prev]
      const crossing = data.levels[prev] !== floor
      // Five metres stand in for the height of a floor, which the walk does not say.
      const length = Math.hypot(x - px, z - pz, crossing ? 5 : 0)
      total += length
      time += crossing
        ? Math.max(walk.connector === 'elevator' ? 12000 : 9000, (1000 * length) / walkingSpeed)
        : (1000 * length) / walkingSpeed
    }
    return { x, z, floor, metres: total, time }
  })
  const durationMs = Math.ceil(time)
  const last = path.length - 1
  let previousTime = -Infinity
  let metres = 0
  let leg = 0
  let state: IndoorPositionState = {
    status: 'stale',
    floor: path[0].floor,
    point: null,
    at: 0,
    step: 0,
    progress: 0,
    remaining: Math.ceil(total),
  }
  let latest = state
  const reject = (status: IndoorPositionState['status']): IndoorPositionState => {
    latest = { ...state, status, point: null }
    return latest
  }
  // A provider can stop delivering updates altogether. Check from the host's clock.
  function current(nowMs: number = Date.now()): IndoorPositionState {
    if (!Number.isFinite(nowMs) || nowMs < previousTime) return reject('invalid')
    if (nowMs - previousTime > maxAgeMs) return reject('stale')
    return latest
  }

  /** Pass the current time independently so an old fix cannot keep a moving marker alive. */
  function update(fix: IndoorFix, nowMs: number = Date.now()): IndoorPositionState {
    if (
      !fix ||
      ![fix.time, fix.x, fix.z, fix.accuracy, nowMs].every(Number.isFinite) ||
      fix.accuracy < 0 ||
      !fix.floor ||
      fix.time > nowMs
    )
      return reject('invalid')
    if (nowMs - fix.time > maxAgeMs || fix.time <= previousTime) return reject('stale')
    if (fix.accuracy > maxAccuracy) return reject('coarse')
    // Stay on the current contiguous leg, even when the route visits a level twice.
    let first = leg
    if (fix.floor !== path[first].floor) {
      while (first < last && path[first + 1].floor === path[leg].floor) first++
      const exit = path[first + 1]
      if (
        !state.point ||
        path[first].metres - metres > landingRadius ||
        !exit ||
        exit.floor !== fix.floor ||
        Math.hypot(exit.x - fix.x, exit.z - fix.z) > landingRadius
      )
        return reject('wrong-floor')
      first++
    }
    // Treat a connector as a single transition between known landings.
    const origin = first === leg ? metres : path[first].metres
    const elapsed = (fix.time - previousTime) / 1000
    const feasible = state.point ? 3 * elapsed + maxOffset : 8
    // Prefer the nearby continuation at a switchback. Limit this bias so that a
    // genuine change in direction can still move the marker back along the route.
    const expected = state.point ? origin + Math.min(elapsed * walkingSpeed, 3) : origin
    let best = Infinity
    let at = first
    let along = 0
    let point: [number, number] = [0, 0]
    for (let i = first; i <= last && path[i].floor === fix.floor; i++) {
      const a = path[i]
      const b = path[i + 1]?.floor === fix.floor ? path[i + 1] : a
      const dx = b.x - a.x,
        dz = b.z - a.z
      const t = clamp(((fix.x - a.x) * dx + (fix.z - a.z) * dz) / (dx * dx + dz * dz || 1))
      const x = a.x + dx * t,
        z = a.z + dz * t
      const offset = Math.hypot(fix.x - x, fix.z - z)
      const m = a.metres + t * (b.metres - a.metres)
      if (offset > maxOffset || Math.abs(m - origin) > feasible) continue
      const score = offset + Math.min(0.65, 0.25 * Math.abs(m - expected))
      if (score >= best) continue
      best = score
      along = m
      point = [x, z]
      at = t === 1 ? i + 1 : i
    }
    if (!Number.isFinite(best)) return reject('off-route')
    const arrival = path[last]
    const arrived = fix.floor === arrival.floor && total - along <= 0.5
    // An inaccurate or distant fix can project to the end of the last segment.
    // Keep the last good distance rather than showing 100% before arrival.
    if (arrived && (fix.accuracy > 2 || Math.hypot(arrival.x - fix.x, arrival.z - fix.z) > 1.5)) return reject('coarse')
    if (arrived) {
      point = [arrival.x, arrival.z]
      at = last
      along = total
    }
    let step = 0
    for (let i = 1; i < steps.length; i++) {
      if (steps[i].at > at || (!arrived && steps[i].at === last)) break
      step = i
    }
    previousTime = fix.time
    leg = first
    metres = along
    state = {
      status: arrived ? 'arrived' : 'tracking',
      floor: fix.floor,
      point,
      step,
      at,
      progress: arrived ? 1 : total ? along / total : 0,
      remaining: Math.ceil(total - along),
    }
    latest = state
    return state
  }

  /** Synthetic feed. Pause at the departure landing until the simulated exit fix. */
  function replay(elapsedMs: number): IndoorFix {
    const t = Math.max(0, Math.min(durationMs, elapsedMs))
    let i = 0
    while (i < last && path[i + 1].time <= t) i++
    const a = path[i],
      b = path[i + 1]
    const fix = { x: a.x, z: a.z, floor: a.floor, accuracy: 1, time: t }
    if (!b || b.floor !== a.floor) return fix
    const ratio = (t - a.time) / (b.time - a.time)
    const dx = b.x - a.x,
      dz = b.z - a.z
    // Small, repeatable lateral drift. Taper at each vertex so joins remain continuous.
    const drift = (0.3 * Math.sin(t / 650) * Math.sin(Math.PI * ratio)) / (Math.hypot(dx, dz) || 1)
    return { ...fix, x: a.x + dx * ratio - dz * drift, z: a.z + dz * ratio + dx * drift }
  }

  let cursor = -1
  function sample(elapsedMs: number): IndoorPositionState {
    if (!Number.isFinite(elapsedMs)) return reject('invalid')
    const t = Math.max(0, Math.min(durationMs, elapsedMs))
    if (t === cursor) return latest
    if (t < cursor) return reject('stale')
    // Process skipped replay samples after a slow frame, including connector landings.
    for (let tick = cursor < 0 ? 0 : cursor + 500; tick < t; tick += 500) update(replay(tick), tick)
    cursor = t
    return update(replay(t), t)
  }
  return { durationMs, update, replay, sample, current }
}
