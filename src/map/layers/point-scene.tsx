'use client'

import { useEffect, useId, useImperativeHandle, useMemo, useRef, type Ref } from 'react'
import type { CustomLayerInterface, Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl'
import { useMap } from '../map-context.js'
import { captureMapImage } from '../map-capture.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { mapSize } from '../map-size.js'
import { boxScale, projectPoint, type SceneView } from '../../visualizations/scene/camera.js'
import {
  mapPlace,
  mapView,
  reliefAt,
  toMapCamera,
  toSceneCamera,
  type ToLngLat,
} from '../../visualizations/scene/mapView.js'
import { isDense, scenePainter, type PaintedScene, type SceneRelief } from '../../visualizations/scene/renderer.js'
import type { PointSceneHandle, SceneCamera } from '../../visualizations/scene/types.js'

export interface MapPointSceneProps extends Omit<
  PaintedScene,
  'background' | 'backgroundTop' | 'className' | 'requireZoomModifier' | 'relief'
> {
  /** From the scene's local metres to longitude and latitude. Keep it the same function between renders. */
  toLngLat: ToLngLat
  /**
   * The heights are above the ground, as in a normalized cloud: everything follows the map's terrain. Without it the
   * scene stays level, with its zero on the terrain at its middle. A map without terrain is level either way.
   */
  aboveGround?: boolean
  /** Metres to raise the scene by, such as the depth of sheets drawn under its zero. Defaults to 0. */
  lift?: number
  /**
   * The scene's own camera, as `PointScene` takes it. The map follows each new one, and `onCameraChange` tells what the
   * map shows while it is moved, so the two views can take turns. Without it the map's camera is left alone.
   */
  camera?: SceneCamera
  onCameraChange?: (next: SceneCamera) => void
  /** Told why the scene cannot be drawn, and null when it can again. */
  onError?: (message: string | null) => void
  /** Draw-order slot shared with the other layers; higher draws on top. */
  layerOrder?: number
  ref?: Ref<PointSceneHandle>
}

/** Cells along each side of the ground that a scene stands on. */
const CELLS = 48

/** The map's own terrain under the scene, as it is drawn now, counted from the ground at the scene's middle. */
function groundUnder(map: MapLibreMap, at: readonly [number, number][], middle: number, box: SceneRelief['box']) {
  const heights = Float32Array.from(at, (lngLat) => (map.queryTerrainElevation(lngLat) ?? middle) - middle)
  return { heights, columns: CELLS + 1, rows: CELLS + 1, box } satisfies SceneRelief
}

/**
 * The layers of a `PointScene` at their place on the map: points with their lighting, voxels, lines and triangles, and the
 * same picking. Hills hide the scene and it hides what is behind it. Draw it over the layers that lie on the
 * ground (`layerOrder`). For clouds of many millions of points use `MapPointCloud`.
 */
export function MapPointScene(props: MapPointSceneProps) {
  const { bounds, toLngLat, camera, layerOrder, ref } = props
  const { map, isLoaded } = useMap()
  const id = 'point-scene-' + useId().replace(/:/g, '')
  const key = bounds.join()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the box by its numbers
  const place = useMemo(() => mapPlace(bounds, toLngLat), [key, toLngLat])
  const cells = useMemo(() => {
    const [west, south, , east, north] = key.split(',').map(Number)
    const at = Array.from({ length: (CELLS + 1) ** 2 }, (_, i) =>
      toLngLat(
        west + ((i % (CELLS + 1)) / CELLS) * (east - west),
        south + (Math.floor(i / (CELLS + 1)) / CELLS) * (north - south),
      ),
    )
    return { at, box: [west, south, east, north] as const }
  }, [key, toLngLat])
  const now = useRef({ props, place, cells })
  const relief = useRef<SceneRelief | undefined>(undefined)
  const view = useRef<SceneView | null>(null)
  /** The camera the map shows already, so that hearing it back does not move the map. */
  const shown = useRef<SceneCamera | null>(null)
  /** The box that camera was fitted to. A scene that grows or shrinks is fitted again, as on its own canvas. */
  const fitted = useRef<typeof place | null>(null)
  const driving = useRef(false)
  const retry = useRef(() => {})
  useEffect(() => {
    now.current = { props, place, cells }
    retry.current()
    map?.triggerRepaint()
  })

  useEffect(() => {
    if (!map || !isLoaded) return
    let painter: ReturnType<typeof scenePainter> | null = null
    /** Nothing is drawn after an error until something about the scene changes. */
    let failed = false
    let settle = 0
    let moving = false
    /** The cells that the ground was last read for. Cleared when the terrain has changed. */
    let read: unknown = null
    const picks: { x: number; y: number; touch: boolean }[] = []
    retry.current = () => {
      failed = false
    }
    let reported: string | null = null
    const tell = (message: string | null) => {
      if (message === reported) return
      reported = message
      queueMicrotask(() => now.current.props.onError?.(message))
    }
    const layer: CustomLayerInterface = {
      id,
      type: 'custom',
      renderingMode: '3d',
      render(context, { defaultProjectionData: data, fov }) {
        if (failed) return
        const gl = context as WebGL2RenderingContext
        const { props, place, cells } = now.current
        const { width, height } = mapSize(map)
        if (!width || !height || gl.isContextLost()) return
        try {
          const ground = map.queryTerrainElevation(place.lngLat)
          if (ground === null || !props.aboveGround) {
            relief.current = undefined
            read = null
          } else if (read !== cells) {
            relief.current = groundUnder(map, cells.at, ground, cells.box)
            read = cells
          }
          view.current = mapView(props, place, {
            // Close to the ground a globe is as good as flat.
            matrix: data.projectionTransition > 0 ? data.fallbackMatrix : data.mainMatrix,
            width,
            height,
            fov,
            base: (ground ?? 0) + (props.lift ?? 0),
            depthRange: gl.getParameter(gl.DEPTH_RANGE) as [number, number],
          })
          const scene = { ...props, relief: relief.current }
          painter ??= scenePainter(gl, true)
          painter.render(scene, view.current, moving && !!props.gesturePreview && isDense(props))
          for (const { x, y, touch } of picks.splice(0)) {
            const hit = painter.pick(scene, view.current, x, y, touch)
            queueMicrotask(() => now.current.props.onPick?.(hit))
          }
          tell(null)
        } catch (error) {
          failed = true
          picks.length = 0
          tell(error instanceof Error ? error.message : 'Unable to draw the scene on the map.')
        }
      },
      onRemove() {
        painter?.release()
        painter = null
        view.current = null
      },
    }
    const click = ({ point, originalEvent }: MapMouseEvent) => {
      if (!now.current.props.onPick) return
      const touch = (originalEvent as Partial<PointerEvent>).pointerType === 'touch'
      picks.push({ x: point.x, y: point.y, touch })
      map.triggerRepaint()
    }
    // What a canvas of its own does with Enter: inspect what is in the middle.
    const canvas = map.getCanvas()
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || !now.current.props.onPick) return
      const { width, height } = mapSize(map)
      picks.push({ x: width / 2, y: height / 2, touch: false })
      map.triggerRepaint()
      event.preventDefault()
    }
    canvas.addEventListener('keydown', key)
    const start = () => {
      if (driving.current) return
      window.clearTimeout(settle)
      moving = true
    }
    const end = () => {
      window.clearTimeout(settle)
      settle = window.setTimeout(() => {
        moving = false
        map.triggerRepaint()
      }, 180)
    }
    const move = () => {
      const { props, place } = now.current
      if (driving.current || !props.onCameraChange) return
      const size = mapSize(map)
      if (!size.width || !size.height) return
      const at = map.project(place.lngLat)
      shown.current = toSceneCamera(
        {
          zoom: map.getZoom(),
          bearing: map.getBearing(),
          pitch: map.getPitch(),
          offset: [at.x - size.width / 2, at.y - size.height / 2],
        },
        props,
        place,
        size,
      )
      props.onCameraChange(shown.current)
    }
    // The terrain sharpens tile by tile, and changes its level with the zoom.
    const changed = (event: { sourceId?: string }) => {
      if (event.sourceId !== map.getTerrain()?.source) return
      read = null
      map.triggerRepaint()
    }
    const settled = () => {
      read = null
    }
    map.addLayer(layer)
    map.on('sourcedata', changed)
    map.on('zoomend', settled)
    map.on('terrain', settled)
    map.on('click', click)
    map.on('movestart', start)
    map.on('moveend', end)
    map.on('move', move)
    const unregister = registerMapLayerOrder(map, [id], layerOrder)
    return () => {
      window.clearTimeout(settle)
      retry.current = () => {}
      canvas.removeEventListener('keydown', key)
      map.off('sourcedata', changed)
      map.off('zoomend', settled)
      map.off('terrain', settled)
      map.off('click', click)
      map.off('movestart', start)
      map.off('moveend', end)
      map.off('move', move)
      unregister()
      try {
        if (map.getStyle() && map.getLayer(id)) map.removeLayer(id)
      } catch {
        // The map was removed first.
      }
    }
  }, [map, isLoaded, id, layerOrder])

  // Loading a new style does not change what the map shows, so this does not wait for one.
  useEffect(() => {
    if (!map || !camera || (camera === shown.current && place === fitted.current)) return
    const show = () => {
      const size = mapSize(map)
      if (!size.width || !size.height) return false
      shown.current = camera
      fitted.current = place
      driving.current = true
      map.easeTo({ ...toMapCamera(camera, now.current.props, place, size, map.getMaxPitch()), duration: 0 })
      driving.current = false
      return true
    }
    if (show()) return
    const resized = () => {
      if (show()) map.off('resize', resized)
    }
    map.on('resize', resized)
    return () => {
      map.off('resize', resized)
    }
  }, [map, camera, place])

  useImperativeHandle(
    ref,
    () => ({
      capture: () => (map ? captureMapImage(map) : Promise.reject(Error('The map is not ready.'))),
      project([x, y, z], beyond) {
        const lift = relief.current ? reliefAt(relief.current, x, y) : 0
        return view.current && projectPoint(view.current, [x, y, z + lift], beyond)
      },
      scaleOf([west, south, low, east, north, high]) {
        const lift = relief.current ? reliefAt(relief.current, (west + east) / 2, (south + north) / 2) : 0
        return view.current && boxScale(view.current, [west, south, low + lift, east, north, high + lift])
      },
    }),
    [map],
  )
  return null
}
