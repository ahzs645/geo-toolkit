import { useRef, useState, type KeyboardEvent } from 'react'
import { cn } from '../utils.js'
import {
  consequenceNames,
  consequenceWords,
  likelihoodWords,
  type RiskLevel,
  type RiskPosition,
} from '../calculations/watch.js'
import { LEVEL_COLORS, LevelMark } from './level-mark.js'

export interface RiskMatrixItem extends RiskPosition {
  id: string
  label: string
  /** Where or which one: said with the label, so two of a name can be told apart. */
  detail?: string
  level: RiskLevel
  /** Drawn in outline: someone has it in hand. */
  handled?: boolean
}

export interface RiskMatrixProps {
  items: readonly RiskMatrixItem[]
  selectedId?: string | null
  onSelect?: (id: string) => void
  colors?: Record<RiskLevel, string>
  /** Least height of a row, in pixels. A fuller cell grows. */
  rowHeight?: number
  label?: string
  className?: string
}

/** Top row first, the way it is read. */
const ROWS = [0.95, 0.7, 0.5, 0.2, 0.05].map(likelihoodWords)

/**
 * Likelihood against consequence, in words. Both are judged in bands, so a risk is placed in its cell and nowhere
 * finer: marks stand side by side in it and never cover or push each other out. One Tab stop; arrows move between
 * the marks.
 */
export function RiskMatrix(props: RiskMatrixProps) {
  const { items, selectedId, onSelect, colors = LEVEL_COLORS, rowHeight = 56, label = 'Risk matrix', className } = props
  const box = useRef<HTMLDivElement>(null)
  const [pointed, setPointed] = useState<string | null>(null)
  const cells = ROWS.map((row) =>
    consequenceNames.map((column) =>
      items.filter((item) => likelihoodWords(item.likelihood) === row && consequenceWords(item.consequence) === column),
    ),
  )
  const order = cells.flat(2)
  const entry = order.some((item) => item.id === selectedId) ? selectedId : order[0]?.id
  const shown = order.find((item) => item.id === (pointed ?? selectedId))
  const move = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    if (!step) return
    const marks = [...(box.current?.querySelectorAll('button') ?? [])]
    const to = marks[marks.indexOf(event.target as HTMLButtonElement) + step]
    if (!to) return
    event.preventDefault()
    to.focus()
  }
  return (
    <div ref={box} role="group" aria-label={label} className={cn('text-2xs', className)} onKeyDown={move}>
      <div className="grid grid-cols-[4.5rem_repeat(5,minmax(0,1fr))] gap-0.5 sm:grid-cols-[7rem_repeat(5,minmax(0,1fr))]">
        {cells.map((row, i) => (
          <div key={ROWS[i]} className="contents">
            <div className="flex items-center pr-2 text-muted-foreground">{ROWS[i]}</div>
            {row.map((cell, column) => (
              <div
                key={consequenceNames[column]}
                className="flex flex-wrap content-center items-center justify-center rounded-sm bg-muted/50"
                style={{ minHeight: rowHeight }}
              >
                {cell.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={`${item.label}${item.detail ? `, ${item.detail}` : ''}: ${ROWS[i].toLowerCase()}, ${consequenceNames[column].toLowerCase()} consequence, ${item.level} now`}
                    aria-pressed={selectedId === item.id}
                    tabIndex={item.id === entry ? 0 : -1}
                    onClick={() => onSelect?.(item.id)}
                    onPointerEnter={() => setPointed(item.id)}
                    onPointerLeave={() => setPointed(null)}
                    onFocus={() => setPointed(item.id)}
                    onBlur={() => setPointed(null)}
                    className={cn(
                      'grid size-7 place-items-center rounded-md outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
                      selectedId === item.id && 'bg-accent ring-1 ring-foreground/70',
                    )}
                  >
                    <LevelMark level={item.level} colors={colors} hollow={item.handled} size={13} />
                  </button>
                ))}
              </div>
            ))}
          </div>
        ))}
        <div />
        {consequenceNames.map((name) => (
          <div key={name} className="truncate pt-1 text-center text-muted-foreground">
            {name}
          </div>
        ))}
      </div>
      <p className="mt-2 min-h-4 truncate text-xs" aria-hidden="true">
        {shown && (
          <>
            <b className="font-medium">{shown.label}</b>{' '}
            {shown.detail && <span className="text-muted-foreground">{shown.detail}</span>}
          </>
        )}
      </p>
    </div>
  )
}
