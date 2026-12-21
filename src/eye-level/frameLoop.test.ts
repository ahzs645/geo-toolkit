import { describe, expect, it } from 'vitest'

import type { ElevationSource } from '../terrain/terrain.js'
import { EyeLevelController, type EyeLevelMap, type EyeLevelOptions } from './controller.js'
import { startEyeLevelFrameLoop, type FrameLoopMap, type FrameScheduler } from './frameLoop.js'
import { pathFromCoordinates } from './geometry.js'

/** Animation frames run by hand, and a clock that follows them. */
function fakeFrames() {
  let next = 1
  const pending = new Map<number, (time: number) => void>()
  const clock = { now: 0 }
  const scheduler: FrameScheduler = {
    requestAnimationFrame: (callback) => {
      pending.set(next, callback)
      return next++
    },
    cancelAnimationFrame: (handle) => void pending.delete(handle),
  }
  /** Runs the frames due at `time`; returns how many ran. */
  const step = (time: number) => {
    clock.now = time
    const due = [...pending.values()]
    pending.clear()
    for (const callback of due) callback(time)
    return due.length
  }
  /** Steps every 16 ms until the loop asks for no frame, up to a limit; returns the time it stopped. */
  const runUntilAsleep = (from: number, limit = 10_000) => {
    let time = from
    while (pending.size && time < from + limit) step((time += 16))
    return time
  }
  return { scheduler, clock, step, runUntilAsleep, pending }
}

function fakeEvents() {
  const listeners = new Map<string, Set<() => void>>()
  const map: FrameLoopMap = {
    on: (type, listener) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener),
    off: (type, listener) => void listeners.get(type)?.delete(listener),
  }
  const emit = (type: string) => listeners.get(type)?.forEach((listener) => listener())
  const count = () => [...listeners.values()].reduce((n, set) => n + set.size, 0)
  return { map, emit, count }
}

describe('the eye-level frame loop', () => {
  it('sleeps once the awake time has passed and the camera is placed', () => {
    const frames = fakeFrames()
    const events = fakeEvents()
    let drawn = 0
    startEyeLevelFrameLoop({
      map: events.map,
      scheduler: frames.scheduler,
      now: () => frames.clock.now,
      status: () => 'ready',
      frame: () => {
        drawn++
        return false
      },
    })
    const stopped = frames.runUntilAsleep(0)
    expect(frames.pending.size).toBe(0)
    // About a second of frames at 16 ms, then nothing.
    expect(stopped).toBeGreaterThanOrEqual(1000)
    expect(stopped).toBeLessThan(1100)
    const before = drawn
    expect(frames.step(stopped + 500)).toBe(0)
    expect(drawn).toBe(before)
  })

  it('keeps running while terrain is loading, and while the frame asks to', () => {
    const frames = fakeFrames()
    const events = fakeEvents()
    let status: 'waiting-for-terrain' | 'ready' = 'waiting-for-terrain'
    let playing = false
    startEyeLevelFrameLoop({
      map: events.map,
      scheduler: frames.scheduler,
      now: () => frames.clock.now,
      status: () => status,
      frame: () => playing,
    })
    for (let t = 16; t < 3000; t += 16) frames.step(t)
    expect(frames.pending.size).toBe(1)
    status = 'ready'
    playing = true
    for (let t = 3000; t < 6000; t += 16) frames.step(t)
    expect(frames.pending.size).toBe(1)
    playing = false
    frames.step(6000)
    expect(frames.pending.size).toBe(0)
  })

  it('wakes on the map’s resize and data, with no leap over the sleep', () => {
    const frames = fakeFrames()
    const events = fakeEvents()
    const seen: Array<{ dt: number; gapMs: number | null }> = []
    startEyeLevelFrameLoop({
      map: events.map,
      scheduler: frames.scheduler,
      now: () => frames.clock.now,
      status: () => 'ready',
      frame: ({ dt, gapMs }) => {
        seen.push({ dt, gapMs })
        return false
      },
    })
    let time = frames.runUntilAsleep(0)
    for (const type of ['resize', 'data']) {
      frames.clock.now = time += 5000
      seen.length = 0
      events.emit(type)
      expect(frames.pending.size).toBe(1)
      time = frames.runUntilAsleep(time)
      expect(seen.length).toBeGreaterThan(50)
      expect(seen[0]).toEqual({ dt: 0, gapMs: null })
      expect(seen[1].gapMs).toBe(16)
    }
  })

  it('stops listening and drawing once disposed', () => {
    const frames = fakeFrames()
    const events = fakeEvents()
    let drawn = 0
    const loop = startEyeLevelFrameLoop({
      map: events.map,
      scheduler: frames.scheduler,
      now: () => frames.clock.now,
      status: () => 'ready',
      frame: () => {
        drawn++
        return true
      },
    })
    frames.step(16)
    loop.dispose()
    expect(events.count()).toBe(0)
    expect(frames.pending.size).toBe(0)
    loop.wake()
    expect(frames.step(32)).toBe(0)
    expect(drawn).toBe(1)
  })

  it('places the camera again when a resize wakes it after a sleep', () => {
    const frames = fakeFrames()
    const events = fakeEvents()
    const canvas = { clientWidth: 600, clientHeight: 400 }
    let jumps = 0
    const gesture = { isEnabled: () => true, disable: () => undefined, enable: () => undefined }
    const map: EyeLevelMap & FrameLoopMap = {
      ...events.map,
      getCenter: () => ({ lng: -122.7, lat: 54.5 }),
      getZoom: () => 10,
      getBearing: () => 0,
      getPitch: () => 0,
      getMaxPitch: () => 85,
      setMaxPitch: () => undefined,
      getCenterClampedToGround: () => true,
      setCenterClampedToGround: () => undefined,
      getTerrain: () => ({}),
      queryTerrainElevation: () => 0,
      getCanvas: () => canvas,
      calculateCameraOptionsFromCameraLngLatAltRotation: (point, altitude, bearing, pitch, roll) => ({
        center: [point.lng, point.lat],
        zoom: 16,
        bearing,
        pitch,
        roll,
        elevation: altitude,
      }),
      jumpTo: () => void jumps++,
      stop: () => undefined,
      dragPan: gesture,
    }
    const ground: ElevationSource = { elevationAt: () => 600 }
    const controller = new EyeLevelController(
      map,
      pathFromCoordinates([
        [-122.7, 54.5],
        [-122.7, 54.51],
      ]),
      [],
      ground,
    )
    controller.start(0)
    const options: EyeLevelOptions = {
      playing: false,
      speedMetersPerSecond: 10,
      eyeHeightMeters: 1.6,
      lookAt: null,
      spotBearing: 0,
      yaw: 0,
      tilt: 0,
      onPosition: () => undefined,
    }
    startEyeLevelFrameLoop({
      map,
      scheduler: frames.scheduler,
      now: () => frames.clock.now,
      status: () => controller.currentStatus,
      frame: ({ time }) => {
        controller.tick(time, options)
        return false
      },
    })
    let time = frames.runUntilAsleep(0)
    expect(jumps).toBe(1)
    // Fullscreen while asleep: MapLibre keeps zoom and centre, so the camera must be placed again.
    canvas.clientWidth = 1280
    canvas.clientHeight = 957
    frames.clock.now = time += 2000
    events.emit('resize')
    time = frames.runUntilAsleep(time)
    expect(jumps).toBe(2)
    expect(frames.pending.size).toBe(0)
  })
})
