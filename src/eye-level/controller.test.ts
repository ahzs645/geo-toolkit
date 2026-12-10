import { describe, expect, it } from 'vitest'

import type { ElevationSource } from '../terrain/terrain.js'
import { EyeLevelController, type EyeLevelMap, type EyeLevelOptions, type EyeLevelPose } from './controller.js'
import { MAX_WALK_METERS, pathFromCoordinates, walkStep } from './geometry.js'

/** A structural map that records where the camera was put. */
function fakeMap() {
  const placed: Array<{ lng: number; lat: number; altitude: number; bearing: number }> = []
  const gesture = { isEnabled: () => true, disable: () => undefined, enable: () => undefined }
  const map: EyeLevelMap = {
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
    calculateCameraOptionsFromCameraLngLatAltRotation: (point, altitude, bearing, pitch, roll) => {
      placed.push({ lng: point.lng, lat: point.lat, altitude, bearing })
      return { center: [point.lng, point.lat], zoom: 16, bearing, pitch, roll, elevation: altitude }
    },
    jumpTo: () => undefined,
    stop: () => undefined,
    dragPan: gesture,
  }
  return { map, placed }
}

const ROAD = pathFromCoordinates([
  [-122.7, 54.5],
  [-122.7, 54.51],
])
/** Flat ground at 600 m, loaded only west of -122.69. */
const GROUND: ElevationSource = { elevationAt: (lng) => (lng < -122.69 ? 600 : NaN) }

function options(extra: Partial<EyeLevelOptions> = {}): EyeLevelOptions & { poses: EyeLevelPose[] } {
  const poses: EyeLevelPose[] = []
  return {
    playing: false,
    speedMetersPerSecond: 10,
    eyeHeightMeters: 1.6,
    lookAt: null,
    spotBearing: 0,
    yaw: 0,
    tilt: 0,
    onPosition: (pose) => poses.push(pose),
    poses,
    ...extra,
  }
}

describe('walking off the line', () => {
  it('stands the eye at the offset, on the same ground', () => {
    const { map, placed } = fakeMap()
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    const o = options({ walk: { east: 200, north: 0 } })
    controller.tick(0, o)
    const last = placed[placed.length - 1]
    expect(last.lng).toBeGreaterThan(-122.7)
    expect(last.altitude).toBeCloseTo(601.6, 5)
    expect(o.poses[0].offRoadMeters).toBeCloseTo(200, 5)
  })

  it('refuses ground that is not loaded', () => {
    const { map } = fakeMap()
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    expect(controller.canStand({ east: 200, north: 0 })).toBe(true)
    // About 1.3 km east is past -122.69, where the mosaic has no ground.
    expect(controller.canStand({ east: 1300, north: 0 })).toBe(false)
  })

  it('drops the offset while playing', () => {
    const { map, placed } = fakeMap()
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    controller.tick(0, options({ playing: true, walk: { east: 200, north: 0 } }))
    expect(placed[placed.length - 1].lng).toBeCloseTo(-122.7, 9)
  })

  it('steps along the view and across it, and stops at the walking limit', () => {
    const forward = walkStep({ east: 0, north: 0 }, 90, 10, 0)
    expect(forward.east).toBeCloseTo(10, 9)
    expect(forward.north).toBeCloseTo(0, 9)
    const right = walkStep({ east: 0, north: 0 }, 0, 0, 5)
    expect(right.east).toBeCloseTo(5, 9)
    const far = walkStep({ east: 0, north: 0 }, 0, MAX_WALK_METERS * 3, 0)
    expect(Math.hypot(far.east, far.north)).toBeCloseTo(MAX_WALK_METERS, 6)
  })
})

describe('an eye elevation the application gives', () => {
  it('stands the eye there where it gives one, and on the ground + eye height where it gives none', () => {
    const { map, placed } = fakeMap()
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    // Within 20 m of the line's start, as a surveyed eye would be.
    const eyeElevationAt = (point: { lng: number; lat: number }) =>
      Math.abs(point.lng + 122.7) < 0.0003 ? 590.5 : null
    const here = options({ eyeElevationAt })
    controller.tick(0, here)
    expect(placed[placed.length - 1].altitude).toBeCloseTo(590.5, 9)
    expect(here.poses[0]).toMatchObject({
      eyeElevationMeters: 590.5,
      eyeElevationGiven: true,
      groundElevationMeters: 600,
    })
    const away = options({ eyeElevationAt, walk: { east: 200, north: 0 } })
    controller.tick(200, away)
    expect(placed[placed.length - 1].altitude).toBeCloseTo(601.6, 5)
    expect(away.poses[0].eyeElevationGiven).toBeUndefined()
  })
})

describe('resizing the eye-level view', () => {
  it('places the camera again at the same station when the canvas changes size', () => {
    const { map } = fakeMap()
    const canvas = { clientWidth: 600, clientHeight: 400 }
    let jumps = 0
    map.getCanvas = () => canvas
    map.jumpTo = () => {
      jumps++
    }
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    const o = options()
    controller.tick(0, o)
    controller.tick(16, o)
    expect(jumps).toBe(1)
    // Fullscreen: same station, same view, taller canvas.
    canvas.clientWidth = 1280
    canvas.clientHeight = 957
    controller.tick(32, o)
    expect(jumps).toBe(2)
  })

  it('places the camera again when the lens changes the field of view', () => {
    const { map } = fakeMap()
    let fov = 36.87
    let jumps = 0
    map.getVerticalFieldOfView = () => fov
    map.jumpTo = () => {
      jumps++
    }
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    const o = options()
    controller.tick(0, o)
    controller.tick(16, o)
    expect(jumps).toBe(1)
    fov = 26.99
    controller.tick(32, o)
    expect(jumps).toBe(2)
  })
})

describe('a photo viewpoint’s fixed look', () => {
  it('reaches the camera with its roll and a pitch steeper than a road look', () => {
    const { map } = fakeMap()
    const jumps: Array<{ pitch?: number; roll?: number }> = []
    map.jumpTo = (camera) => jumps.push(camera)
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    controller.tick(0, options({ fixedLook: { bearing: 30, pitch: -60, roll: 4 } }))
    const last = jumps[jumps.length - 1]
    expect(last.pitch).toBeCloseTo(30, 9)
    // MapLibre's roll is the photo's, opposite in sign, and always given (never left undefined).
    expect(last.roll).toBe(-4)
  })

  it('places the camera again when only the roll changes', () => {
    const { map, placed } = fakeMap()
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    controller.tick(0, options({ fixedLook: { bearing: 30, pitch: -6, roll: 0 } }))
    const before = placed.length
    controller.tick(16, options({ fixedLook: { bearing: 30, pitch: -6, roll: 2 } }))
    expect(placed.length).toBe(before + 1)
  })

  it('keeps an explicit roll of 0 on a road look', () => {
    const { map } = fakeMap()
    const jumps: Array<{ roll?: number }> = []
    map.jumpTo = (camera) => jumps.push(camera)
    const controller = new EyeLevelController(map, ROAD, [], GROUND)
    controller.start(0)
    controller.tick(0, options())
    expect(jumps[jumps.length - 1].roll).toBe(0)
  })
})
