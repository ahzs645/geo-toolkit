'use client'

import type * as MapLibreGL from 'maplibre-gl'
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'

import { useMap } from '../../map/map-context.js'
import type { ElevationSource } from '../../terrain/terrain.js'
import { EyeLevelController, type EyeLevelMap, type EyeLevelOptions } from '../controller.js'
import { startEyeLevelFrameLoop, type EyeLevelFrame, type EyeLevelFrameLoop } from '../frameLoop.js'
import { pathFromCoordinates, type PathStation, type PathVertex } from '../geometry.js'
import { EyeLevelTerrain, type EyeLevelTerrainProps } from './terrain.js'

export type EyeLevelCameraFrame<C extends EyeLevelController> = EyeLevelFrame & {
  controller: C
  /** The window the map is in: its frames, and whether it is hidden, are that window's, never the page's. */
  view: Window
}
export type UseEyeLevelCameraOptions<C extends EyeLevelController = EyeLevelController> = {
  /** The eye-level map, once loaded; null before. */
  map: MapLibreGL.Map | null
  /** The camera holds the map only while active; going inactive gives the map back as it was. */
  active?: boolean
  path: PathVertex[]
  stations?: PathStation[]
  /**
   * Where the ground is read: a decoded elevation source (recommended), undefined for the map's own terrain, or null
   * for none (the camera waits).
   */
  elevation?: ElevationSource | null
  /** Where along the line the camera starts, metres; read when the camera starts. */
  startDistance?: number
  /** Builds the controller, for an application's subclass; read when the camera starts. */
  createController?: (
    map: EyeLevelMap,
    path: PathVertex[],
    stations: PathStation[],
    elevation?: ElevationSource | null,
  ) => C
  /**
   * Draws one frame, typically `controller.tick(frame.time, options)`, always the latest one passed. Return true to
   * keep the loop running (playing, a key held); it sleeps `awakeMs` after the last wake otherwise.
   */
  frame: (frame: EyeLevelCameraFrame<C>) => boolean
  awakeMs?: number
}
export type EyeLevelCameraHandle<C extends EyeLevelController = EyeLevelController> = {
  /** The running controller, null while inactive: `controllerRef.current?.seek(metres)`. */
  readonly controllerRef: { readonly current: C | null }
  /** Wakes the frame loop. Call it on anything that moves the camera besides the map's `data` and `resize`. Stable. */
  wake: () => void
}

/**
 * Stands an eye-level camera on a line over terrain while `active`, and runs its frame loop (`startEyeLevelFrameLoop`):
 * the camera takes over the map when it starts and gives it back as it was when it stops. The application's controls
 * (keys, pointer look, walking) stay the application's: they read `controllerRef` and call `wake`.
 */
export function useEyeLevelCamera<C extends EyeLevelController = EyeLevelController>({
  map,
  active = true,
  path,
  stations,
  elevation,
  startDistance = 0,
  createController,
  frame,
  awakeMs,
}: UseEyeLevelCameraOptions<C>): EyeLevelCameraHandle<C> {
  const controllerRef = useRef<C | null>(null)
  const loopRef = useRef<EyeLevelFrameLoop | null>(null)
  // The frame reads the latest callbacks without the camera being torn down and rebuilt, which would restart it.
  const latest = useRef({ frame, createController, startDistance })
  useEffect(() => {
    latest.current = { frame, createController, startDistance }
  })
  const wake = useCallback(() => loopRef.current?.wake(), [])
  const stationList = useMemo(() => stations ?? [], [stations])
  useEffect(() => {
    if (!active || !map || !path.length) return
    const eyeMap = map as unknown as EyeLevelMap
    const create = latest.current.createController
    const controller = create
      ? create(eyeMap, path, stationList, elevation)
      : (new EyeLevelController(eyeMap, path, stationList, elevation) as C)
    controllerRef.current = controller
    controller.start(latest.current.startDistance)
    const view = map.getContainer().ownerDocument.defaultView ?? window
    loopRef.current = startEyeLevelFrameLoop({
      map,
      scheduler: view,
      status: () => controller.currentStatus,
      frame: (step) => latest.current.frame({ ...step, controller, view }),
      awakeMs,
    })
    return () => {
      loopRef.current?.dispose()
      loopRef.current = null
      controller.stop()
      controllerRef.current = null
    }
  }, [active, map, path, stationList, elevation, awakeMs])
  return { controllerRef, wake }
}

export type EyeLevelCameraProps = Partial<Omit<EyeLevelOptions, 'onPosition'>> &
  Pick<Partial<EyeLevelOptions>, 'onPosition'> & {
    /** The line the camera stands on, longitude and latitude; one point stands it still. */
    coordinates: ReadonlyArray<readonly [number, number]>
    stations?: PathStation[]
    elevation?: ElevationSource | null
    active?: boolean
    /** Where the camera stands, metres along the line: read at start, and again each time `seekKey` changes. */
    startDistance?: number
    seekKey?: unknown
    /** Elevation tiles: given, the component also mounts `EyeLevelTerrain` with them. */
    dem?: EyeLevelTerrainProps['dem']
    children?: ReactNode
  }

/**
 * An eye-level camera for the map it is mounted in (`useEyeLevelCamera` on the map's context), with the options of
 * `EyeLevelController.tick` as props. It wakes on every render, so a changed prop moves the camera. Optional `dem`
 * mounts the terrain too. It draws nothing of its own.
 */
export function EyeLevelCamera({
  coordinates,
  stations,
  elevation,
  active = true,
  startDistance = 0,
  seekKey,
  dem,
  children,
  playing = false,
  speedMetersPerSecond = 10,
  eyeHeightMeters = 1.6,
  lookAt = null,
  spotBearing = 0,
  yaw = 0,
  tilt = 0,
  onPosition,
  ...rest
}: EyeLevelCameraProps) {
  const { map, isLoaded } = useMap()
  const key = coordinates.map((point) => point.join(',')).join(';')
  // Keyed by value, so a new array with the same points keeps the camera standing.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const path = useMemo(() => pathFromCoordinates(coordinates), [key])
  const options: EyeLevelOptions = {
    ...rest,
    playing,
    speedMetersPerSecond,
    eyeHeightMeters,
    lookAt,
    spotBearing,
    yaw,
    tilt,
    onPosition: onPosition ?? (() => undefined),
  }
  const { controllerRef, wake } = useEyeLevelCamera({
    map: isLoaded ? map : null,
    active,
    path,
    stations,
    elevation,
    startDistance,
    frame: ({ time, controller }) => {
      controller.tick(time, options)
      return options.playing
    },
  })
  const seekTo = useRef(startDistance)
  const firstSeek = useRef(true)
  useEffect(() => {
    seekTo.current = startDistance
    wake()
  })
  useEffect(() => {
    if (firstSeek.current) {
      firstSeek.current = false
      return
    }
    controllerRef.current?.seek(seekTo.current)
  }, [seekKey, controllerRef])
  return (
    <>
      {dem && active ? <EyeLevelTerrain dem={dem} /> : null}
      {children}
    </>
  )
}
