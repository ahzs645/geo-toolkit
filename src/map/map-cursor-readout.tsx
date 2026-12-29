'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { MapMouseEvent, Map as MapLibreMap } from 'maplibre-gl'
import { cn } from '../utils.js'
import { useMap } from './map-context.js'
import { attachPointerDismiss } from './map-pointer.js'
import { mapSize } from './map-size.js'

export interface MapCursorPlace {
  lng: number
  lat: number
  /** CSS pixels from the map's top left. */
  point: { x: number; y: number }
  map: MapLibreMap
}

export interface MapCursorReadoutProps {
  /**
   * What the map says at the pointer: text, or null for nothing to say. It may ask a server, in which
   * case the last answer stays up until the new one comes and `signal` ends a question the pointer has
   * left behind. Changing it reads the same place again. A failed question says nothing.
   */
  read: (place: MapCursorPlace, signal: AbortSignal) => ReactNode | Promise<ReactNode>
  /** Milliseconds the pointer rests before `read` is asked. Use about 120 when it asks a server. Default 0. */
  delayMs?: number
  disabled?: boolean
  className?: string
}

/**
 * A small pill beside the pointer saying what is under it: a road's name, a temperature, a class. On a
 * touch screen a tap places it. It takes no clicks and is not announced: say the same somewhere a
 * keyboard can reach.
 */
export function MapCursorReadout({ read, delayMs = 0, disabled = false, className }: MapCursorReadoutProps) {
  const { map, isLoaded } = useMap()
  const [said, setSaid] = useState<{ text: ReactNode; x: number; y: number } | null>(null)
  const pill = useRef<HTMLDivElement>(null)
  const last = useRef<MapCursorPlace | null>(null)

  useEffect(() => {
    if (!map || !isLoaded || disabled) return
    let question: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const drop = () => {
      clearTimeout(timer)
      question?.abort()
    }
    const ask = (place: MapCursorPlace) => {
      drop()
      timer = setTimeout(async () => {
        const mine = (question = new AbortController())
        let answer: ReactNode = null
        try {
          answer = await read(place, mine.signal)
        } catch {
          // Nothing to say: the pointer has moved on, or the server did not answer.
        }
        if (mine.signal.aborted) return
        // Where the pointer is now, which is past where it was when asked.
        setSaid(answer == null || answer === '' ? null : { text: answer, ...(last.current ?? place).point })
      }, delayMs)
    }
    const move = (event: MapMouseEvent) => {
      const { x, y } = event.point
      last.current = { ...event.lngLat.wrap(), point: { x, y }, map }
      // Moved here, not through React: the pill keeps up with the pointer whatever `read` takes.
      if (pill.current) pill.current.style.transform = pillPlace(x, y, map)
      ask(last.current)
    }
    const dismiss = () => {
      drop()
      last.current = null
      setSaid(null)
    }
    map.on('mousemove', move)
    map.on('click', move)
    const release = attachPointerDismiss(map, dismiss)
    if (last.current) ask(last.current)
    return () => {
      drop()
      map.off('mousemove', move)
      map.off('click', move)
      release()
    }
  }, [map, isLoaded, read, delayMs, disabled])

  if (!map || disabled || !said) return null
  return createPortal(
    <div
      ref={pill}
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute left-0 top-0 z-10 w-max max-w-64 rounded-full border border-border bg-popover px-2.5 py-1 text-xs font-medium text-popover-foreground shadow-md',
        className,
      )}
      style={{ transform: pillPlace(said.x, said.y, map) }}
    >
      {said.text}
    </div>,
    map.getContainer(),
  )
}

/** Below and right of the pointer, turned to its other side near the map's right or bottom edge. */
function pillPlace(x: number, y: number, map: MapLibreMap): string {
  const { width, height } = mapSize(map)
  const left = x > width - 200
  const up = y > height - 60
  return `translate(${x + (left ? -14 : 14)}px, ${y + (up ? -14 : 16)}px) translate(${left ? '-100%' : '0'}, ${up ? '-100%' : '0'})`
}
