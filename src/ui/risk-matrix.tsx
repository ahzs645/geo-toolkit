import { useRef, useState } from 'react'
import { cn } from '../utils.js'
import { likelihoodWords, riskScore, type RiskLevel, type RiskPosition } from '../calculations/watch.js'
import { useElementSize } from './use-element-size.js'

export interface RiskMatrixItem extends RiskPosition {
  id: string
  label: string
  /** Second line of the hover card. */
  detail?: string
  level: RiskLevel
  /** Drawn as a ring rather than a disc: someone has it in hand. */
  handled?: boolean
}

export interface RiskMatrixProps {
  items: readonly RiskMatrixItem[]
  selectedId?: string | null
  onSelect?: (id: string) => void
  /** Risk scores, 0 to 100, where the two lines are drawn. */
  reduceAbove?: number
  intolerableAbove?: number
  colors?: Record<RiskLevel, string>
  height?: number
  label?: string
  className?: string
}

const CONSEQUENCE = ['Minor', 'Moderate', 'Serious', 'Major', 'Severe']
const LIKELIHOOD = ['Very unlikely', 'Unlikely', 'As likely as not', 'Likely', 'Very likely']
const LEVELS: Record<RiskLevel, string> = {
  high: 'hsl(var(--danger))',
  medium: 'hsl(var(--warning))',
  low: 'currentColor',
}
/** The likelihood words are bands of unequal width; each gets an even row of the grid. */
const BANDS = [0, 0.1, 0.33, 0.66, 0.9, 1]
const toRow = (probability: number) => {
  const p = Math.min(1, Math.max(0, probability))
  const i = Math.min(4, Math.max(0, BANDS.findIndex((edge) => p < edge) - 1 + (p >= 1 ? 6 : 0)))
  return (i + (p - BANDS[i]) / (BANDS[i + 1] - BANDS[i])) / 5
}
const fromRow = (row: number) => {
  const i = Math.min(4, Math.floor(row * 5))
  return BANDS[i] + (row * 5 - i) * (BANDS[i + 1] - BANDS[i])
}

/** Likelihood against consequence, with lines of equal expected impact. Every dot is a button. */
export function RiskMatrix(props: RiskMatrixProps) {
  const { items, selectedId, onSelect, reduceAbove = 15, intolerableAbove = 60, height = 340, className } = props
  const { colors = LEVELS, label = 'Risk matrix' } = props
  const box = useRef<HTMLDivElement>(null)
  const { width } = useElementSize(box, { initial: { width: 560, height } })
  const [hover, setHover] = useState<string | null>(null)
  const narrow = width < 420
  const left = narrow ? 90 : 104
  const [plotWidth, plotHeight] = [Math.max(120, width - left - 10), height - 46]
  const x = (consequence: number) => left + Math.min(1, Math.max(0, consequence)) * plotWidth
  const y = (likelihood: number) => 8 + (1 - toRow(likelihood)) * plotHeight
  const contour = (score: number) => {
    const points: string[] = []
    for (let i = 0; i <= 60; i++) {
      const likelihood = fromRow(i / 60)
      const consequence = score / 100 / (likelihood || 1e-6)
      if (consequence <= 1) points.push(`${x(consequence).toFixed(1)} ${y(likelihood).toFixed(1)}`)
    }
    return `M${points.join('L')}`
  }
  // Two risks in one place would hide each other: later ones step aside.
  const placed: { item: RiskMatrixItem; at: [number, number] }[] = []
  for (const item of items) {
    const at: [number, number] = [x(item.consequence), y(item.likelihood)]
    while (placed.some((other) => Math.hypot(other.at[0] - at[0], other.at[1] - at[1]) < 15)) at[0] -= 16
    placed.push({ item, at })
  }
  const shown = placed.find(({ item }) => item.id === hover)
  return (
    <div ref={box} role="group" aria-label={label} className={cn('relative', className)} style={{ height }}>
      <svg width={width} height={height} aria-hidden="true" className="block">
        <defs>
          <linearGradient id="risk-matrix-shade" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0.55" stopColor={colors.high} stopOpacity="0" />
            <stop offset="1" stopColor={colors.high} stopOpacity="0.26" />
          </linearGradient>
        </defs>
        <rect x={left} y={8} width={plotWidth} height={plotHeight} fill="url(#risk-matrix-shade)" rx={4} />
        {Array.from({ length: 36 }, (_, i) => {
          const [cx, cy] = [left + ((i % 6) / 5) * plotWidth, 8 + (Math.floor(i / 6) / 5) * plotHeight]
          return <path key={i} d={`M${cx - 3} ${cy}h6M${cx} ${cy - 3}v6`} stroke="currentColor" strokeOpacity={0.35} />
        })}
        {LIKELIHOOD.map((words, i) => (
          <text
            key={words}
            x={left - 12}
            y={8 + (1 - (i + 0.5) / 5) * plotHeight + 3}
            textAnchor="end"
            fontSize={narrow ? 9 : 11}
            className="fill-muted-foreground"
          >
            {words}
          </text>
        ))}
        {CONSEQUENCE.map((words, i) => (
          <text
            key={words}
            x={left + ((i + 0.5) / 5) * plotWidth}
            y={height - 20}
            textAnchor="middle"
            fontSize={narrow ? 9 : 11}
            className="fill-muted-foreground"
          >
            {words}
          </text>
        ))}
        <text x={left} y={height - 4} fontSize={10} className="fill-muted-foreground">
          Consequence
        </text>
        <path d={contour(reduceAbove)} fill="none" stroke="currentColor" strokeOpacity={0.4} strokeDasharray="2 4" />
        <path d={contour(intolerableAbove)} fill="none" stroke={colors.high} strokeOpacity={0.8} />
        <text
          x={left + plotWidth - 4}
          y={y(reduceAbove / 100) - 6}
          textAnchor="end"
          fontSize={10}
          className="fill-muted-foreground"
        >
          Reduce above
        </text>
        <text
          x={left + plotWidth - 4}
          y={y(intolerableAbove / 100) - 14}
          textAnchor="end"
          fontSize={10}
          fill={colors.high}
        >
          Intolerable above
        </text>
      </svg>
      {placed.map(({ item, at }) => (
        <button
          key={item.id}
          type="button"
          aria-label={`${item.label}: ${likelihoodWords(item.likelihood).toLowerCase()}, ${CONSEQUENCE[Math.min(4, Math.floor(item.consequence * 5))].toLowerCase()} consequence, ${item.level} risk`}
          aria-pressed={selectedId === item.id}
          onClick={() => onSelect?.(item.id)}
          onPointerEnter={() => setHover(item.id)}
          onPointerLeave={() => setHover(null)}
          onFocus={() => setHover(item.id)}
          onBlur={() => setHover(null)}
          className="absolute grid size-7 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ left: at[0], top: at[1], color: colors[item.level] }}
        >
          <span
            className="block size-3 rounded-full transition-transform duration-150"
            style={{
              background: item.handled ? 'hsl(var(--card))' : 'currentColor',
              border: '2px solid currentColor',
              boxShadow: '0 0 14px 5px color-mix(in srgb, currentColor 38%, transparent)',
              transform: selectedId === item.id || hover === item.id ? 'scale(1.3)' : undefined,
            }}
          />
        </button>
      ))}
      {shown && (
        <div
          className="pointer-events-none absolute z-10 w-max max-w-56 rounded-md border border-border bg-popover px-2.5 py-1.5 text-2xs text-popover-foreground shadow-md"
          style={{
            top: Math.max(0, shown.at[1] - 58),
            ...(shown.at[0] > width / 2 ? { right: width - shown.at[0] + 14 } : { left: shown.at[0] + 14 }),
          }}
        >
          <div className="font-medium">{shown.item.label}</div>
          {shown.item.detail && <div className="text-muted-foreground">{shown.item.detail}</div>}
          <div className="tabular-nums text-muted-foreground">
            {Math.round(shown.item.likelihood * 100)}% · score {Math.round(riskScore(shown.item))}
          </div>
        </div>
      )}
    </div>
  )
}
