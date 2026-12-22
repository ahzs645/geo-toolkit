import type { ReactNode } from 'react'
import { cn } from '../utils.js'

export interface StatItem {
  label: ReactNode
  /** Shorter label for narrow tiles on phones, e.g. "Insp." for "Inspections". */
  shortLabel?: ReactNode
  value: ReactNode
  tone?: 'default' | 'danger' | 'warning' | 'success' | 'muted' | 'primary'
  /** Text values (dates, ratings) render smaller than counts and may wrap. */
  compact?: boolean
  icon?: ReactNode
  /** Shows an ellipsis in place of the value while it loads. */
  loading?: boolean
  /** A line under the label, e.g. "vs 2021" or a source note. */
  note?: ReactNode
  /** React key when `label` is not a plain string. */
  key?: string
  className?: string
  valueClassName?: string
  /**
   * Makes the tile an on/off switch, e.g. "highlight these blocks on the map".
   * A transparent button covers the tile so the `dt`/`dd` pair stays valid.
   */
  onToggle?: () => void
  /** On state for `onToggle`. */
  pressed?: boolean
  /** Accessible name for the toggle when `label` is not plain text. */
  toggleLabel?: string
  /** Classes while pressed; defaults to a primary ring. */
  pressedClassName?: string
  /** The label wraps rather than truncate, for tiles too narrow for it on one line. */
  wrapLabel?: boolean
}

const toneClasses: Record<NonNullable<StatItem['tone']>, string> = {
  default: 'text-foreground',
  danger: 'text-danger',
  warning: 'text-warning',
  success: 'text-success',
  muted: 'text-muted-foreground',
  primary: 'text-primary',
}

/**
 * Column counts that answer to the group's own width, never the window's: a 280 px sidebar on a wide
 * screen has no room for four tiles. Each track is a full share of the row while the row is wider than
 * the length in `(length - 100%)`; below it that term outgrows the share and the track becomes a half.
 * (A grid cannot ask a container query about itself.)
 */
const columnClasses = {
  sm: {
    2: 'grid-cols-2',
    3: 'grid-cols-[repeat(auto-fill,minmax(max(33.33%-0.75rem,min(50%-0.75rem,(13rem-100%)*999)),1fr))]',
    4: 'grid-cols-[repeat(auto-fill,minmax(max(25%-0.75rem,min(50%-0.75rem,(24rem-100%)*999)),1fr))]',
    5: 'grid-cols-[repeat(auto-fill,minmax(max(20%-0.75rem,min(50%-0.75rem,(30rem-100%)*999)),1fr))]',
  },
  md: {
    2: 'grid-cols-2',
    3: 'grid-cols-[repeat(auto-fill,minmax(max(33.33%-0.75rem,min(50%-0.75rem,(20rem-100%)*999)),1fr))]',
    4: 'grid-cols-[repeat(auto-fill,minmax(max(25%-0.75rem,min(50%-0.75rem,(32rem-100%)*999)),1fr))]',
    5: 'grid-cols-[repeat(auto-fill,minmax(max(20%-0.75rem,min(50%-0.75rem,(40rem-100%)*999)),1fr))]',
  },
} as const

interface StatGroupProps {
  items: readonly StatItem[]
  /**
   * `inline`: a centred row of bare numbers for sidebars.
   * `tiles`: bordered tiles for dialogs, reports and sidebar summaries.
   */
  variant?: 'inline' | 'tiles'
  /** Tile size: `sm` for dense sidebar grids, `md` for dialogs and reports. */
  size?: 'sm' | 'md'
  /** Tile text alignment. Defaults to centred for `sm`, start for `md`. */
  align?: 'start' | 'center'
  /**
   * Most tiles in a row. 3, 4 and 5 step down to 2 where the group itself is too narrow for them.
   * Omit to fit as many tiles per row as the width allows.
   */
  columns?: keyof (typeof columnClasses)['sm']
  /** Names the list for assistive technology when no heading does, e.g. "Comparison counts". */
  'aria-label'?: string
  className?: string
}

function itemKey(item: StatItem, index: number): string {
  return item.key ?? (typeof item.label === 'string' ? item.label : String(index))
}

function StatLabel({ item }: { item: StatItem }) {
  if (!item.shortLabel) return <>{item.label}</>
  return (
    <>
      <span className="workspace-sm:hidden">{item.shortLabel}</span>
      <span className="workspace-max-sm:hidden">{item.label}</span>
    </>
  )
}

/** One stat tile. Must sit inside a `<dl>`; `StatGroup` and `StatTile` provide one. */
export function StatTileBody({
  item,
  size = 'md',
  align = size === 'sm' ? 'center' : 'start',
}: {
  item: StatItem
  size?: 'sm' | 'md'
  align?: 'start' | 'center'
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col-reverse rounded-lg border border-border',
        size === 'sm' ? 'bg-background p-2' : 'bg-muted/40 px-2 py-2 workspace-sm:px-3',
        align === 'center' && 'items-center text-center',
        item.onToggle && 'relative transition-colors hover:bg-muted/60',
        item.onToggle && item.pressed && (item.pressedClassName ?? 'border-primary bg-primary/5 ring-1 ring-primary'),
        item.className,
      )}
    >
      {item.onToggle && (
        <button
          type="button"
          aria-pressed={!!item.pressed}
          aria-label={item.toggleLabel ?? (typeof item.label === 'string' ? item.label : undefined)}
          onClick={item.onToggle}
          className="absolute inset-0 z-[1] cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      )}
      {/* Uppercase only for md tiles from sm up: tracked capitals overflow a quarter-width phone tile. */}
      {/* The label truncates in narrow tiles; the full text stays a hover away. */}
      <dt
        className={cn(
          'max-w-full text-xs text-muted-foreground',
          item.wrapLabel ? 'text-balance' : 'truncate',
          size === 'md' && 'workspace-sm:uppercase workspace-sm:tracking-wide',
        )}
        title={typeof item.label === 'string' ? item.label : undefined}
      >
        <StatLabel item={item} />
      </dt>
      <dd
        className={cn(
          'max-w-full font-bold tabular-nums',
          size === 'sm'
            ? 'text-sm'
            : // Counts stay on one line; text values (a connection size, a
              // date) wrap rather than lose their ending to an ellipsis.
              item.compact
              ? 'text-base leading-tight workspace-sm:text-lg'
              : 'truncate text-lg workspace-sm:text-2xl',
          toneClasses[item.tone ?? 'default'],
          item.valueClassName,
        )}
      >
        {item.loading ? '...' : item.value}
      </dd>
      {item.icon && (
        <dd className={cn('mb-0.5 flex text-primary', align === 'center' && 'justify-center')} aria-hidden="true">
          {item.icon}
        </dd>
      )}
      {/* A dl entry is its term, then its descriptions: the note is the last description in source order, and
          `-order-1` draws it under the label in the reversed column. */}
      {item.note && <dd className="-order-1 text-2xs leading-snug text-muted-foreground">{item.note}</dd>}
    </div>
  )
}

/**
 * Headline numbers, shared by map sidebars, dialogs and reports. This is the
 * one stat component: `StatGrid`/`StatTile` in map-panels are thin wrappers
 * kept for existing call sites.
 */
export function StatGroup({
  items,
  variant = 'inline',
  size = 'md',
  align,
  columns,
  'aria-label': ariaLabel,
  className,
}: StatGroupProps) {
  if (variant === 'tiles') {
    return (
      <dl
        aria-label={ariaLabel}
        className={cn(
          'grid',
          columns ? columnClasses[size][columns] : 'grid-cols-[repeat(auto-fit,minmax(4.75rem,1fr))]',
          size === 'sm' ? 'gap-2' : 'gap-1.5 workspace-sm:gap-3',
          className,
        )}
      >
        {items.map((item, index) => (
          <StatTileBody key={itemKey(item, index)} item={item} size={size} align={align} />
        ))}
      </dl>
    )
  }

  return (
    // So a narrow sidebar never scrolls sideways: a label wraps (balanced) once
    // the row is wider than its column, and values, which stay on one line,
    // step down in a narrow row. The row is a size container (it takes its
    // parent's full width), and the step is a zoom so it scales a page's own
    // `valueClassName` size rather than replacing it. Items align by their tops
    // so a two-line label does not lift its value out of the row.
    <dl
      aria-label={ariaLabel}
      className={cn('flex items-start justify-around gap-2 text-center [container-type:inline-size]', className)}
    >
      {items.map((item, index) => (
        <div key={itemKey(item, index)} className={cn('flex flex-col-reverse', item.className)}>
          <dt className="text-balance text-xs leading-tight text-muted-foreground">
            <StatLabel item={item} />
          </dt>
          <dd
            className={cn(
              'whitespace-nowrap text-base font-bold tabular-nums workspace-desktop:text-lg',
              '[@container(min-width:14rem)_and_(max-width:18rem)]:[zoom:0.8] [@container(max-width:14rem)]:[zoom:0.7]',
              toneClasses[item.tone ?? 'default'],
              item.valueClassName,
            )}
          >
            {item.loading ? '...' : item.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}
