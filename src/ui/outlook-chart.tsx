import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { cn } from '../utils.js'
import { valueAt, type WatchSample } from '../calculations/watch.js'
import { useElementSize } from './use-element-size.js'

export interface OutlookChartProps {
  /** The line: hours against the reading. */
  series: readonly WatchSample[]
  /** A second line to read it against, e.g. what was recorded, or the plan before work. Drawn dashed. */
  compare?: { series: readonly WatchSample[]; label: string }
  /** The spread of an ensemble round the line. */
  band?: readonly (readonly [time: number, low: number, high: number])[]
  /** Accessible name, e.g. "Fire front to the line". */
  label: string
  seriesLabel?: string
  unit?: string
  /** The moment shown on the page's clock. */
  time: number
  now: number
  threshold?: { value: number; label: string }
  formatTime: (time: number) => string
  formatValue?: (value: number) => string
  /** Keep 0 in view. Default true. */
  fromZero?: boolean
  height?: number
  onTimeChange?: (time: number) => void
  className?: string
}

/**
 * One reading over time with its threshold, the present and the page's own clock. Hovering reads any moment;
 * clicking takes the page there.
 */
export function OutlookChart(props: OutlookChartProps) {
  const { series, compare, band, label, unit = '', time, now, threshold, formatTime, onTimeChange, className } = props
  const { seriesLabel = 'Outlook', formatValue = (value) => value.toFixed(1), fromZero = true, height = 96 } = props
  const box = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(box, { initial: { width: 280, height } })
  const [hover, setHover] = useState<number | null>(null)
  const start = series[0]?.[0] ?? 0
  const end = series[series.length - 1]?.[0] ?? 1
  const plot = height - 16

  const { x, y, line, second, spread } = useMemo(() => {
    const values = [
      ...series.map((sample) => sample[1]),
      ...(compare?.series.filter(([at]) => at >= start && at <= end).map((sample) => sample[1]) ?? []),
      ...(band?.flatMap(([, low, high]) => [low, high]) ?? []),
      ...(threshold ? [threshold.value] : []),
    ].filter(Number.isFinite)
    const high = Math.max(...values)
    const low = fromZero ? Math.min(0, ...values) : Math.min(...values)
    const pad = (high - low || 1) * 0.1
    const x = (at: number) => ((at - start) / (end - start || 1)) * width
    const y = (value: number) => 4 + (1 - (value - low) / (high + pad - low || 1)) * (plot - 8)
    const draw = (samples: readonly WatchSample[]) =>
      samples
        .filter(([at]) => at >= start && at <= end)
        .map(([at, value], i) => `${i ? 'L' : 'M'}${x(at).toFixed(1)} ${y(value).toFixed(1)}`)
        .join('')
    const edge = (pick: 1 | 2) => band?.map((row) => `${x(row[0]).toFixed(1)} ${y(row[pick]).toFixed(1)}`) ?? []
    return {
      x,
      y,
      line: draw(series),
      second: compare ? draw(compare.series) : '',
      spread: band?.length ? `M${edge(2).join('L')}L${edge(1).reverse().join('L')}Z` : '',
    }
  }, [series, compare, band, threshold, fromZero, start, end, width, plot])

  if (series.length < 2) return null
  const read = hover ?? time
  const inside = (at: number) => at >= start && at <= end
  const value = valueAt(series, read)
  const other = compare && read >= compare.series[0]?.[0] ? valueAt(compare.series, read) : null
  const under = (event: PointerEvent<Element>) => {
    const { left, width: wide } = event.currentTarget.getBoundingClientRect()
    return start + Math.min(1, Math.max(0, (event.clientX - left) / wide)) * (end - start)
  }
  const spoken = `${formatTime(time)}: ${formatValue(valueAt(series, time))} ${unit}`.trim()
  const step = (end - start) / 48
  return (
    <div
      ref={box}
      className={cn('relative select-none text-foreground outline-none', className)}
      style={{ height }}
      onPointerMove={(event) => setHover(under(event))}
      onPointerLeave={() => setHover(null)}
      onPointerCancel={() => setHover(null)}
      {...(onTimeChange
        ? {
            role: 'slider',
            tabIndex: 0,
            'aria-label': label,
            'aria-valuemin': start,
            'aria-valuemax': end,
            'aria-valuenow': Math.min(end, Math.max(start, time)),
            'aria-valuetext': spoken,
            onClick: (event) => onTimeChange(under(event as unknown as PointerEvent<Element>)),
            onKeyDown: (event) => {
              const move = { ArrowLeft: -step, ArrowRight: step, PageUp: step * 6, PageDown: -step * 6 }[event.key]
              const to =
                event.key === 'Home' ? start : event.key === 'End' ? end : move === undefined ? null : time + move
              if (to === null) return
              event.preventDefault()
              onTimeChange(Math.min(end, Math.max(start, to)))
            },
          }
        : { role: 'img', 'aria-label': `${label}. ${spoken}` })}
    >
      <svg width={width} height={height} className="block overflow-visible" aria-hidden="true">
        {spread && <path d={spread} fill="currentColor" opacity={0.12} />}
        {threshold && (
          <g>
            <path
              d={`M0 ${y(threshold.value)}H${width}`}
              stroke="hsl(var(--danger))"
              strokeDasharray="2 3"
              strokeWidth={1}
            />
            <text
              x={width}
              y={y(threshold.value) - 4}
              textAnchor="end"
              className="fill-muted-foreground text-3xs"
              fontSize={10}
            >
              {threshold.label}
            </text>
          </g>
        )}
        {second && (
          <path
            d={second}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.55}
            strokeDasharray="4 3"
            strokeWidth={1.4}
          />
        )}
        <path d={line} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" />
        {inside(now) && (
          <text
            x={Math.min(width - 24, Math.max(0, x(now)))}
            y={height - 3}
            className="fill-muted-foreground"
            fontSize={10}
          >
            Now
          </text>
        )}
        {inside(now) && <path d={`M${x(now)} 4V${plot}`} stroke="currentColor" strokeOpacity={0.3} strokeWidth={1} />}
        {inside(read) && (
          <g>
            <path d={`M${x(read)} 0V${plot}`} stroke="currentColor" strokeOpacity={0.8} strokeWidth={1} />
            <circle cx={x(read)} cy={y(value)} r={3.4} fill="currentColor" stroke="hsl(var(--card))" strokeWidth={2} />
          </g>
        )}
        <text x={width} y={height - 3} textAnchor="end" className="fill-muted-foreground" fontSize={10}>
          {formatTime(end)}
        </text>
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-2xs text-popover-foreground shadow-md"
          style={x(hover) > width / 2 ? { right: width - x(hover) + 8 } : { left: x(hover) + 8 }}
        >
          <div className="text-muted-foreground">{formatTime(hover)}</div>
          <div className="tabular-nums">
            {compare && <span className="text-muted-foreground">{seriesLabel} </span>}
            {formatValue(value)} {unit}
          </div>
          {other !== null && compare && (
            <div className="tabular-nums">
              <span className="text-muted-foreground">{compare.label} </span>
              {formatValue(other)} {unit}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
