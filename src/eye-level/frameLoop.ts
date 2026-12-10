/**
 * The eye-level camera's frame loop, independent of React and of the DOM: it takes the map's `on`/`off`, a window's
 * animation frames and a clock, so it is tested with fakes.
 *
 * It runs every frame only while something can move the camera: the application says so (playing, a key held), the
 * camera is not yet placed (terrain loading), or it is within `awakeMs` of a wake. A still view then asks for no
 * frames: a road view drew about 120 a second while an export waited on it. The map's `data` (terrain arriving) and
 * `resize` (a new canvas size stands the same zoom somewhere else) wake it; anything else that moves the camera (a
 * prop, a key, a look) must call `wake`, or the camera stays where it was.
 */
import type { EyeLevelStatus } from './controller.js'

/** How long the loop keeps drawing after a wake, milliseconds. */
export const EYE_LEVEL_AWAKE_MS = 1000

/** The animation frames of the window the map is in (another window's, for a map opened in its own tab). */
export type FrameScheduler = {
  requestAnimationFrame(callback: (time: number) => void): number
  cancelAnimationFrame(handle: number): void
}
/** The part of a map the loop listens to. */
export type FrameLoopMap = {
  on(type: 'data' | 'resize', listener: () => void): unknown
  off(type: 'data' | 'resize', listener: () => void): unknown
}
export type EyeLevelFrame = {
  /** The frame's timestamp, milliseconds. */
  time: number
  /** Seconds since the previous frame, up to 0.5; 0 on the first frame after a sleep, so nothing leaps the sleep. */
  dt: number
  /** Milliseconds since the previous frame, or null on the first frame after a sleep, which is not a slow frame. */
  gapMs: number | null
  /** When the loop started, on the loop's clock. */
  startedAt: number
}
export type EyeLevelFrameLoopOptions = {
  map: FrameLoopMap
  scheduler: FrameScheduler
  /** The status the camera stands in: the loop keeps running until it is `'ready'`. */
  status: () => EyeLevelStatus | null
  /**
   * Draws one frame: typically `controller.tick(frame.time, options)`. Return true to keep running regardless of the
   * awake window (playing, a key held).
   */
  frame: (frame: EyeLevelFrame) => boolean
  awakeMs?: number
  now?: () => number
}
export type EyeLevelFrameLoop = {
  /** Keeps the loop running for `awakeMs` from now, starting a frame if it slept. */
  wake(): void
  dispose(): void
}

export function startEyeLevelFrameLoop({
  map,
  scheduler,
  status,
  frame: draw,
  awakeMs = EYE_LEVEL_AWAKE_MS,
  now = () => performance.now(),
}: EyeLevelFrameLoopOptions): EyeLevelFrameLoop {
  let handle = 0,
    disposed = false,
    previousFrame = 0
  const startedAt = now()
  let awakeUntil = startedAt + awakeMs
  const render = (time: number) => {
    handle = 0
    if (disposed) return
    const gapMs = previousFrame ? time - previousFrame : null
    // Up to the controller's own stall limit, so a slow frame rate does not slow the walker down.
    const dt = gapMs === null ? 0 : Math.min(0.5, gapMs / 1000)
    previousFrame = time
    const keep = draw({ time, dt, gapMs, startedAt })
    if (disposed) return
    if (keep || status() !== 'ready' || time < awakeUntil) handle = scheduler.requestAnimationFrame(render)
  }
  const wake = () => {
    awakeUntil = now() + awakeMs
    if (handle || disposed) return
    // A sleep is not a slow frame, and a walker does not leap the time it slept.
    previousFrame = 0
    handle = scheduler.requestAnimationFrame(render)
  }
  map.on('data', wake)
  map.on('resize', wake)
  handle = scheduler.requestAnimationFrame(render)
  return {
    wake,
    dispose() {
      disposed = true
      if (handle) scheduler.cancelAnimationFrame(handle)
      handle = 0
      map.off('data', wake)
      map.off('resize', wake)
    },
  }
}
