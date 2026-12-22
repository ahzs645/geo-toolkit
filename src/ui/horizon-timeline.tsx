import { useCallback, useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Pause, Play } from 'lucide-react'
import { cn } from '../utils.js'
import { piecewiseTimeScale, type TimeSegment } from '../calculations/piecewise-time.js'
import type { RiskLevel } from '../calculations/watch.js'
import { SegmentedControl } from './segmented-control.js'
import { useElementSize } from './use-element-size.js'
import { usePointerDrag } from './use-pointer-drag.js'

export interface HorizonMark {
  id: string
  time: number
  level: RiskLevel
  label: string
}

export interface HorizonTimelineProps {
  /** Hours on any axis; `now` is where the record ends and the outlook starts. */
  time: number
  now: number
  onTimeChange: (time: number) => void
  segments: readonly TimeSegment[]
  playing: boolean
  onPlayingChange: (playing: boolean) => void
  /** Hours of the axis played each second. Default 2. */
  hoursPerSecond?: number
  /** Jumps, in hours from now. */
  horizons: readonly { hours: number; label: string; detail?: string }[]
  /** Bars along the axis, such as rain. */
  bars?: readonly { time: number; hours: number; value: number }[]
  barLabel?: string
  marks?: readonly HorizonMark[]
  onMark?: (mark: HorizonMark) => void
  ticks: readonly { time: number; label: string }[]
  title: ReactNode
  subtitle?: ReactNode
  formatTime: (time: number) => string
  /** Accessible name of the scrubber. */
  label?: string
  /** Last item in the header, such as the next event. */
  action?: ReactNode
  colors?: Record<RiskLevel, string>
  className?: string
}

const LEVELS: Record<RiskLevel, string> = {
  high: 'hsl(var(--danger))',
  medium: 'hsl(var(--warning))',
  low: 'currentColor',
}

/**
 * Past, present and outlook on one axis whose scale tightens with distance: scrub it, play it, or jump to a horizon
 * or to a marked change. The host owns the time; while playing, this control advances it.
 */
export function HorizonTimeline(props: HorizonTimelineProps) {
  const { time, now, onTimeChange, segments, playing, onPlayingChange, horizons, ticks, title, subtitle } = props
  const { hoursPerSecond = 2, bars = [], barLabel, marks = [], onMark, formatTime, action, className } = props
  const { label = 'Time', colors = LEVELS } = props
  const scale = useMemo(() => piecewiseTimeScale(segments), [segments])
  const box = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(box)

  const timeRef = useRef(time)
  const changeRef = useRef(onTimeChange)
  const playingRef = useRef(onPlayingChange)
  useEffect(() => {
    timeRef.current = time
    changeRef.current = onTimeChange
    playingRef.current = onPlayingChange
  })
  useEffect(() => {
    if (!playing) return
    let frame = 0
    let last = performance.now()
    const step = (at: number) => {
      const next = timeRef.current + (Math.min(100, at - last) / 1000) * hoursPerSecond
      last = at
      if (next >= scale.end) {
        changeRef.current(scale.end)
        playingRef.current(false)
        return
      }
      timeRef.current = next
      changeRef.current(next)
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [playing, hoursPerSecond, scale])

  const scrub = useCallback(
    (share: number) => {
      playingRef.current(false)
      changeRef.current(scale.time(share))
    },
    [scale],
  )
  const [track, dragging, drag] = usePointerDrag<HTMLDivElement>(scrub)
  const key = (event: KeyboardEvent) => {
    const hours = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: 24, PageDown: -24 }[event.key]
    const to = event.key === 'Home' ? scale.start : event.key === 'End' ? scale.end : hours ? time + hours : null
    if (to === null) return
    event.preventDefault()
    onPlayingChange(false)
    onTimeChange(Math.min(scale.end, Math.max(scale.start, to)))
  }

  const tallest = Math.max(...bars.map((bar) => bar.value), 1e-9)
  const shownTicks: { time: number; label: string }[] = []
  for (const tick of ticks) {
    const before = shownTicks[shownTicks.length - 1]
    const at = scale.position(tick.time) * width
    if (tick.time < scale.start || tick.time > scale.end || at > width - 18) continue
    if (!before || at - scale.position(before.time) * width >= 54) shownTicks.push(tick)
  }
  const horizon = horizons.find(({ hours }) => Math.abs(time - now - hours) < 0.02)
  return (
    <div className={cn('text-foreground', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => {
            if (!playing && time >= scale.end - 0.01) onTimeChange(now)
            onPlayingChange(!playing)
          }}
          className="grid size-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {playing ? <Pause size={13} fill="currentColor" /> : <Play size={13} fill="currentColor" />}
        </button>
        <div className="min-w-44 flex-1">
          <div className="truncate text-sm font-medium">{title}</div>
          {subtitle && <div className="truncate text-2xs text-muted-foreground">{subtitle}</div>}
        </div>
        <SegmentedControl
          label="Horizon"
          size="sm"
          fullWidth={false}
          value={horizon ? String(horizon.hours) : ''}
          onChange={(value) => {
            onPlayingChange(false)
            onTimeChange(Math.min(scale.end, now + Number(value)))
          }}
          options={horizons.map(({ hours, label: name }) => ({ value: String(hours), label: name }))}
        />
        {action}
      </div>
      <div ref={box} className="relative mt-2 h-14">
        <div
          ref={track}
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={scale.start}
          aria-valuemax={scale.end}
          aria-valuenow={time}
          aria-valuetext={formatTime(time)}
          onKeyDown={key}
          {...drag}
          className="absolute inset-0 cursor-ew-resize touch-none rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <svg width={width} height={56} className="block overflow-visible" aria-hidden="true">
            {bars.map((bar) => {
              const from = scale.position(bar.time) * width
              const wide = Math.max(1, scale.position(bar.time + bar.hours) * width - from - 1)
              const tall = Math.max(0, (bar.value / tallest) * 26)
              return tall < 0.4 ? null : (
                <rect
                  key={bar.time}
                  x={from}
                  y={38 - tall}
                  width={wide}
                  height={tall}
                  fill="currentColor"
                  opacity={bar.time <= now ? 0.62 : 0.32}
                />
              )
            })}
            <path d={`M0 38.5H${width}`} stroke="currentColor" strokeOpacity={0.4} />
            {segments.slice(1).map((segment) => (
              <path
                key={segment.from}
                d={`M${scale.position(segment.from) * width} 10V38`}
                stroke="currentColor"
                strokeOpacity={0.22}
                strokeDasharray="2 3"
              />
            ))}
            {segments.map((segment) =>
              segment.label && (segment.share / segments.reduce((sum, s) => sum + s.share, 0)) * width > 74 ? (
                <text
                  key={segment.label}
                  x={scale.position(segment.from) * width + (segment.from === scale.start ? 0 : 5)}
                  y={9}
                  fontSize={9}
                  className="fill-muted-foreground"
                >
                  {segment.label}
                </text>
              ) : null,
            )}
            {shownTicks.map((tick) => (
              <text
                key={tick.time}
                x={scale.position(tick.time) * width}
                y={52}
                fontSize={10}
                textAnchor="middle"
                className="fill-muted-foreground"
              >
                {tick.label}
              </text>
            ))}
            {Math.abs(time - now) > 0.05 && (
              <path
                d={`M${scale.position(now) * width} 14V38`}
                stroke="currentColor"
                strokeOpacity={0.6}
                strokeDasharray="1 2"
              />
            )}
            <g transform={`translate(${scale.position(time) * width} 0)`}>
              <path d="M0 6V38" stroke="currentColor" strokeWidth={1.4} />
              <circle cy={38.5} r={dragging ? 5 : 3.6} fill="currentColor" />
            </g>
          </svg>
        </div>
        {marks
          .filter((mark) => mark.time >= scale.start && mark.time <= scale.end)
          .map((mark) => (
            <button
              key={mark.id}
              type="button"
              aria-label={`${mark.label}, ${formatTime(mark.time)}`}
              title={mark.label}
              onClick={() => {
                onPlayingChange(false)
                onTimeChange(mark.time)
                onMark?.(mark)
              }}
              className="absolute grid size-5 -translate-x-1/2 place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              style={{ left: scale.position(mark.time) * width, top: 28, color: colors[mark.level] }}
            >
              <span className="block size-1.5 rotate-45 bg-current" />
            </button>
          ))}
        {barLabel && bars.length > 0 && (
          <span className="pointer-events-none absolute right-0 top-0 text-3xs text-muted-foreground">{barLabel}</span>
        )}
      </div>
    </div>
  )
}
