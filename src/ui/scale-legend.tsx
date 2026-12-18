import type { ReactNode } from 'react'
import type { ResolvedScaleLegend, ScaleLegendBin } from '../scales/legend.js'
import { cn } from '../utils.js'

/** A legend driven by the renderer's resolved scale, including unequal class widths. */
export function ScaleLegend({
  legend,
  formatValue = String,
  showMissing = true,
  className,
  binLabel,
  marker,
}: {
  legend: ResolvedScaleLegend
  formatValue?: (value: number) => ReactNode
  showMissing?: boolean
  className?: string
  /** Opt-in name for a class (a published category such as "Moderate risk"), shown in place of its range. */
  binLabel?: (bin: ScaleLegendBin, index: number) => ReactNode
  /**
   * Opt-in pointer on the bar at one observation, placed by the same numeric positions as the bins and
   * clamped to the ends. A missing value draws no pointer; zero is a value.
   */
  marker?: { value: number | null | undefined; label?: string }
}) {
  const markerAt = scaleLegendPosition(legend, marker?.value)
  return (
    <figure
      className={cn('m-0 space-y-2 text-xs text-foreground', className)}
      aria-label={legend.title ?? 'Color scale'}
    >
      {(legend.title || legend.unit) && (
        <figcaption className="font-medium">
          {legend.title}
          {legend.unit && <span className="ml-1 text-muted-foreground">({legend.unit})</span>}
        </figcaption>
      )}
      <div className={cn('relative', markerAt != null && 'pt-2')}>
        {markerAt != null && (
          <span
            data-scale-marker="true"
            aria-hidden="true"
            className="absolute top-0 -translate-x-1/2 border-x-[5px] border-t-[7px] border-x-transparent border-t-foreground"
            style={{ left: `${markerAt * 100}%` }}
          />
        )}
        <div aria-hidden="true" className="relative flex h-3 overflow-hidden rounded border border-border">
          {legend.bins.map((bin, index) => (
            <span
              key={index}
              data-scale-bin="true"
              style={{ width: `${(bin.end - bin.start) * 100}%`, backgroundColor: bin.color }}
            />
          ))}
        </div>
      </div>
      {markerAt != null && marker?.label && <p className="sr-only">{marker.label}</p>}
      <ul className="m-0 list-none space-y-1 p-0">
        {legend.bins.map((bin, index) => (
          <li key={index} className="flex items-center gap-2">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
              style={{ backgroundColor: bin.color }}
              aria-hidden="true"
            />
            <span>
              {binLabel ? (
                binLabel(bin, index)
              ) : (
                <>
                  {formatValue(bin.min)} ≤ value {bin.includesMax ? '≤' : '<'} {formatValue(bin.max)}
                </>
              )}
            </span>
          </li>
        ))}
        {showMissing && (
          <li className="flex items-center gap-2">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-border"
              style={{ backgroundColor: legend.missing.color }}
              aria-hidden="true"
            />
            {legend.missing.label}
          </li>
        )}
      </ul>
    </figure>
  )
}

/**
 * Where a value sits along a legend's bar, from 0 to 1, by the bins' own numeric positions, so unequal
 * classes place it where the bar draws it. Out-of-domain values clamp to the ends; missing is `null`.
 */
export function scaleLegendPosition(legend: ResolvedScaleLegend, value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || !legend.bins.length) return null
  const first = legend.bins[0]
  const last = legend.bins[legend.bins.length - 1]
  if (value <= first.min) return first.start
  if (value >= last.max) return last.end
  const bin = legend.bins.find((b) => value >= b.min && (value < b.max || (b.includesMax && value === b.max)))
  if (!bin) return null
  const span = bin.max - bin.min
  return span > 0 ? bin.start + ((value - bin.min) / span) * (bin.end - bin.start) : bin.start
}
