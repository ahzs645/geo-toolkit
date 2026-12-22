import type { ReactNode } from 'react'
import { cn } from '../utils.js'

export interface ArcGaugeProps {
  value: number
  min: number
  max: number
  label: string
  /** The reading as shown in the middle, e.g. "123". */
  display: ReactNode
  unit?: string
  /** Where the reading becomes a problem, drawn as a mark across the arc. */
  threshold?: number
  /** Spoken with the value, e.g. "record flow 166 m³/s". */
  thresholdLabel?: string
  color?: string
  size?: number
  className?: string
}

const START = -120
const SWEEP = 240
const at = (centre: number, radius: number, degrees: number) => {
  const angle = ((degrees - 90) * Math.PI) / 180
  return `${(centre + radius * Math.cos(angle)).toFixed(2)} ${(centre + radius * Math.sin(angle)).toFixed(2)}`
}
const arc = (centre: number, radius: number, from: number, to: number) =>
  `M${at(centre, radius, from)}A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${at(centre, radius, to)}`

/** One reading on a dial between two stated ends, with its threshold marked. */
export function ArcGauge(props: ArcGaugeProps) {
  const { value, min, max, label, display, unit, threshold, thresholdLabel, color, size = 112, className } = props
  const share = (reading: number) => Math.min(1, Math.max(0, (reading - min) / (max - min)))
  const centre = size / 2
  const radius = centre - 7
  const end = START + SWEEP * share(value)
  return (
    <div className={cn('relative shrink-0', className)} style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        role="meter"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.min(max, Math.max(min, value))}
        aria-valuetext={`${typeof display === 'string' ? display : value}${unit ? ` ${unit}` : ''}${thresholdLabel ? `, ${thresholdLabel}` : ''}`}
      >
        <path
          d={arc(centre, radius, START, START + SWEEP)}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.16}
          strokeWidth={5}
          strokeLinecap="round"
        />
        {end > START + 0.5 && (
          <path
            d={arc(centre, radius, START, end)}
            fill="none"
            stroke={color ?? 'currentColor'}
            strokeWidth={5}
            strokeLinecap="round"
          />
        )}
        {threshold !== undefined && threshold >= min && threshold <= max && (
          <path
            d={`M${at(centre, radius - 6, START + SWEEP * share(threshold))}L${at(centre, radius + 6, START + SWEEP * share(threshold))}`}
            stroke="hsl(var(--danger))"
            strokeWidth={2}
          />
        )}
      </svg>
      <div className="absolute inset-0 grid place-content-center text-center" aria-hidden="true">
        <span className="text-2xl font-light leading-none tabular-nums">{display}</span>
        {unit && <span className="mt-1 text-3xs text-muted-foreground">{unit}</span>}
      </div>
    </div>
  )
}
