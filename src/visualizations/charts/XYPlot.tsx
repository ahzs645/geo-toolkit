import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Button } from '../../ui/button.js'
import { useElementSize } from '../../ui/use-element-size.js'

import {
  projectDomain,
  changeViewport,
  plotBounds,
  type XYDomain,
  type XYSelection,
  type PlotInsets,
} from './geometry.js'

export function SizedChart({ height, children }: { height: number; children: (width: number) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const width = Math.floor(useElementSize(ref).width)
  return (
    <div ref={ref} className="w-full min-w-0" style={{ height, overflow: 'clip' }}>
      {width > 0 && children(width)}
    </div>
  )
}

/** Shared local XY interaction: drag a rectangle; show a reset only after zooming. */
export function XYPlot({
  height,
  bottom = 0,
  insets,
  resetLabel = 'Reset zoom',
  zoom: controlledZoom,
  onZoom,
  extent,
  label,
  children,
}: {
  height: number
  bottom?: number
  insets?: PlotInsets
  resetLabel?: string
  zoom?: XYDomain | null
  onZoom?: (domain: XYDomain | null) => void
  extent: XYDomain
  label: string
  children: (width: number, domain: XYDomain, drag: XYSelection | null) => ReactNode
}) {
  const [localZoom, setLocalZoom] = useState<XYDomain | null>(null)
  const zoom = controlledZoom === undefined ? localZoom : controlledZoom
  const setZoom = (value: XYDomain | null) => {
    if (controlledZoom === undefined) setLocalZoom(value)
    onZoom?.(value)
  }
  const [touch, setTouch] = useState(false)
  const [drag, setDrag] = useState<XYSelection | null>(null)
  const domain = zoom ?? extent
  const pointerValue = (event: PointerEvent<HTMLDivElement>): readonly [number, number] | null => {
    const rect = event.currentTarget.getBoundingClientRect()
    const plot = plotBounds(event.currentTarget.clientWidth, height, bottom, insets)
    const x = ((event.clientX - rect.left) * event.currentTarget.clientWidth) / rect.width - plot.left
    const y = ((event.clientY - rect.top) * height) / rect.height - plot.top
    if (x < 0 || x > plot.width || y < 0 || y > plot.height) return null
    return projectDomain(domain, plot).invert(x + plot.left, y + plot.top)
  }
  return (
    <div
      className="relative min-w-0 [--gk-tooltip-bg:hsl(var(--popover))] [--gk-tooltip-fg:hsl(var(--popover-foreground))] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      style={{ height }}
      role="group"
      data-testid="xy-plot"
      tabIndex={0}
      aria-label={label}
      aria-description="Drag to zoom both axes. Use plus or minus to zoom, arrows to pan, and Home to reset."
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || (event.target as Element).closest('button')) return
        if (event.key === 'Escape' && drag) {
          setDrag(null)
          event.stopPropagation()
          event.preventDefault()
          return
        }
        const pan = event.key.startsWith('Arrow')
        if (pan && (!zoom || event.target !== event.currentTarget)) return
        if (!pan && !['Home', '0', '+', '=', '-'].includes(event.key)) return
        event.stopPropagation()
        event.preventDefault()
        setZoom(event.key === 'Home' || event.key === '0' ? null : changeViewport(domain, extent, event.key))
      }}
      onPointerDown={(event) => {
        if (event.pointerType === 'touch') {
          setTouch(true)
          return
        }
        if (event.button !== 0 || !event.isPrimary) return
        const point = pointerValue(event)
        if (point) {
          event.currentTarget.setPointerCapture(event.pointerId)
          setDrag([point[0], point[1], point[0], point[1]])
        }
      }}
      onPointerMove={(event) => {
        if (!drag) return
        const point = pointerValue(event)
        if (point) setDrag([drag[0], drag[1], point[0], point[1]])
      }}
      onPointerUp={(event) => {
        if (drag) {
          const plot = plotBounds(event.currentTarget.clientWidth, height, bottom, insets)
          const dx = (Math.abs(drag[2] - drag[0]) / (domain[1] - domain[0])) * plot.width
          const dy = (Math.abs(drag[3] - drag[1]) / (domain[3] - domain[2])) * plot.height
          if (dx > 6 && dy > 6)
            setZoom([
              Math.min(drag[0], drag[2]),
              Math.max(drag[0], drag[2]),
              Math.min(drag[1], drag[3]),
              Math.max(drag[1], drag[3]),
            ])
        }
        setDrag(null)
      }}
      onPointerCancel={() => setDrag(null)}
    >
      <SizedChart height={height}>{(width) => children(width, domain, drag)}</SizedChart>
      {touch && (
        <div
          role="group"
          aria-label="Chart navigation"
          className="absolute bottom-1 right-2 flex gap-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {[
            ['+', 'Zoom in', '+'],
            ['-', 'Zoom out', '−'],
            ...(zoom
              ? [
                  ['ArrowLeft', 'Pan left', '←'],
                  ['ArrowRight', 'Pan right', '→'],
                  ['ArrowUp', 'Pan up', '↑'],
                  ['ArrowDown', 'Pan down', '↓'],
                ]
              : []),
          ].map(([key, title, icon]) => (
            <Button
              key={key}
              aria-label={title}
              title={title}
              size="sm"
              variant="outline"
              className="size-8 bg-background p-0"
              disabled={key === '-' && !zoom}
              onClick={() => setZoom(changeViewport(domain, extent, key))}
            >
              {icon}
            </Button>
          ))}
        </div>
      )}
      {zoom && (
        <Button
          className="absolute right-3 top-2 h-7 bg-background/90 px-2 text-xs shadow-sm"
          variant="outline"
          size="sm"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setZoom(null)}
        >
          {resetLabel}
        </Button>
      )}
    </div>
  )
}
