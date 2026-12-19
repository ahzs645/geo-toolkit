/** The portion of a scroll interval during which its view changes (fractions, not pixels). */
export type StoryTransition = readonly [start: number, end: number]

/** Fractional scene index. The same scroll position always gives the same result, in either direction. */
export function storyProgress(y: number, stops: readonly number[], transitions?: readonly StoryTransition[]): number {
  if (!Number.isFinite(y) || !stops.length || stops.some((v, i) => !Number.isFinite(v) || (i > 0 && v <= stops[i - 1])))
    throw new RangeError('Expected finite, increasing story positions.')
  if (
    transitions &&
    (transitions.length !== stops.length - 1 || transitions.some(([a, b]) => !(a >= 0 && b <= 1 && a < b)))
  )
    throw new RangeError('Expected a transition interval within [0,1] for each pair of stops.')
  if (y <= stops[0]) return 0
  const end = stops.findIndex((v) => v > y)
  if (end < 0) return stops.length - 1
  const i = end - 1
  const [a, b] = transitions?.[i] ?? [0, 1]
  const t = Math.max(0, Math.min(1, ((y - stops[i]) / (stops[end] - stops[i]) - a) / (b - a)))
  return i + t * t * (3 - 2 * t)
}

export interface StoryScrollOptions {
  /** Measure absolute stop positions in CSS pixels in the document. */
  measure: () => readonly number[]
  update: (progress: number) => void
  observe?: readonly Element[]
  transitions?: readonly StoryTransition[]
}

/** Observe ordinary page scrolling without trapping a wheel, pointer or keyboard.
 * Call follow() after mounting or go(index, 'instant') to restore a link. */
export function bindStoryScroll({ measure, update, observe = [], transitions }: StoryScrollOptions) {
  let last: number | undefined
  function follow() {
    const value = storyProgress(window.scrollY, measure(), transitions)
    if (value === last) return
    last = value
    update(value)
  }
  const resize = new ResizeObserver(follow)
  for (const node of observe) resize.observe(node)
  window.addEventListener('scroll', follow, { passive: true })
  window.addEventListener('resize', follow)
  return {
    follow,
    go(index: number, behavior: ScrollBehavior = 'smooth') {
      const stops = measure()
      if (!Number.isInteger(index) || index < 0 || index >= stops.length) throw new RangeError('Unknown story stop.')
      window.scrollTo({ top: stops[index], behavior })
      if (behavior === 'instant') follow()
    },
    dispose() {
      resize.disconnect()
      window.removeEventListener('scroll', follow)
      window.removeEventListener('resize', follow)
    },
  }
}
