import type { LevelSpan, RiskLevel } from '../calculations/watch.js'
import type { PiecewiseTimeScale } from '../calculations/piecewise-time.js'
import { cn } from '../utils.js'
import { LEVEL_COLORS } from './level-mark.js'

export interface LevelStripProps {
  spans: readonly LevelSpan[]
  /** Stretches where it may be high, though the best estimate is not. */
  possible?: readonly { from: number; to: number }[]
  /** From here on nothing is known: a report stands, with no outlook. Drawn dotted. */
  unknownFrom?: number
  scale: PiecewiseTimeScale
  now?: number
  /** Times marked with a hairline, shared by every strip of a list. */
  grid?: readonly number[]
  /** A moment to mark, e.g. when it really happened. */
  mark?: { time: number; label: string }
  colors?: Record<RiskLevel, string>
  /** What the strip says in words. */
  label: string
  height?: number
  className?: string
}

const THICKNESS: Record<RiskLevel, number> = { low: 1.5, medium: 3, high: 8 }

/**
 * The levels a reading goes through over time, in one line of a list. Thickness says the level as well as colour.
 * It is drawn in shares of its width, so a list of them lines up with one axis without measuring anything.
 */
export function LevelStrip(props: LevelStripProps) {
  const { spans, possible = [], unknownFrom, scale, now = 0, grid = [], mark, label, height = 28, className } = props
  const { colors = LEVEL_COLORS } = props
  const x = (time: number) => `${(scale.position(time) * 100).toFixed(2)}%`
  const wide = (from: number, to: number) =>
    `${(Math.max(0, scale.position(to) - scale.position(from)) * 100).toFixed(2)}%`
  const middle = height / 2
  const seen = (to: number) => (unknownFrom === undefined ? to : Math.min(to, unknownFrom))
  return (
    <svg
      role="img"
      aria-label={label}
      height={height}
      className={cn('block w-full [forced-color-adjust:none]', className)}
    >
      {grid.map((time) => (
        <line key={time} x1={x(time)} x2={x(time)} y1={0} y2={height} stroke="currentColor" strokeOpacity={0.1} />
      ))}
      {possible.map(({ from, to }) => (
        <rect
          key={from}
          x={x(from)}
          width={wide(from, to)}
          y={middle - THICKNESS.high / 2}
          height={THICKNESS.high}
          rx={2}
          fill={colors.high}
          fillOpacity={0.32}
        />
      ))}
      {spans
        .filter(({ from }) => unknownFrom === undefined || from < unknownFrom)
        .map(({ from, to, level }) => (
          <rect
            key={from}
            x={x(from)}
            width={wide(from, seen(to))}
            y={middle - THICKNESS[level] / 2}
            height={THICKNESS[level]}
            rx={level === 'high' ? 2 : 0}
            fill={colors[level]}
            fillOpacity={level === 'low' ? 0.35 : 1}
          />
        ))}
      {unknownFrom !== undefined && (
        <line
          x1={x(unknownFrom)}
          x2="100%"
          y1={middle}
          y2={middle}
          stroke={colors.high}
          strokeWidth={1.5}
          strokeDasharray="1.5 5"
          strokeOpacity={0.8}
        />
      )}
      <line x1={x(now)} x2={x(now)} y1={0} y2={height} stroke="currentColor" strokeOpacity={0.75} />
      {mark && (
        <g>
          <title>{mark.label}</title>
          <line
            x1={x(mark.time)}
            x2={x(mark.time)}
            y1={3}
            y2={height - 3}
            stroke="hsl(var(--background))"
            strokeWidth={6}
          />
          <line x1={x(mark.time)} x2={x(mark.time)} y1={3} y2={height - 3} stroke="currentColor" strokeWidth={2} />
        </g>
      )}
    </svg>
  )
}
