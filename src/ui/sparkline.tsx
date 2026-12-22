import { cn } from '../utils.js'

export interface SparklineProps {
  /** Evenly spaced readings; null leaves a gap. */
  values: readonly (number | null)[]
  /** What the line shows, e.g. "River flow, last 7 days". Without it the line is decoration beside its own number. */
  label?: string
  width?: number
  height?: number
  /** Colour of the dot on the last reading. Defaults to the line's. */
  endColor?: string
  className?: string
}

/** A reading's recent shape in the space of a word: a line on its own scale and a dot where it stands now. */
export function Sparkline({ values, label, width = 64, height = 20, endColor, className }: SparklineProps) {
  const known = values.filter((value): value is number => value !== null && Number.isFinite(value))
  if (known.length < 2) return null
  const [low, high] = [Math.min(...known), Math.max(...known)]
  const x = (i: number) => 2 + (i / (values.length - 1)) * (width - 6)
  // A flat reading sits in the middle rather than on the floor.
  const y = (value: number) => (high === low ? height / 2 : height - 3 - ((value - low) / (high - low)) * (height - 6))
  let path = ''
  let last: [number, number] | null = null
  values.forEach((value, i) => {
    if (value === null || !Number.isFinite(value)) {
      last = null
      return
    }
    const next: [number, number] = [x(i), y(value)]
    path += `${last ? 'L' : 'M'}${next[0].toFixed(1)} ${next[1].toFixed(1)}`
    last = next
  })
  let end = values.length - 1
  while (values[end] === null || !Number.isFinite(values[end])) end--
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn('shrink-0 overflow-visible', className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.25}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={x(end)} cy={y(values[end] as number)} r={2.4} fill={endColor ?? 'currentColor'} />
    </svg>
  )
}
