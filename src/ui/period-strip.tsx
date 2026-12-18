import type { ReactNode } from 'react'
import { readableTextColor } from '../scales/color.js'
import { cn } from '../utils.js'

export interface PeriodStripItem {
  /** Stable key, also what `onSelect` returns. */
  id: string
  /** The period as the source names it ("Now", "Tonight", "Tomorrow"). */
  label: string
  /** The value as published (`3`, `10+`); `null` shows `missingLabel`. */
  value: ReactNode | null
  /** The value's class colour; a missing class draws a neutral tile, never a guessed colour. */
  color?: string | null
  /** A short line under the value, such as the class name. */
  detail?: ReactNode
  ariaLabel?: string
}

export interface PeriodStripProps {
  items: readonly PeriodStripItem[]
  /** Accessible name of the strip ("AQHI forecast"). */
  label: string
  /** Opt-in: make the periods a single choice. Without it the strip is a read-only row. */
  selectedId?: string | null
  onSelect?: (id: string) => void
  missingLabel?: string
  size?: 'sm' | 'md'
  className?: string
}

/**
 * A row of periods, each a value tile in its class colour: an observation and the forecasts after it,
 * one year per tile, a set of averaging windows. With `onSelect` it is a radio group, so a map or chart
 * can follow the chosen period. The host supplies labels, values and colours as published; the strip
 * never classifies, rounds or reorders them.
 */
export function PeriodStrip({
  items,
  label,
  selectedId,
  onSelect,
  missingLabel = '—',
  size = 'md',
  className,
}: PeriodStripProps) {
  const choosing = !!onSelect
  return (
    <div
      role={choosing ? 'radiogroup' : 'list'}
      aria-label={label}
      className={cn('grid gap-1.5', className)}
      style={{ gridTemplateColumns: `repeat(${Math.max(items.length, 1)}, minmax(0, 1fr))` }}
    >
      {items.map((item) => {
        const selected = choosing && item.id === selectedId
        const missing = item.value == null || item.value === ''
        const fill = !missing && item.color ? item.color : null
        const tile = (
          <>
            <span
              className={cn(
                'block truncate font-medium text-muted-foreground',
                size === 'sm' ? 'text-[10px] leading-4' : 'text-xs leading-5',
              )}
            >
              {item.label}
            </span>
            <span
              data-period-value="true"
              className={cn(
                'flex items-center justify-center rounded-md font-semibold tabular-nums',
                size === 'sm' ? 'h-7 text-sm' : 'h-10 text-lg',
                !fill && 'border border-dashed border-border bg-muted text-muted-foreground',
              )}
              style={fill ? { backgroundColor: fill, color: readableTextColor(fill) } : undefined}
            >
              {missing ? missingLabel : item.value}
            </span>
            {item.detail != null && (
              <span
                className={cn(
                  'block truncate text-muted-foreground',
                  size === 'sm' ? 'text-[10px] leading-4' : 'text-[11px] leading-4',
                )}
              >
                {item.detail}
              </span>
            )}
          </>
        )
        return choosing ? (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={item.ariaLabel}
            onClick={() => onSelect(item.id)}
            className={cn(
              'min-w-0 rounded-lg p-1 text-center outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
              selected && 'bg-muted ring-2 ring-primary',
            )}
          >
            {tile}
          </button>
        ) : (
          <div key={item.id} role="listitem" aria-label={item.ariaLabel} className="min-w-0 p-1 text-center">
            {tile}
          </div>
        )
      })}
    </div>
  )
}
