import type { StudyBuilding } from './types.js'

/** A cohort of surviving records with the same source year, plus the running totals. */
export interface BuildingYear {
  year: number
  count: number
  footprintM2: number
  cumulativeCount: number
  cumulativeFootprintM2: number
}

/** Sum individual clipped areas, including overlaps. A missing date is never imputed. */
export function buildingTimeline(buildings: readonly Pick<StudyBuilding, 'year' | 'footprintM2'>[]) {
  const years = new Map<number, BuildingYear>()
  let footprintM2 = 0
  let undatedCount = 0
  for (const { year, footprintM2: area } of buildings) {
    if (!Number.isFinite(area) || area <= 0) continue
    footprintM2 += area
    if (year == null || !Number.isInteger(year) || year < 1 || year > 9999) {
      undatedCount++
      continue
    }
    const row = years.get(year) ?? { year, count: 0, footprintM2: 0, cumulativeCount: 0, cumulativeFootprintM2: 0 }
    row.count++
    row.footprintM2 += area
    years.set(year, row)
  }
  const cohorts = [...years.values()].sort((a, b) => a.year - b.year)
  let count = 0
  let datedM2 = 0
  for (const row of cohorts) {
    count += row.count
    datedM2 += row.footprintM2
    row.cumulativeCount = count
    row.cumulativeFootprintM2 = datedM2
  }
  return {
    cohorts,
    undatedCount,
    footprintM2,
    datedShare: footprintM2 ? Math.min(1, datedM2 / footprintM2) : null,
  }
}
