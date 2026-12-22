import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import type * as MapLibreGL from 'maplibre-gl'
import { useElementSize } from '../ui/use-element-size.js'
import { cn } from '../utils.js'
import { Map as LensMap } from './map.js'
import { useMap } from './map-context.js'
import {
  dialAngle,
  LENS_MIN_DIAMETER,
  lensArea,
  lensMaxDiameter,
  placeLens,
  type LensInsets,
  type LensPlace,
} from './map-lens-place.js'

export { LENS_MAX_DIAMETER, LENS_MIN_DIAMETER, placeLens, type LensPlace } from './map-lens-place.js'

/** No background layer, so the map underneath shows wherever the lens draws nothing. */
const CLEAR_STYLE: MapLibreGL.StyleSpecification = { version: 8, sources: {}, layers: [] }
const CLEAR_STYLES = { light: CLEAR_STYLE, dark: CLEAR_STYLE }

export interface MapLensDial {
  /** Clockwise from north. */
  degrees: number
  label: string
  icon: ReactNode
  /** Follows the drag; `done` on the last. */
  onChange: (degrees: number, done: boolean) => void
}

export interface MapLensProps {
  /** The lens' own layers: they render inside its map (`useMap` gives the lens' map there). */
  children: ReactNode
  /** Where the circle is, as shares of the map, and its width in pixels. Null for the middle. */
  place: LensPlace | null
  /** Follows a drag, `done` on the last: keep `done` places only where storing is not cheap. */
  onPlaceChange: (place: LensPlace, done: boolean) => void
  /** The ground in the circle, whenever the lens or the map comes to rest. */
  onView?: (view: LensView) => void
  /** A knob on the rim for an angle, such as the light's direction. */
  dial?: MapLensDial
  label?: string
  className?: string
}

export interface LensView {
  center: { lng: number; lat: number }
  bounds: { west: number; south: number; east: number; north: number }
  zoom: number
}

/**
 * A round window onto another map of the same ground: render it inside a `<Map>`. Drag the rim or
 * the grip to move it, the corner knob to resize it; the map under it pans and zooms as usual, and
 * the lens follows in the same frame. Its map is only as large as the circle, so it asks for the
 * tiles in the circle and no others. The map under it is held flat while the lens is up: a tilted
 * view has no single scale to share.
 *
 * It keeps to the part of the map inside the map's camera padding, so a page that pads its camera
 * for a sheet has the lens, and the ground in it, move clear of the sheet with no more to do.
 */
export function MapLens({ children, place, onPlaceChange, onView, dial, label = 'Lens', className }: MapLensProps) {
  const { map: base } = useMap()
  const host = useRef<HTMLDivElement>(null)
  const box = useElementSize(host)
  const [lens, setLens] = useState<MapLibreGL.Map | null>(null)
  const [bearing, setBearing] = useState(0)
  const [covered, setCovered] = useState<LensInsets | null>(null)
  const area = lensArea(box.width, box.height, covered)
  const circle = placeLens(place, box.width, box.height, covered)
  const latest = useRef({ circle, onView })
  // First of the layout effects, so the ones below read this render's circle.
  useLayoutEffect(() => {
    latest.current = { circle, onView }
  })

  // Both maps drawn in one frame: the lens never trails the ground beside it.
  const follow = useCallback(() => {
    const { circle: at } = latest.current
    if (!base || !lens || !at) return
    lens.jumpTo({ center: base.unproject([at.x, at.y]), zoom: base.getZoom(), bearing: base.getBearing(), pitch: 0 })
    lens.redraw()
  }, [base, lens])
  const report = useCallback(() => {
    const { circle: at, onView: notify } = latest.current
    if (!base || !at || !notify) return
    const r = at.diameter / 2
    // The square round the circle, whichever way the map is turned.
    const corners = [
      [-r, -r],
      [r, -r],
      [r, r],
      [-r, r],
    ].map(([x, y]) => base.unproject([at.x + x, at.y + y]))
    const lngs = corners.map((c) => c.lng),
      lats = corners.map((c) => c.lat)
    const center = base.unproject([at.x, at.y])
    notify({
      center: { lng: center.lng, lat: center.lat },
      bounds: {
        west: Math.min(...lngs),
        east: Math.max(...lngs),
        south: Math.min(...lats),
        north: Math.max(...lats),
      },
      zoom: base.getZoom(),
    })
  }, [base])

  useEffect(() => {
    if (!base) return
    const turned = () => setBearing(base.getBearing())
    turned()
    // The padding eases with the camera, and the circle with the padding.
    const padded = () => {
      const { top = 0, right = 0, bottom = 0, left = 0 } = base.getPadding()
      setCovered((now) =>
        now && now.top === top && now.right === right && now.bottom === bottom && now.left === left
          ? now
          : { top, right, bottom, left },
      )
    }
    padded()
    base.on('move', padded)
    base.on('move', follow)
    base.on('rotate', turned)
    base.on('moveend', report)
    return () => {
      base.off('move', padded)
      base.off('move', follow)
      base.off('rotate', turned)
      base.off('moveend', report)
    }
  }, [base, follow, report])
  useEffect(() => {
    if (!base) return
    const most = base.getMaxPitch()
    base.setMaxPitch(0)
    return () => {
      base.setMaxPitch(most)
    }
  }, [base])

  const x = circle?.x,
    y = circle?.y,
    diameter = circle?.diameter
  useLayoutEffect(follow, [follow, x, y, diameter])
  const dragging = useRef(false)
  useEffect(() => {
    if (!dragging.current) report()
  }, [report, x, y, diameter])

  const change = (next: { x: number; y: number; diameter: number }, done: boolean) => {
    if (!area.width || !area.height) return
    dragging.current = !done
    const x = (next.x - area.left) / area.width,
      y = (next.y - area.top) / area.height
    onPlaceChange({ x, y, diameter: next.diameter }, done)
    if (done) requestAnimationFrame(report)
  }

  const withinX = (x: number) => Math.min(area.left + area.width, Math.max(area.left, x))
  const withinY = (y: number) => Math.min(area.top + area.height, Math.max(area.top, y))

  type Handle = 'move' | 'size' | 'dial'
  const session = useRef<{ id: number; handle: Handle; dx: number; dy: number } | null>(null)
  const dragTo = (event: PointerEvent, done: boolean) => {
    const drag = session.current
    if (!drag || drag.id !== event.pointerId || !circle || !host.current) return
    const bounds = host.current.getBoundingClientRect()
    const px = event.clientX - bounds.left,
      py = event.clientY - bounds.top
    if (drag.handle === 'dial')
      dial?.onChange(Math.round((dialAngle(px - circle.x, py - circle.y) + bearing + 360) % 360), done)
    else if (drag.handle === 'move')
      change(
        {
          ...circle,
          x: withinX(px + drag.dx),
          y: withinY(py + drag.dy),
        },
        done,
      )
    else {
      const across = 2 * Math.hypot(px - circle.x, py - circle.y)
      change(
        {
          ...circle,
          diameter: Math.min(lensMaxDiameter(area.width, area.height), Math.max(LENS_MIN_DIAMETER, across)),
        },
        done,
      )
    }
    if (done) session.current = null
  }
  const handlers = (handle: Handle) => ({
    onPointerDown: (event: PointerEvent<Element>) => {
      if (event.button !== 0 || !event.isPrimary || !circle || !host.current) return
      event.preventDefault()
      event.stopPropagation()
      const bounds = host.current.getBoundingClientRect()
      session.current = {
        id: event.pointerId,
        handle,
        dx: circle.x - (event.clientX - bounds.left),
        dy: circle.y - (event.clientY - bounds.top),
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
    },
    onPointerMove: (event: PointerEvent<Element>) => dragTo(event, false),
    onPointerUp: (event: PointerEvent<Element>) => dragTo(event, true),
    onPointerCancel: (event: PointerEvent<Element>) => dragTo(event, true),
    // A press on a handle is not a press on the map under it.
    onClick: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  })
  const moveByKey = (event: KeyboardEvent) => {
    if (!circle) return
    const step = event.shiftKey ? 50 : 10
    const by: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    }
    const [dx, dy] = by[event.key] ?? []
    if (dx === undefined || dy === undefined) return
    event.preventDefault()
    event.stopPropagation()
    change(
      {
        ...circle,
        x: withinX(circle.x + dx),
        y: withinY(circle.y + dy),
      },
      true,
    )
  }
  /** Arrow, page and end keys of a slider with these limits. */
  const slide = (
    event: KeyboardEvent,
    value: number,
    low: number,
    high: number,
    step: number,
    set: (next: number) => void,
  ) => {
    const big = step * 5
    const next = {
      ArrowLeft: value - step,
      ArrowDown: value - step,
      ArrowRight: value + step,
      ArrowUp: value + step,
      PageDown: value - big,
      PageUp: value + big,
      Home: low,
      End: high,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    event.stopPropagation()
    set(next)
  }

  if (!circle) return <div ref={host} className="pointer-events-none absolute inset-0" />
  const r = circle.diameter / 2
  const most = lensMaxDiameter(area.width, area.height)
  const dialTurn = dial ? ((dial.degrees - bearing) * Math.PI) / 180 : 0
  const handle =
    'pointer-events-auto absolute grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 touch-none select-none place-items-center rounded-full outline-none [&>span]:grid [&>span]:h-7 [&>span]:w-7 [&>span]:place-items-center [&>span]:rounded-full [&>span]:border [&>span]:border-border [&>span]:bg-background [&>span]:text-foreground [&>span]:shadow-md focus-visible:[&>span]:ring-2 focus-visible:[&>span]:ring-ring'
  return (
    <div
      ref={host}
      className={cn('pointer-events-none absolute inset-0 z-[1] overflow-hidden', className)}
      data-testid="map-lens"
    >
      <div
        role="group"
        aria-label={label}
        className="absolute"
        style={{ left: circle.x - r, top: circle.y - r, width: circle.diameter, height: circle.diameter }}
      >
        <div className="absolute inset-0 overflow-hidden rounded-full" aria-hidden data-testid="map-lens-view">
          <LensMap
            styles={CLEAR_STYLES}
            controls={null}
            interactive={false}
            attributionControl={false}
            showLoadingOverlay={false}
            showStyleLoadingOverlay={false}
            rtlTextPlugin={false}
            center={base?.unproject([circle.x, circle.y])}
            zoom={base?.getZoom()}
            bearing={base?.getBearing()}
            minZoom={base?.getMinZoom()}
            maxZoom={base?.getMaxZoom()}
            onMapCreate={(map) => {
              setLens(map)
              return () => setLens(null)
            }}
          >
            {children}
          </LensMap>
        </div>
        <svg className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
          <circle cx={r} cy={r} r={r} fill="none" stroke="black" strokeOpacity={0.45} strokeWidth={5} />
          <circle cx={r} cy={r} r={r} fill="none" stroke="white" strokeWidth={3} />
          <circle
            cx={r}
            cy={r}
            r={r}
            fill="none"
            stroke="transparent"
            strokeWidth={24}
            className="cursor-move touch-none"
            style={{ pointerEvents: 'stroke' }}
            data-testid="map-lens-rim"
            {...handlers('move')}
          />
        </svg>
        <button
          type="button"
          aria-label={`Move ${label.toLowerCase()}: arrow keys, Shift for bigger steps`}
          title="Drag to move"
          className={cn(handle, 'cursor-move')}
          style={{ left: r, top: circle.diameter }}
          onKeyDown={moveByKey}
          {...handlers('move')}
        >
          <span>
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2" />
            </svg>
          </span>
        </button>
        <div
          role="slider"
          tabIndex={0}
          aria-label={`${label} width`}
          aria-valuemin={LENS_MIN_DIAMETER}
          aria-valuemax={most}
          aria-valuenow={circle.diameter}
          aria-valuetext={`${circle.diameter} pixels`}
          title="Drag to resize"
          className={cn(handle, 'cursor-nwse-resize')}
          style={{ left: r * (1 + Math.SQRT1_2), top: r * (1 + Math.SQRT1_2) }}
          onKeyDown={(event) =>
            slide(event, circle.diameter, LENS_MIN_DIAMETER, most, 20, (next) =>
              change({ ...circle, diameter: Math.min(most, Math.max(LENS_MIN_DIAMETER, next)) }, true),
            )
          }
          {...handlers('size')}
        >
          <span>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M3 3l10 10M3 7V3h4M13 9v4H9" />
            </svg>
          </span>
        </div>
        {dial && (
          <div
            role="slider"
            tabIndex={0}
            aria-label={dial.label}
            aria-valuemin={0}
            aria-valuemax={359}
            aria-valuenow={Math.round(dial.degrees) % 360}
            aria-valuetext={`${Math.round(dial.degrees) % 360}° from north`}
            title={`${dial.label}: drag round the rim`}
            className={cn(handle, 'cursor-grab active:cursor-grabbing')}
            style={{ left: r + r * Math.sin(dialTurn), top: r - r * Math.cos(dialTurn) }}
            onKeyDown={(event) =>
              slide(event, dial.degrees, 0, 359, 5, (next) => dial.onChange((next + 360) % 360, true))
            }
            {...handlers('dial')}
          >
            <span>{dial.icon}</span>
          </div>
        )}
      </div>
    </div>
  )
}
