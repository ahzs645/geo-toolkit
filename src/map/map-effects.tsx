import { useEffect, useRef } from 'react'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { useMap } from './map-context.js'
import { useMediaQuery } from '../workspace/useMediaQuery.js'

export type ScreenPoint = readonly [x: number, y: number]

export interface MapEffectFrame {
  context: CanvasRenderingContext2D
  /** CSS pixels. */
  width: number
  height: number
  /** Seconds since the layer mounted; frozen when the viewer asks for reduced motion. */
  time: number
  /** Screen position of a point on the terrain, or null where it is behind the camera or far off screen. */
  project: (lng: number, lat: number) => ScreenPoint | null
  map: MapLibreMap
}

export type MapEffect = (frame: MapEffectFrame) => void

export interface MapEffectsProps {
  /** Drawn in order each frame. Keep the array stable between renders where you can. */
  effects: readonly MapEffect[]
  /** Stops the clock but keeps drawing with the camera. */
  paused?: boolean
  /** Most frames a second while nothing else moves. Default 40. */
  maxFps?: number
  className?: string
}

/**
 * One canvas over the map for things that move on their own: marching dashes, range rings, wind, smoke, a vehicle on
 * its route. It redraws with the map's own frames, so what it draws stays put as the camera moves, and on a slower clock
 * when the map is still. It never takes the pointer. With reduced motion the clock stands still.
 */
export function MapEffects({ effects, paused = false, maxFps = 40, className }: MapEffectsProps) {
  const { map, isLoaded } = useMap()
  const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
  const effectsRef = useRef(effects)
  const redraw = useRef<(() => void) | null>(null)
  const clock = useRef(0)
  const still = paused || reduced

  useEffect(() => {
    effectsRef.current = effects
    redraw.current?.()
  }, [effects])

  useEffect(() => {
    if (!map || !isLoaded) return
    // Straight after the map's own canvas, so markers and popups stay above what is drawn.
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) return
    canvas.setAttribute('aria-hidden', 'true')
    canvas.className = className ?? ''
    canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none'
    map.getCanvas().after(canvas)
    let last = performance.now()
    let frame = 0
    let live = true

    const draw = () => {
      if (!live) return
      const now = performance.now()
      // A tab coming back must not jump the clock by the time it was hidden.
      if (!still) clock.current += Math.min(0.1, (now - last) / 1000)
      last = now
      const container = map.getContainer()
      const [width, height] = [container.clientWidth, container.clientHeight]
      const ratio = Math.min(2, window.devicePixelRatio || 1)
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio)
        canvas.height = Math.round(height * ratio)
        canvas.style.width = `${width}px`
        canvas.style.height = `${height}px`
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)
      const project = (lng: number, lat: number): ScreenPoint | null => {
        const { x, y } = map.project([lng, lat])
        const seen = Number.isFinite(x) && x > -width * 2 && x < width * 3 && y > -height * 2 && y < height * 3
        return seen ? [x, y] : null
      }
      for (const effect of effectsRef.current) {
        context.save()
        effect({ context, width, height, time: clock.current, project, map })
        context.restore()
      }
    }
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      // While the camera moves the map's own render event draws.
      if (still || map.isMoving() || document.hidden || now - last < 1000 / maxFps) return
      if (effectsRef.current.length) draw()
    }
    redraw.current = draw
    map.on('render', draw)
    frame = requestAnimationFrame(tick)
    draw()
    return () => {
      live = false
      redraw.current = null
      cancelAnimationFrame(frame)
      map.off('render', draw)
      canvas.remove()
    }
  }, [map, isLoaded, still, maxFps, className])

  return null
}
