import { cameraOnBounds, cameraScale, type PageCamera } from './camera.js'
import { pointsPer, type PageUnit } from './page.js'

/* A map series: one page for each feature of an index layer. */

const plain = new Intl.Collator('en', { numeric: false, sensitivity: 'base' })
/** The features in the order of their pages, by number: those without a value first, as a sort in a table puts them. */
export function seriesOrder(values: readonly unknown[], descending = false): number[] {
  const none = (value: unknown) => value === null || value === undefined || value === ''
  const compare = (a: unknown, b: unknown) =>
    none(a) || none(b)
      ? Number(none(b)) - Number(none(a))
      : typeof a === 'number' && typeof b === 'number'
        ? a - b
        : a instanceof Date && b instanceof Date
          ? a.getTime() - b.getTime()
          : plain.compare(String(a), String(b))
  return values
    .map((_, i) => i)
    .sort((a, b) => (descending ? compare(values[b], values[a]) : compare(values[a], values[b])) || a - b)
}

export type SeriesFit =
  | {
      type: 'best'
      margin: number
      /**
       * Of the margin on each side. 100 percent on both sides together is as wide as the feature. `map` is metres on
       * the ground, the others are on the page.
       */
      unit: 'percent' | 'map' | PageUnit
      /** The scale goes up to a whole number of these. */
      roundTo?: number
    }
  | { type: 'center'; scale: number }
/**
 * The camera of a page: on the feature's bounds, [west, south, east, north], with a margin or at a scale. A point has
 * no size to fit, so it takes `otherwise`, the scale to use then.
 */
export function seriesCamera(
  bounds: readonly number[],
  frame: { width: number; height: number },
  fit: SeriesFit,
  otherwise = 10_000,
): PageCamera {
  if (fit.type === 'center') return cameraOnBounds(bounds, frame, fit.scale)
  if (bounds[0] === bounds[2] && bounds[1] === bounds[3]) return cameraOnBounds(bounds, frame, otherwise)
  const { margin, unit, roundTo } = fit
  const onPage = unit === 'in' || unit === 'mm' ? margin * pointsPer[unit] * 2 : 0
  const share = unit === 'percent' ? 1 + margin / 100 : 1
  const room = {
    width: Math.max(1, frame.width - onPage) / share,
    height: Math.max(1, frame.height - onPage) / share,
  }
  // As large as it fits, for each side by itself: a margin in metres takes more of the page at a larger scale.
  const metres = unit === 'map' ? margin * 2 : 0
  const metresPerPoint = 0.0254 / 72
  const [w, s, e, n] = bounds
  const wide = cameraScale(cameraOnBounds([w, s, e, n], { width: room.width, height: Infinity }))
  const tall = cameraScale(cameraOnBounds([w, s, e, n], { width: Infinity, height: room.height }))
  const exact = Math.max(wide + metres / (room.width * metresPerPoint), tall + metres / (room.height * metresPerPoint))
  return cameraOnBounds(bounds, frame, roundTo ? Math.ceil(exact / roundTo - 1e-9) * roundTo : exact)
}

/** Pages as they are typed: "9, 5-7, 2" is page 9 first, then 5, 6 and 7, and 2 last. Null for anything else. */
export function pageRange(text: string, count: number): number[] | null {
  const pages: number[] = []
  for (const part of text.split(',')) {
    const found = /^\s*(\d+)\s*(?:[-–]\s*(\d+)\s*)?$/.exec(part)
    if (!found) return null
    const [from, to] = [Number(found[1]), Number(found[2] ?? found[1])]
    if (from < 1 || to > count || from > count || to < 1) return null
    for (let page = from; ; page += from <= to ? 1 : -1) {
      pages.push(page)
      if (page === to) break
    }
  }
  return pages
}
