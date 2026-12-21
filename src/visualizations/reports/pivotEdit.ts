import { allowedAggregations, pivotLimits, type PivotSpec } from './pivot.js'
import type { ReportField } from './types.js'

export type PivotTarget = 'rows' | 'columns' | 'measure'

export const isNested = (spec: PivotSpec) => spec.rows.length > 1 || spec.columns.length > 1

export function canPlace(spec: PivotSpec, target: PivotTarget, key: string) {
  return target === 'measure' || spec[target].length < pivotLimits.levels || spec[target].includes(key)
}

/** Both pointer and keyboard placement share this transition. A measure may also be grouped. */
export function placeField(
  spec: PivotSpec,
  field: ReportField,
  target: PivotTarget | 'remove',
  index?: number,
): PivotSpec {
  const { key } = field
  if (target === 'measure') {
    const choices = allowedAggregations(field)
    const aggregation = choices.includes(spec.aggregation) ? spec.aggregation : choices[0]
    return { ...spec, measure: key, aggregation, subtotals: aggregation !== 'single' && !!spec.subtotals }
  }
  if (target !== 'remove' && !canPlace(spec, target, key)) return spec
  const next = {
    ...spec,
    rows: spec.rows.filter((name) => name !== key),
    columns: spec.columns.filter((name) => name !== key),
  }
  if (target !== 'remove') next[target].splice(index ?? next[target].length, 0, key)
  if (!isNested(next)) next.subtotals = false
  return next
}
