import { useId, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '../utils.js'
import { DialogShell, type DialogShellProps } from './dialog-shell.js'
import { DialogClose } from './dialog.js'

type RecordDialogProps = Omit<DialogShellProps, 'footer' | 'onClose'> & {
  onClose: () => void
  /** Attribution shown in the footer, e.g. "Northern Health Authority HealthSpace". */
  source?: ReactNode
  sourceHref?: string
  sourceLinkLabel?: string
  /** Extra footer buttons placed before the source link, e.g. "Download report". */
  footerActions?: ReactNode
  /** Footer content on the left in place of the attribution, e.g. pagination. */
  footerStart?: ReactNode
}

/**
 * The shared layout for "one record, its history, and where the data came
 * from" dialogs: `DialogShell` plus a footer with attribution, the source
 * link and Close.
 */
export function RecordDialog({
  source,
  sourceHref,
  sourceLinkLabel = 'View source',
  footerActions,
  footerStart,
  onClose,
  ...props
}: RecordDialogProps) {
  return (
    <DialogShell
      {...props}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2 workspace-sm:flex-row workspace-sm:items-center workspace-sm:justify-between workspace-sm:gap-3">
          {footerStart ?? (source && <div className="text-xs text-muted-foreground">Data from {source}</div>)}
          {/* The source link takes the spare width so its longer label never wraps beside Close. */}
          <div
            className={cn(
              'grid gap-2 workspace-sm:ml-auto workspace-sm:flex workspace-sm:gap-3',
              sourceHref || footerActions ? 'grid-cols-[1fr_auto]' : 'grid-cols-1',
            )}
          >
            {(footerActions || sourceHref) && (
              <div className="flex min-w-0 gap-2 workspace-sm:gap-3 [&>*]:flex-1 workspace-sm:[&>*]:flex-none">
                {footerActions}
                {sourceHref && (
                  <a
                    href={sourceHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center justify-center whitespace-nowrap rounded-lg border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
                  >
                    {sourceLinkLabel}
                  </a>
                )}
              </div>
            )}
            <DialogClose
              type="button"
              className="inline-flex items-center justify-center rounded-lg border border-input bg-secondary px-4 py-2 text-sm font-medium text-secondary-foreground transition-colors hover:bg-accent"
            >
              Close
            </DialogClose>
          </div>
        </div>
      }
    />
  )
}

/** The whole body when a record has nothing to show, instead of a page of zeros. */
export function RecordEmptyState({
  title,
  description,
  children,
  className,
}: {
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('mx-auto max-w-sm py-8 text-center', className)}>
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      {children && <div className="mt-4 flex justify-center">{children}</div>}
    </div>
  )
}

/**
 * One dated entry in a record's history (an inspection, a report, a sample): what it is, then a line
 * of facts. With `children` the entry opens in place, so the rest of the history stays in view;
 * without them it is a plain row with nothing to press.
 */
export function RecordEntry({
  title,
  meta,
  marker,
  aside,
  defaultOpen = false,
  children,
  className,
}: {
  title: ReactNode
  /** The line under the title, e.g. "Routine · 3 violations". */
  meta?: ReactNode
  /** A small mark before the title, e.g. a status dot. Give it text for screen readers when its colour means something. */
  marker?: ReactNode
  /** Short text on the right, e.g. a date. */
  aside?: ReactNode
  /** Starts open; the reader's own choice holds after that. */
  defaultOpen?: boolean
  children?: ReactNode
  className?: string
}) {
  const [open, setOpen] = useState(defaultOpen)
  const contentId = useId()
  const expandable = children != null && children !== false
  const heading = (
    <>
      {marker && <span className="flex h-5 shrink-0 items-center">{marker}</span>}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-5 text-foreground">{title}</span>
        {meta && <span className="mt-0.5 block text-xs text-muted-foreground">{meta}</span>}
      </span>
      {aside && <span className="shrink-0 text-xs leading-5 text-muted-foreground">{aside}</span>}
    </>
  )
  const headingClass = 'flex w-full items-start gap-3 px-3 py-2.5 text-left workspace-sm:px-4'

  return (
    <div data-record-entry="" className={cn('rounded-lg border border-border bg-background', className)}>
      {expandable ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => setOpen((value) => !value)}
          className={cn(
            headingClass,
            'rounded-lg transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          )}
        >
          {heading}
          <ChevronDown
            aria-hidden="true"
            className={cn('mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
          />
        </button>
      ) : (
        <div className={headingClass}>{heading}</div>
      )}
      {expandable && (
        <div id={contentId} hidden={!open} className="border-t border-border px-3 workspace-sm:px-4">
          {children}
        </div>
      )}
    </div>
  )
}
