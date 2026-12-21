import { useChartMarks } from '../../ui/chart-marks.js'
import { useRef } from 'react'
import { useElementSize } from '../../ui/use-element-size.js'
import type { PivotCell } from './pivot.js'
import { reportChartIssue, reportDistribution, type ReportResult } from './report.js'

export type ReportChartProps = {
  result: ReportResult
  onSelect?: (cell: PivotCell, label: string) => void
  colors?: readonly string[]
}

const palette = [
  '#0e947d',
  '#4676cc',
  '#dd882c',
  '#9e66b8',
  '#cd5568',
  '#2797ad',
  '#8e8836',
  '#737686',
  '#b04f21',
  '#4c9354',
]
const shorten = (label: string, length: number) => (label.length > length ? label.slice(0, length - 1) + '…' : label)
const ticks = new Intl.NumberFormat('en-CA', { notation: 'compact', maximumSignificantDigits: 3 })

type PlotGroup = { i: number; label: string }
function buildMarks(result: ReportResult, rows: PlotGroup[], series: PlotGroup[]) {
  const {
    recipe: { chart },
    pivot,
    format,
  } = result
  const count = series.length
  let lo = Infinity,
    hi = -Infinity
  const marks = rows.map(({ i, label }) => {
    let positive = 0,
      negative = 0
    return series.map(({ i: j, label: seriesLabel }, s) => {
      const cell = pivot.cells[i][j]
      const v = cell.value
      const dist = chart === 'box' ? reportDistribution(result, cell) : null
      let start = 0
      if (chart === 'stacked' && v !== null) {
        if (v >= 0) {
          start = positive
          positive += v
        } else {
          start = negative
          negative += v
        }
      }
      if (dist) {
        lo = Math.min(lo, dist.min)
        hi = Math.max(hi, dist.max)
      } else if (v !== null) {
        lo = Math.min(lo, start + v)
        hi = Math.max(hi, start + v)
      }
      const name = label + (count > 1 ? ' · ' + seriesLabel : '')
      const caption = dist
        ? [
            'Min ' + format(dist.min),
            'Q1 ' + format(dist.q1),
            'Median ' + format(dist.median),
            'Q3 ' + format(dist.q3),
            'Max ' + format(dist.max),
            'n = ' + dist.n,
          ].join(' · ')
        : format(v)
      return { v, dist, cell, name, start, caption, s }
    })
  })
  return { marks, bounds: { lo, hi } }
}

/** Plot the leaf groups only. Each mark links back to the exact cell, even after filtering. */
export function ReportChart(props: ReportChartProps) {
  const ref = useRef<HTMLDivElement>(null)
  const measured = useElementSize(ref).width
  return (
    <div ref={ref} className="min-w-0 overflow-auto" data-report-chart="">
      <Plot {...props} measured={measured} />
    </div>
  )
}

function Plot({ result, onSelect, colors = palette, measured }: ReportChartProps & { measured: number }) {
  const { Rect = 'rect', Point = 'circle' } = useChartMarks()
  const {
    recipe: { chart },
    pivot,
    measure,
  } = result
  const issue = reportChartIssue(result)
  if (!pivot.rows.length || chart === 'none') return null
  if (issue)
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {issue}
      </p>
    )
  const color = (idx: number) => colors[idx % colors.length] ?? palette[idx % palette.length]
  const matrix = chart === 'matrix'
  const rows = pivot.rows.map((r, i) => ({ ...r, i })).filter((r) => !r.subtotal)
  const series = pivot.columns.map((c, i) => ({ ...c, i })).filter((c) => !c.subtotal)
  const count = series.length
  const narrow = measured > 0 && measured < 500
  const legendColumns = narrow ? 2 : 3
  const legend = count > 1 && !matrix ? Math.ceil(count / legendColumns) * 22 : 0
  const top = 22 + legend,
    left = matrix ? 148 : narrow ? 52 : 75,
    width = narrow ? (matrix ? Math.max(410, 163 + count * 66) : 410) : 720
  const inner = width - left - 15
  const legendWidth = inner / legendColumns
  const step = inner / (matrix ? count : rows.length)
  const height = matrix ? rows.length * 28 : 205
  const base = top + height
  const { marks, bounds } = buildMarks(result, rows, series)
  let { lo, hi } = bounds
  if (!Number.isFinite(lo))
    return <p className="text-xs text-muted-foreground">No measured values in this selection.</p>
  if (chart === 'bars' || chart === 'stacked') {
    lo = Math.min(lo, 0)
    hi = Math.max(hi, 0)
  }
  if (hi === lo) {
    if (!hi) hi = 1
    else {
      lo -= Math.abs(lo) * 0.1
      hi += Math.abs(hi) * 0.1
    }
  }
  const y = (v: number) => base - height * ((v - lo) / (hi - lo))
  const x = (index: number) => left + (index + 0.5) * step
  const stagger = chart === 'bars' || chart === 'box'
  const band = Math.min(56, (step * 0.8) / (stagger ? count : 1))
  const labelEvery = Math.max(1, Math.ceil(rows.length / (narrow ? 5 : 9)))
  const title = measure.label + (measure.unit ? ' (' + measure.unit + ')' : '')
  return (
    <svg
      viewBox={'0 0 ' + width + ' ' + (base + 36)}
      width={width}
      height={base + 36}
      style={{ width: '100%', minWidth: matrix ? 148 + count * 50 : 0, height: 'auto' }}
      role="group"
      aria-label={title}
      fontFamily="sans-serif"
      fontSize="12"
      fill="currentColor"
    >
      {!matrix &&
        count > 1 &&
        series.map((c, s) => (
          <g key={s}>
            <rect
              x={left + (s % legendColumns) * legendWidth}
              y={5 + Math.floor(s / legendColumns) * 22}
              width="11"
              height="11"
              rx="2"
              fill={color(s)}
            />
            <text x={left + 17 + (s % legendColumns) * legendWidth} y={15 + Math.floor(s / legendColumns) * 22}>
              {shorten(c.label, Math.floor((legendWidth - 25) / 7.5))}
              <title>{c.label}</title>
            </text>
          </g>
        ))}
      {matrix
        ? series.map((c, s) => (
            <text key={s} x={x(s)} y={15} textAnchor="middle">
              {shorten(c.label, Math.max(3, Math.floor(step / 7)))}
              <title>{c.label}</title>
            </text>
          ))
        : [0, 0.25, 0.5, 0.75, 1].map((r) => {
            const v = lo + r * (hi - lo)
            return (
              <g key={r}>
                <line x1={left} x2={width - 15} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity=".15" />
                <text x={left - 10} y={y(v) + 4} textAnchor="end">
                  {ticks.format(v)}
                </text>
              </g>
            )
          })}
      {lo < 0 && hi > 0 && !matrix && (
        <line x1={left} x2={width - 15} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".45" />
      )}
      {marks.map((group, r) => (
        <g key={r}>
          {(matrix || r % labelEvery === 0) && (
            <text
              x={matrix ? left - 8 : Math.min(width - 10 - (step * labelEvery) / 2, x(r))}
              y={matrix ? top + r * 28 + 18 : base + 22}
              textAnchor={matrix ? 'end' : 'middle'}
            >
              {shorten(rows[r].label, matrix ? 19 : Math.min(25, Math.max(4, Math.floor((step * labelEvery) / 7))))}
              <title>{rows[r].label}</title>
            </text>
          )}
          {group.map(({ cell, v, s, dist, start, name, caption }) => {
            const handle = () => onSelect?.(cell, name)
            const cx = x(r) + (stagger ? (s - (count - 1) / 2) * band : 0)
            const prev = marks[r - 1]?.[s]?.v
            const fill = color(s)
            if (v === null && !matrix && !dist) return null
            const active = onSelect && cell.indices.length > 0
            return (
              <g
                key={s}
                aria-label={name + ' · ' + caption}
                role={active ? 'button' : 'img'}
                tabIndex={active ? 0 : undefined}
                onClick={active ? handle : undefined}
                onKeyDown={
                  active
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          handle()
                        }
                      }
                    : undefined
                }
                className={
                  active
                    ? 'cursor-pointer hover:opacity-75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring'
                    : ''
                }
              >
                <title>{name + ' · ' + caption}</title>
                {matrix ? (
                  <>
                    <Rect
                      x={x(s) - step / 2 + 1}
                      y={top + r * 28}
                      width={step - 2}
                      height="26"
                      rx="3"
                      fill={fill}
                      fillOpacity={v === null ? 0 : 0.06 + 0.36 * ((v - lo) / (hi - lo))}
                    />
                    <text x={x(s)} y={top + r * 28 + 17} textAnchor="middle">
                      {v === null ? '—' : step > 124 ? result.format(v) : ticks.format(v)}
                    </text>
                  </>
                ) : dist ? (
                  <>
                    <line x1={cx} x2={cx} y1={y(dist.min)} y2={y(dist.max)} stroke={fill} strokeWidth={2} />
                    {[dist.min, dist.max].map((a, k) => (
                      <line
                        key={k}
                        x1={cx - band * 0.2}
                        x2={cx + band * 0.2}
                        y1={y(a)}
                        y2={y(a)}
                        stroke={fill}
                        strokeWidth={2}
                      />
                    ))}
                    <Rect
                      x={cx - band * 0.43}
                      y={y(dist.q3)}
                      width={band * 0.86}
                      height={Math.max(1, y(dist.q1) - y(dist.q3))}
                      stroke={fill}
                      fill={fill}
                      fillOpacity=".28"
                    />
                    <line
                      x1={cx - band * 0.43}
                      x2={cx + band * 0.43}
                      y1={y(dist.median)}
                      y2={y(dist.median)}
                      stroke="currentColor"
                      strokeWidth="2"
                    />
                    <Rect
                      x={cx - band * 0.45}
                      y={y(dist.max) - 4}
                      width={band * 0.9}
                      height={y(dist.min) - y(dist.max) + 8}
                      fill="transparent"
                    />
                  </>
                ) : v === null ? null : chart === 'lines' ? (
                  <>
                    {prev != null && (
                      <line
                        x1={x(r - 1)}
                        x2={cx}
                        y1={y(prev)}
                        y2={y(v)}
                        stroke={fill}
                        strokeWidth="2.25"
                        pointerEvents="none"
                      />
                    )}
                    <Point cx={cx} cy={y(v)} r={4} fill={fill} />
                    <circle cx={cx} cy={y(v)} r={8} fill="transparent" />
                  </>
                ) : (
                  <Rect
                    x={cx - band * 0.46}
                    y={Math.min(y(start), y(start + v))}
                    width={band * 0.92}
                    height={Math.max(v === 0 && chart === 'stacked' ? 0 : 1, Math.abs(y(start) - y(start + v)))}
                    rx={chart === 'stacked' ? 0 : 1.5}
                    fill={fill}
                  />
                )}
              </g>
            )
          })}
        </g>
      ))}
    </svg>
  )
}
