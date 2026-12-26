import type { Position } from 'geojson'

/** How far along a segment, from 0 to 1, the place nearest to a point is, and how far the point is from it. */
export function alongSegment(p: Position, a: Position, b: Position): { t: number; away: number } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
  return { t, away: Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]) }
}
