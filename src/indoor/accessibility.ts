// SPDX-License-Identifier: Apache-2.0
// Modified from OpenIndoorMaps visitor walking rules. See NOTICE-OpenIndoorMaps.md.
export type IndoorProfile = 'walk' | 'nosteps' | 'strict'
export type IndoorPoint2 = readonly [number, number]
export interface IndoorConnector {
  id: string
  nativeId?: string
  uncertain?: boolean
  gradePercent?: number
  gapMm?: number
  widthMetres?: number
}
export interface IndoorLink {
  from: number
  to: number
  metres: number
  kind: 'walk' | 'door' | 'opening' | 'stairs' | 'local-steps' | 'ramp' | 'elevator' | 'sill' | 'escalator'
  /** Permission, staff and authoring-only links must never be marked public. */
  access: 'public' | 'closed'
  measuredOnly?: boolean
  via?: readonly IndoorPoint2[]
  thresholdMm?: number
  connector?: IndoorConnector
  /** Both endpoint door IDs and any site-specific closure tags. */
  tags?: readonly string[]
  sourceIndex?: number
}
export interface IndoorPolicy {
  strictExclusions: readonly string[]
  maxGradePercent: number
  maxGapMm: number
  minWidthMetres: number
}
export interface IndoorPreferences {
  mode: IndoorProfile
  closed?: readonly string[]
  avoidSills?: boolean
  measured?: boolean
}
export function indoorLinkFilter(policy: IndoorPolicy, preferences: IndoorPreferences, allowUncertain: boolean) {
  const { mode, closed = [], measured = false, avoidSills = false } = preferences
  const { maxGradePercent, maxGapMm, minWidthMetres } = policy
  if (
    !['walk', 'nosteps', 'strict'].includes(mode) ||
    typeof measured !== 'boolean' ||
    typeof avoidSills !== 'boolean' ||
    !Array.isArray(closed) ||
    !closed.every((c) => typeof c === 'string') ||
    ![maxGradePercent, maxGapMm, minWidthMetres].every((x) => Number.isFinite(x) && x >= 0)
  )
    throw new RangeError('Invalid indoor walking preferences')
  const blocked = new Set(closed)
  const strict = mode === 'strict'
  const excluded = new Set(policy.strictExclusions)
  return (edge: IndoorLink) => {
    if (edge.access !== 'public' || (edge.measuredOnly && (!measured || mode !== 'walk'))) return false
    if (edge.tags?.some((id) => blocked.has(id) || (strict && excluded.has(id)))) return false
    if ((avoidSills || strict) && ((edge.thresholdMm ?? 0) > 0 || edge.kind === 'sill')) return false
    if (mode !== 'walk' && ['stairs', 'escalator', 'local-steps', 'sill'].includes(edge.kind)) return false
    const h = edge.connector
    if (
      h &&
      (blocked.has(edge.kind) ||
        blocked.has(h.id) ||
        (h.nativeId != null && blocked.has(h.nativeId)) ||
        (h.uncertain && (strict || !allowUncertain)))
    )
      return false
    if (strict && edge.kind === 'ramp') {
      if (!h || h.gradePercent == null || h.widthMetres == null || h.gapMm == null) return false
      return (
        [h.gradePercent, h.widthMetres, h.gapMm].every((x) => Number.isFinite(x) && x >= 0) &&
        h.gradePercent <= maxGradePercent &&
        h.widthMetres >= minWidthMetres &&
        h.gapMm <= maxGapMm
      )
    }
    return true
  }
}
