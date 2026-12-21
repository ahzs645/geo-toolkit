import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  fitLayerStack,
  layerStackCss,
  layerStackPlacements,
  layerStackPoint,
  type LayerStackMode,
} from '@pgmaps/geo-toolkit/poster'
import type { PosterSlice } from './posterStyle'
import type { PosterTheme } from './themes'

export interface StackView {
  mode: LayerStackMode
  shape: 'plate' | 'circle'
  spread: number
  tilt: number
  rotate: number
  zoom: number
  spin: boolean
}

export const STACK_DEFAULTS: StackView = {
  mode: 'stack',
  shape: 'plate',
  spread: 0.78,
  tilt: 61,
  rotate: -34,
  zoom: 1,
  spin: false,
}

interface LayerStageProps {
  slices: readonly PosterSlice[]
  /** Object URLs of the captured slices, by slice id. */
  images: Partial<Record<PosterSlice['id'], string>>
  plateWidth: number
  plateHeight: number
  theme: PosterTheme
  view: StackView
  onView: (update: (view: StackView) => StackView) => void
  highlight: PosterSlice['id'] | null
  status: string | null
}

/** The live deconstructed stack: the same plate matrices the export paints, placed with CSS. */
export function LayerStage({
  slices,
  images,
  plateWidth,
  plateHeight,
  theme,
  view,
  onView,
  highlight,
  status,
}: LayerStageProps) {
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const element = stage.current
    if (!element) return
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!view.spin || view.mode === 'unfold') return
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const elapsed = now - last
      last = now
      onView((current) => ({ ...current, rotate: current.rotate + elapsed * 0.018 }))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [view.spin, view.mode, onView])

  useEffect(() => {
    const element = stage.current
    if (!element) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      onView((current) => ({
        ...current,
        zoom: Math.max(0.4, Math.min(2.6, current.zoom * Math.exp(-event.deltaY * 0.0012))),
      }))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [onView])

  const circle = view.shape === 'circle'
  const w = circle ? Math.min(plateWidth, plateHeight) : plateWidth
  const h = circle ? w : plateHeight
  const placements = useMemo(
    () =>
      layerStackPlacements({
        mode: view.mode,
        count: slices.length,
        plateWidth: w,
        plateHeight: h,
        spread: view.spread,
        tilt: view.tilt,
        rotate: view.rotate,
      }),
    [view.mode, view.spread, view.tilt, view.rotate, slices.length, w, h],
  )
  const pad = Math.min(size.width, size.height) * 0.1
  const labelRoom = view.mode === 'unfold' ? 0 : Math.min(180, size.width * 0.18)
  const area = {
    x: pad,
    y: pad,
    width: Math.max(1, size.width - 2 * pad - labelRoom),
    height: Math.max(1, size.height - 2 * pad),
  }
  const fitted = fitLayerStack(placements, w, h, area)
  const centreX = area.x + area.width / 2
  const centreY = area.y + area.height / 2
  const fit = {
    scale: fitted.scale * view.zoom,
    x: centreX + (fitted.x - centreX) * view.zoom,
    y: centreY + (fitted.y - centreY) * view.zoom,
  }
  const animate = !dragging && !view.spin

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (view.mode === 'unfold' || event.button !== 0) return
    drag.current = { x: event.clientX, y: event.clientY }
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    drag.current = { x: event.clientX, y: event.clientY }
    onView((current) => ({
      ...current,
      rotate: current.rotate + dx * 0.35,
      tilt: Math.max(0, Math.min(85, current.tilt + dy * 0.3)),
    }))
  }
  const up = () => {
    drag.current = null
    setDragging(false)
  }

  return (
    <div
      ref={stage}
      className={`layer-stage${dragging ? ' is-dragging' : ''}`}
      style={{
        background: `radial-gradient(circle at 50% 40%, ${theme.dark ? '#ffffff10' : '#ffffffcc'}, transparent 65%), ${theme.stage}`,
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      data-testid="layer-stage"
      data-mode={view.mode}
      aria-label="Deconstructed city layers. Drag to turn and tilt, scroll to zoom."
    >
      <div
        className="layer-stage-origin"
        style={{ transform: `translate(${fit.x}px, ${fit.y}px) scale(${fit.scale})` }}
      >
        {placements.map((placement) => {
          const slice = slices[placement.index]
          const image = images[slice.id]
          const dim = highlight !== null && highlight !== slice.id
          return (
            <div
              key={slice.id}
              className={`layer-plate${circle ? ' is-circle' : ''}${animate ? ' is-animated' : ''}`}
              data-slice={slice.id}
              style={{
                width: w,
                height: h,
                left: -w / 2,
                top: -h / 2,
                transform: layerStackCss(placement.matrix),
                opacity: dim ? 0.18 : 1,
                background:
                  slice.id === 'topography'
                    ? undefined
                    : theme.dark
                      ? 'rgba(255,255,255,0.05)'
                      : 'rgba(255,255,255,0.55)',
                borderColor: theme.dark ? 'rgba(255,255,255,0.22)' : 'rgba(20,28,36,0.16)',
              }}
            >
              {image && <img src={image} alt="" draggable={false} />}
            </div>
          )
        })}
      </div>
      {placements.map((placement) => {
        const slice = slices[placement.index]
        const corners = [
          [w / 2, -h / 2],
          [w / 2, h / 2],
          [-w / 2, -h / 2],
          [-w / 2, h / 2],
        ].map(([u, v]) => layerStackPoint(placement.matrix, u, v))
        const anchor =
          view.mode === 'unfold'
            ? layerStackPoint(placement.matrix, 0, h / 2)
            : corners.reduce((best, point) => (point.x > best.x ? point : best))
        return (
          <span
            key={slice.id}
            className={`layer-label${animate ? ' is-animated' : ''}${view.mode === 'unfold' ? ' is-below' : ''}`}
            style={{
              left: fit.x + anchor.x * fit.scale,
              top: fit.y + anchor.y * fit.scale,
              color: theme.muted,
              opacity: highlight !== null && highlight !== slice.id ? 0.35 : 1,
            }}
          >
            <b>{slice.index}</b> {slice.title}
          </span>
        )
      })}
      {status && (
        <div className="layer-status" role="status">
          {status}
        </div>
      )}
    </div>
  )
}
