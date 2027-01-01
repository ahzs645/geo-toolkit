import type { SiteBuilding } from './types.js'

/** An inclusive range. Level 1 is the lowest counted building floor. */
export interface FloorUse {
  first: number
  last: number
  use: string
}

/** Disjoint ranges in ascending order. Explicit floor counts keep assignments independent of height estimates. */
export function validateFloorUses(floors: number | null, ranges: readonly FloorUse[]) {
  if (!ranges.length) return
  if (floors === null || !Number.isSafeInteger(floors) || floors < 1)
    throw new RangeError('Set a floor count before assigning floor uses.')
  let previous = 0
  for (const range of ranges) {
    if (
      !Number.isInteger(range?.first) ||
      !Number.isInteger(range?.last) ||
      range.first <= previous ||
      range.last < range.first ||
      range.last > floors
    )
      throw new RangeError('Use ordered floor ranges within the building. Each floor can only be assigned once.')
    if (typeof range.use !== 'string' || !range.use.trim())
      throw new RangeError('Provide a use for each assigned floor range.')
    previous = range.last
  }
}

/** Classify plan views by the use assigned at ground level. */
export function groundUse(building: Pick<SiteBuilding, 'use' | 'floorUses'>) {
  const range = building.floorUses?.[0]
  return range?.first === 1 ? range.use : building.use
}

/** Allocate whole levels without expanding the building floor by floor. Unknown floors retain a ground use. */
export function buildingProgram(
  building: Pick<SiteBuilding, 'use' | 'floorUses' | 'floors'>,
  floorCount: number | null,
) {
  const ranges = building.floorUses ?? []
  validateFloorUses(building.floors, ranges)
  const levels =
    building.floors != null && Number.isSafeInteger(building.floors) && building.floors > 0
      ? building.floors
      : floorCount
  const uses = new Map<string | null, { use: string | null; floors: number | null; ground: boolean }>()
  function allocate(value: string | null, floors: number | null, ground: boolean) {
    const use = value?.trim() || null
    const key = use?.toLowerCase() ?? null
    const current = uses.get(key)
    if (current && current.floors !== null && floors !== null) current.floors += floors
    else uses.set(key, { use, floors, ground })
  }
  let first = 1
  for (const range of ranges) {
    if (range.first > first) allocate(building.use, range.first - first, first === 1)
    allocate(range.use, range.last - range.first + 1, range.first === 1)
    first = range.last + 1
  }
  if (levels === null || levels >= first)
    allocate(building.use, levels === null ? null : levels - first + 1, first === 1)
  return [...uses.values()]
}
