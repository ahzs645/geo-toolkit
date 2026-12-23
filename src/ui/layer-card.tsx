import type { ReactNode } from 'react'
import { cn } from '../utils.js'
import { inertProps } from './inert-props.js'

export interface LayerCardProps {
  /** A picture of the layer: a small still map, a photo. Hidden from a screen reader and never focused. */
  picture?: ReactNode
  /** The picture's height, as a class. Default `h-44`. */
  pictureClassName?: string
  icon?: ReactNode
  title: ReactNode
  /** The layer's colours, usually a `KeySwatch` with its end labels. */
  keySwatch?: ReactNode
  description?: ReactNode
  /** Short facts, in order: what it shows, who publishes it, how often. One without a value is left out. */
  facts?: readonly { label: string; value: ReactNode }[]
  /** Anything under the facts: a legend, a caution, a link. */
  children?: ReactNode
  className?: string
}

/**
 * What a layer is before it is turned on: a picture, its name and key, what it shows and where it comes
 * from. Put it in a card beside a hovered row, or in a pane beside a search. It draws no border of its own.
 */
export function LayerCard({
  picture,
  pictureClassName = 'h-44',
  icon,
  title,
  keySwatch,
  description,
  facts = [],
  children,
  className,
}: LayerCardProps) {
  const said = facts.filter(({ value }) => value != null && value !== '')
  return (
    <div className={cn('flex min-h-0 flex-col text-sm', className)} data-testid="layer-preview">
      {picture != null && (
        <div
          className={cn('relative shrink-0 overflow-hidden bg-muted', pictureClassName)}
          aria-hidden="true"
          {...inertProps(true)}
        >
          {picture}
        </div>
      )}
      <div className="min-h-0 space-y-3 overflow-y-auto p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {icon}
          <h3 className="flex-1 text-base font-semibold">{title}</h3>
          {keySwatch}
        </div>
        {description != null && <p className="text-muted-foreground">{description}</p>}
        {said.length > 0 && (
          <dl className="border-t border-border pt-2 text-xs">
            {said.map(({ label, value }) => (
              <div key={label} className="flex gap-3 py-1">
                <dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 flex-1">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {children}
      </div>
    </div>
  )
}
