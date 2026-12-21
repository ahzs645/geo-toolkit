import { useRef, useState, type ReactNode, type PointerEvent } from 'react'
import { useMap } from './map-context.js'
import { MapMarker, MarkerContent } from './map-markers.js'

export type MapTimeDragProps = {
  origin: [number, number]
  /** Committed duration in minutes. Null clears the time filter. */
  minutes: number | null
  maxMinutes?: number
  /** Pointer travel in CSS pixels to reach the maximum. */
  distance?: number
  label: string
  /** Null ends the preview (including cancellation). */
  onPreview: (minutes: number | null) => void
  onCommit: (minutes: number) => void
  children: ReactNode
  renderLabel?: (minutes: number) => ReactNode
}

/** Radial time slider pinned to a map location. The map and the start point
 * stay still during a gesture. A host can reframe the search on commit. */
export function MapTimeDrag({
  origin,
  minutes,
  maxMinutes = 60,
  distance,
  label,
  onPreview,
  onCommit,
  children,
  renderLabel = (value) => `${value} min`,
}: MapTimeDragProps) {
  const { map } = useMap()
  const drag = useRef<{ id: number; x: number; y: number; range: number; value: number | null } | null>(null)
  const [tip, setTip] = useState<{ x: number; y: number; value: number } | null>(null)
  const clamp = (value: number) => Math.min(maxMinutes, Math.max(1, value))

  function move(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || start.id !== event.pointerId) return
    const x = event.clientX - start.x,
      y = event.clientY - start.y
    const travel = Math.hypot(x, y)
    if (start.value === null && travel < 5) return
    // Leave more room for short walks near the origin.
    const value = clamp(Math.round(maxMinutes * (travel / start.range) ** 1.6))
    if (start.value !== value) onPreview(value)
    start.value = value
    const bounds = map!.getContainer().getBoundingClientRect()
    setTip({
      x: Math.max(bounds.left + 54, Math.min(event.clientX, bounds.right - 54)) - start.x,
      y: (event.clientY < bounds.top + 64 ? event.clientY + 44 : event.clientY - 44) - start.y,
      value,
    })
  }

  function end(id: number, commit: boolean) {
    const start = drag.current
    if (!start || id !== start.id) return
    drag.current = null
    setTip(null)
    if (start.value !== null) {
      onPreview(null)
      if (commit) onCommit(start.value)
    }
  }

  return (
    <MapMarker longitude={origin[0]} latitude={origin[1]}>
      <MarkerContent>
        <div
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={minutes === null ? 0 : 1}
          aria-valuemax={maxMinutes}
          aria-valuenow={tip?.value ?? minutes ?? 0}
          aria-valuetext={tip || minutes !== null ? `${tip?.value ?? minutes} min` : 'No time limit'}
          style={{
            display: 'grid',
            placeItems: 'center',
            width: 48,
            height: 48,
            cursor: tip ? 'grabbing' : 'grab',
            touchAction: 'none',
            userSelect: 'none',
          }}
          // MapLibre listens for the compatibility mouse and touch events too.
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => {
            if (!map || drag.current || !e.isPrimary || e.button !== 0) return
            e.stopPropagation()
            map.stop()
            e.currentTarget.setPointerCapture(e.pointerId)
            const { width, height } = map.getContainer().getBoundingClientRect()
            const range = distance ?? Math.min(300, width * 0.42, height * 0.4)
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, range, value: null }
          }}
          onPointerMove={move}
          onPointerUp={(e) => {
            move(e)
            end(e.pointerId, true)
          }}
          onPointerCancel={(e) => end(e.pointerId, false)}
          onLostPointerCapture={(e) => end(e.pointerId, false)}
          onKeyDown={(e) => {
            if (drag.current) {
              if (e.key === 'Escape') end(drag.current.id, false)
              return
            }
            const value = minutes ?? 0
            const keys: Record<string, number> = {
              Home: 1,
              End: maxMinutes,
              PageUp: value + 5,
              PageDown: value - 5,
              ArrowUp: value + 1,
              ArrowRight: value + 1,
              ArrowDown: value - 1,
              ArrowLeft: value - 1,
            }
            if (!Object.prototype.hasOwnProperty.call(keys, e.key)) return
            e.preventDefault()
            e.stopPropagation()
            onCommit(clamp(keys[e.key]))
          }}
        >
          {children}
          {tip && (
            <span
              aria-hidden
              style={{
                pointerEvents: 'none',
                position: 'absolute',
                whiteSpace: 'nowrap',
                transform: `translate(${tip.x}px,${tip.y}px)`,
              }}
            >
              {renderLabel(tip.value)}
            </span>
          )}
        </div>
      </MarkerContent>
    </MapMarker>
  )
}
