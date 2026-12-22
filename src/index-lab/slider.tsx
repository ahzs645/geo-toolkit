import * as React from 'react'
import * as SliderPrimitive from '@radix-ui/react-slider'

import { cn } from '../utils.js'

export interface SliderProps extends React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root> {
  /** Names for the thumbs of a range, in order. Without them each takes the slider's own name. */
  thumbLabels?: readonly string[]
  /** What a thumb's value reads as, e.g. `km 12.5`. */
  formatValue?: (value: number) => string
}

/** One thumb, or one for each number of `value` or `defaultValue`: two make a range. */
const Slider = React.forwardRef<React.ElementRef<typeof SliderPrimitive.Root>, SliderProps>(
  ({ className, thumbLabels, formatValue, ...props }, ref) => (
    <SliderPrimitive.Root
      ref={ref}
      className={cn('relative flex w-full touch-none select-none items-center', className)}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-primary/20">
        <SliderPrimitive.Range className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      {/* The thumb keeps a 44px hit area via the ::after overlay so touch users can grab it. */}
      {(props.value ?? props.defaultValue ?? [0]).map((value, i) => (
        <SliderPrimitive.Thumb
          key={i}
          aria-label={thumbLabels?.[i] ?? props['aria-label']}
          aria-labelledby={thumbLabels ? undefined : props['aria-labelledby']}
          aria-valuetext={formatValue?.(value)}
          className="relative block h-5 w-5 rounded-full border border-primary/50 bg-background shadow transition-colors after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        />
      ))}
    </SliderPrimitive.Root>
  ),
)
Slider.displayName = SliderPrimitive.Root.displayName

export { Slider }
