import { useLayoutEffect, useRef } from 'react'
import { useMap } from '../map-context.js'
import type { DrawingPoint, DrawingView, PlanarCoordinates } from './coordinates.js'

export interface DrawingFrame {
  context: CanvasRenderingContext2D
  view: DrawingView
  pixelRatio: number
  project: (point: DrawingPoint) => DrawingPoint
  unproject: (pixel: DrawingPoint) => DrawingPoint
  time: number
}
export interface MapDrawingLayerProps {
  coordinates: PlanarCoordinates
  position?: 'above' | 'below'
  className?: string
  maxPixelRatio?: number
  /** Return true to request another animation frame. Coordinates are CSS pixels. */
  draw: (frame: DrawingFrame) => void | boolean
  onFirstPaint?: () => void
  /** Optional subscription to external animation or data invalidations. */
  subscribe?: (redraw: () => void) => () => void
}

/** A transparent, viewport-sized sheet adjacent to the map's WebGL canvas. */
export function MapDrawingLayer({
  coordinates,
  position = 'above',
  className = '',
  maxPixelRatio = 2,
  draw,
  onFirstPaint,
  subscribe,
}: MapDrawingLayerProps) {
  const { map, isLoaded } = useMap()
  const first = useRef(onFirstPaint)
  useLayoutEffect(() => {
    first.current = onFirstPaint
  }, [onFirstPaint])
  const callback = useRef(draw)
  const refresh = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    callback.current = draw
    refresh.current?.()
  }, [draw])
  useLayoutEffect(() => {
    if (!map || !isLoaded) return
    const gl = map.getCanvas()
    // MapLibre projects into the container. Its WebGL canvas can differ
    // by several CSS pixels when the backing buffer uses a low pixel ratio.
    const container = map.getContainer()
    const canvas = document.createElement('canvas')
    canvas.className = className
    canvas.setAttribute('aria-hidden', 'true')
    Object.assign(canvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
    })
    const context = canvas.getContext('2d')
    if (!context) throw new Error('A 2D canvas is required')
    if (position === 'below') gl.before(canvas)
    else gl.after(canvas)
    let raf = 0,
      painted = false,
      disposed = false
    const project = (point: DrawingPoint): DrawingPoint => {
      const { x, y } = map.project(coordinates.toLngLat(point))
      return [x, y]
    }
    const unproject = (pixel: DrawingPoint) => {
      const { lng, lat } = map.unproject(pixel)
      return coordinates.fromLngLat(lng, lat)
    }
    function paint() {
      const width = container.clientWidth,
        height = container.clientHeight
      if (disposed || !width || !height || !map || !context) return
      const pixelRatio = Math.min(window.devicePixelRatio || 1, Math.max(1, maxPixelRatio))
      const w = Math.round(width * pixelRatio),
        h = Math.round(height * pixelRatio)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const { lng, lat } = map.getCenter()
      const view = { at: coordinates.fromLngLat(lng, lat), scale: coordinates.scale(map.getZoom()), width, height }
      context.save()
      try {
        context.setTransform(w / width, 0, 0, h / height, 0, 0)
        context.clearRect(0, 0, width, height)
        context.beginPath()
        if (callback.current({ context, view, project, unproject, pixelRatio, time: performance.now() }) && !raf)
          raf = requestAnimationFrame(() => {
            raf = 0
            paint()
          })
      } finally {
        context.restore()
      }
      if (!painted) {
        painted = true
        first.current?.()
      }
    }
    refresh.current = paint
    map.on('move', paint)
    map.on('resize', paint)
    window.addEventListener('resize', paint)
    const release = subscribe?.(paint)
    paint()
    return () => {
      disposed = true
      release?.()
      refresh.current = null
      cancelAnimationFrame(raf)
      map.off('move', paint)
      map.off('resize', paint)
      window.removeEventListener('resize', paint)
      canvas.remove()
    }
  }, [map, isLoaded, coordinates, className, position, maxPixelRatio, subscribe])
  return null
}
