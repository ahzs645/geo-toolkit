import { cn } from '../../utils.js'

export interface CategoricalBar {
  id: string
  label: string
  detail?: string
  color: string
  value: number | null
  /** Full, unabridged description when the visible value is compact. */
  ariaLabel?: string
  tooltip?: string
}

export interface SelectableBarChartProps {
  label: string
  items: readonly CategoricalBar[]
  selectedId: string | null
  /** Activating the selected bar again clears the shared filter. */
  onSelectionChange: (id: string | null) => void
  formatValue?: (value: number) => string
  missingLabel?: string
  className?: string
}

/** Display the whole comparison set. The caller decides which other views to filter. */
export function SelectableBarChart({
  label,
  items,
  selectedId,
  onSelectionChange,
  formatValue = String,
  missingLabel = '—',
  className,
}: SelectableBarChartProps) {
  let min = 0
  let max = 0
  for (const { value } of items) {
    if (value == null || !Number.isFinite(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  const span = max - min || 1
  const baseline = (-min / span) * 100
  return (
    <div role="group" aria-label={label} className={cn('flex min-h-0 flex-1 flex-col overflow-x-auto', className)}>
      <div
        className="relative mx-auto flex min-h-32 w-full max-w-3xl flex-1 items-stretch gap-1 pt-2"
        style={{ minWidth: items.length * 58 }}
      >
        <div aria-hidden className="pointer-events-none absolute inset-x-1 bottom-12 top-7">
          {[0, 25, 50, 75, 100].map((percent) => (
            <div
              key={percent}
              className="absolute w-full border-b border-dashed border-border/70"
              style={{ bottom: percent + '%' }}
            />
          ))}
          <div className="absolute w-full border-b" style={{ bottom: baseline + '%' }} />
        </div>
        {items.map((item) => {
          const value = item.value != null && Number.isFinite(item.value) ? item.value : null
          const active = selectedId === item.id
          const name =
            item.ariaLabel ?? [item.label, item.detail, value ?? 'No data'].filter((v) => v != null).join(' · ')
          const height = (Math.abs(value ?? 0) / span) * 100
          const negative = value != null && value < 0
          return (
            <button
              key={item.id}
              type="button"
              aria-label={name}
              title={item.tooltip ?? name}
              aria-pressed={active}
              onClick={() => onSelectionChange(active ? null : item.id)}
              className="relative flex min-w-0 flex-1 flex-col items-center rounded-md pt-5 text-xs hover:bg-muted/50 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent"
            >
              <span className="relative flex w-full flex-1 justify-center">
                <span
                  className={cn('absolute w-[60%] max-w-24 transition-opacity', negative ? 'rounded-b' : 'rounded-t')}
                  style={{
                    bottom: (negative ? baseline - height : baseline) + '%',
                    height: height + '%',
                    backgroundColor: item.color,
                    opacity: selectedId != null && !active ? 0.35 : 1,
                  }}
                />
                <span
                  className="absolute mb-1 whitespace-nowrap font-semibold tabular-nums"
                  style={{ bottom: (negative ? baseline : baseline + height) + '%' }}
                >
                  {value == null ? missingLabel : formatValue(value)}
                </span>
              </span>
              <span className="flex h-12 w-full flex-col justify-center">
                <strong className="truncate">{item.label}</strong>
                {item.detail && <span className="truncate text-[11px] text-muted-foreground">{item.detail}</span>}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
