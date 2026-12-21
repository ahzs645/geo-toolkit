import { useChartMarks } from '../../ui/chart-marks.js'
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
  /**
   * Opt-in `horizontal`: one row per category, label then bar then value, for many categories or a
   * narrow panel. Values must not be negative; the bars share a zero baseline at the left.
   */
  orientation?: 'vertical' | 'horizontal'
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
  orientation = 'vertical',
}: SelectableBarChartProps) {
  const { Measure } = useChartMarks()
  if (orientation === 'horizontal')
    return (
      <HorizontalBars
        label={label}
        items={items}
        selectedId={selectedId}
        onSelectionChange={onSelectionChange}
        formatValue={formatValue}
        missingLabel={missingLabel}
        className={className}
      />
    )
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
                {Measure ? (
                  <Measure
                    vertical
                    value={value}
                    min={min}
                    max={max}
                    color={item.color}
                    opacity={selectedId != null && !active ? 0.35 : 1}
                    className="absolute w-[60%] max-w-24 rounded-sm"
                  />
                ) : (
                  <span
                    className={cn('absolute w-[60%] max-w-24 transition-opacity', negative ? 'rounded-b' : 'rounded-t')}
                    style={{
                      bottom: (negative ? baseline - height : baseline) + '%',
                      height: height + '%',
                      backgroundColor: item.color,
                      opacity: selectedId != null && !active ? 0.35 : 1,
                    }}
                  />
                )}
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

function HorizontalBars({
  label,
  items,
  selectedId,
  onSelectionChange,
  formatValue,
  missingLabel,
  className,
}: Required<Pick<SelectableBarChartProps, 'formatValue' | 'missingLabel'>> &
  Omit<SelectableBarChartProps, 'formatValue' | 'missingLabel' | 'orientation'>) {
  const { Measure } = useChartMarks()
  let max = 0
  for (const { value } of items) if (value != null && Number.isFinite(value)) max = Math.max(max, value)
  return (
    <div role="group" aria-label={label} className={cn('flex min-h-0 flex-col gap-0.5 overflow-y-auto', className)}>
      {items.map((item) => {
        const value = item.value != null && Number.isFinite(item.value) ? item.value : null
        const active = selectedId === item.id
        const name =
          item.ariaLabel ?? [item.label, item.detail, value ?? 'No data'].filter((v) => v != null).join(' · ')
        const width = max > 0 && value != null ? (Math.max(value, 0) / max) * 100 : 0
        return (
          <button
            key={item.id}
            type="button"
            aria-label={name}
            title={item.tooltip ?? name}
            aria-pressed={active}
            onClick={() => onSelectionChange(active ? null : item.id)}
            className="grid min-h-7 grid-cols-[minmax(4.5rem,40%)_1fr_auto] items-center gap-2 rounded-md px-1.5 text-left text-xs hover:bg-muted/50 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-accent"
          >
            <span className="min-w-0">
              <span className="block truncate font-medium">{item.label}</span>
              {item.detail && <span className="block truncate text-[11px] text-muted-foreground">{item.detail}</span>}
            </span>
            <span className="relative h-3.5 min-w-0 rounded-sm bg-muted/60">
              {Measure ? (
                <Measure
                  value={value}
                  min={0}
                  max={max}
                  color={item.color}
                  opacity={selectedId != null && !active ? 0.35 : 1}
                  className="absolute inset-y-0 left-0 rounded-sm"
                />
              ) : (
                <span
                  className="absolute inset-y-0 left-0 rounded-sm transition-opacity"
                  style={{
                    width: width + '%',
                    minWidth: value ? 2 : 0,
                    backgroundColor: item.color,
                    opacity: selectedId != null && !active ? 0.35 : 1,
                  }}
                />
              )}
            </span>
            <span className="min-w-6 text-right font-semibold tabular-nums">
              {value == null ? missingLabel : formatValue(value)}
            </span>
          </button>
        )
      })}
    </div>
  )
}
