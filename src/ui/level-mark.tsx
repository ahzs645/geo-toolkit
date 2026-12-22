import type { RiskLevel } from '../calculations/watch.js'
import { cn } from '../utils.js'

export const LEVEL_COLORS: Record<RiskLevel, string> = {
  high: 'hsl(var(--danger))',
  medium: 'hsl(var(--warning))',
  low: 'currentColor',
}
const SHAPES: Record<RiskLevel, string> = {
  high: 'M6 .8 11.6 11H.4Z',
  medium: 'M6 .4 11.6 6 6 11.6.4 6Z',
  low: 'M6 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
}

export interface LevelMarkProps {
  level: RiskLevel
  size?: number
  colors?: Record<RiskLevel, string>
  /** Drawn in outline: someone has it in hand. */
  hollow?: boolean
  /** Said to a screen reader. Leave it out beside words that say the level. */
  label?: string
  className?: string
}

/** A risk level as a shape as well as a colour: a triangle for high, a diamond for medium, a disc for low. */
export function LevelMark({ level, size = 9, colors = LEVEL_COLORS, hollow, label, className }: LevelMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      className={cn('inline-block shrink-0 overflow-visible [forced-color-adjust:none]', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <path
        d={SHAPES[level]}
        fill={hollow ? 'none' : colors[level]}
        stroke={colors[level]}
        strokeWidth={hollow ? 2 : 0.8}
        strokeLinejoin="round"
      />
    </svg>
  )
}
