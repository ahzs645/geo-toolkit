import type { ReactNode } from 'react'
import { cn } from '../utils.js'

/**
 * How a layer is drawn, small enough for a row: `gradient` for a continuous scale, `steps` for classes,
 * `dots` for places, `dashes` for lines of several kinds, `line` for one, `area` for a filled region.
 */
export type KeySwatchKind = 'gradient' | 'steps' | 'dots' | 'dashes' | 'line' | 'area' | 'hatch'

export interface KeySwatchSpec {
  kind: KeySwatchKind
  /** In the scale's order. `line`, `area` and `hatch` use the first. */
  colors: readonly string[]
}

export interface KeySwatchProps extends KeySwatchSpec {
  /** What each end means, drawn beside the swatch: "Smooth" and "Rough". */
  low?: ReactNode
  high?: ReactNode
  className?: string
  /** The bar alone. Default 44 by 6 pixels. */
  barClassName?: string
}

/**
 * A layer's colours in one short bar, for a list of layers, a legend pill or a preview's heading. The
 * bar is hidden from a screen reader, which hears the layer's name and the end labels.
 */
export function KeySwatch({ kind, colors, low, high, className, barClassName }: KeySwatchProps) {
  const bar = (
    <span aria-hidden="true" data-key={kind} className={cn('inline-flex h-1.5 w-11 shrink-0', barClassName)}>
      <KeyMarks kind={kind} colors={colors} />
    </span>
  )
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-2', className)}>
      {low != null && <span>{low}</span>}
      {bar}
      {high != null && (
        <span>
          {low != null && <span className="sr-only"> to </span>}
          {high}
        </span>
      )}
    </span>
  )
}

function KeyMarks({ kind, colors }: KeySwatchSpec) {
  if (kind === 'gradient')
    return (
      <span
        className="h-full w-full rounded-full"
        style={{
          background: `linear-gradient(90deg, ${colors.length > 1 ? colors.join(', ') : `${colors[0]}, ${colors[0]}`})`,
        }}
      />
    )
  if (kind === 'steps')
    return (
      <span className="flex h-full w-full overflow-hidden rounded-full">
        {colors.map((color, index) => (
          <span key={index} className="h-full flex-1" style={{ background: color }} />
        ))}
      </span>
    )
  if (kind === 'dots')
    return (
      <span className="flex h-full w-full items-center justify-end gap-1">
        {colors.map((color, index) => (
          <span key={index} className="aspect-square h-full rounded-full" style={{ background: color }} />
        ))}
      </span>
    )
  if (kind === 'dashes')
    return (
      <span className="flex h-full w-full items-center gap-1">
        {colors.map((color, index) => (
          <span key={index} className="h-1/2 flex-1 rounded-full" style={{ background: color }} />
        ))}
      </span>
    )
  if (kind === 'line') return <span className="my-auto h-1/2 w-full rounded-full" style={{ background: colors[0] }} />
  return (
    <span
      className="h-full w-full rounded-full"
      style={
        kind === 'hatch'
          ? {
              background: `repeating-linear-gradient(135deg, ${colors[0]} 0 2px, transparent 2px 4px)`,
              boxShadow: `inset 0 0 0 1px ${colors[0]}`,
            }
          : { background: colors[0] }
      }
    />
  )
}
