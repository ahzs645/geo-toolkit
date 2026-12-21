import type { ScaleBar } from './map-scale.js'

/** Keep the calibrated distance independent of label width, padding and corner radii. */
export function ScaleMark({ bar }: { bar: ScaleBar }) {
  return (
    <>
      <span className="block tabular-nums">{bar.label}</span>
      <span
        className="mt-0.5 block h-1.5 border-x-2 border-b-2 border-foreground"
        style={{ width: bar.pixels + 'px' }}
      />
    </>
  )
}
