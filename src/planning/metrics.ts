import { buildingProgram } from './program.js'
import type { SiteBuilding, StudyBuilding } from './types.js'

export { siteLineLengthM } from './metricsLines.js'

/** Supplied floors take priority. A height-derived estimate has at least one floor. */
export function buildingFloorCount(
  building: Pick<SiteBuilding, 'floors' | 'heightM'>,
  floorHeightM: number,
): number | null {
  const { floors, heightM } = building
  if (positive(floors) && Number.isInteger(floors)) return floors
  if (!positive(heightM) || !positive(floorHeightM)) return null
  const estimate = Math.round(heightM / floorHeightM)
  return Number.isFinite(estimate) ? Math.max(1, estimate) : null
}

function positive(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0
}

export interface BuildingUseSummary {
  use: string | null
  count: number
  footprintM2: number
  /** Subtotal for records with supplied or estimable floors. */
  floorAreaM2: number
  missingFloors: number
}

export interface BuildingSummary extends Omit<BuildingUseSummary, 'use'> {
  /** Sum of clipped footprints divided by site area. Overlaps count per record. */
  coverage: number | null
  /** Supported floor area divided by site area. Null when every record lacks floor data. */
  far: number | null
  knownFloors: number
  estimatedFloors: number
  /** Footprint-weighted mean floors over records contributing to floor area. */
  layers: number | null
  heightCount: number
  meanHeightM: number | null
  maxHeightM: number | null
  /** A record contributes once per use, and its footprint only to the ground use. */
  byUse: BuildingUseSummary[]
  /** Normalized Shannon entropy among the named uses with positive floor area. */
  mix: number | null
}

function buildingUseMix(groups: BuildingUseSummary[]): number | null {
  const areas = groups.filter((group) => group.use !== null && group.floorAreaM2 > 0).map((g) => g.floorAreaM2)
  if (!areas.length) return null
  if (areas.length === 1) return 0
  const sum = areas.reduce((total, area) => total + area, 0)
  let entropy = 0
  for (const area of areas) {
    const share = area / sum
    entropy -= share * Math.log(share)
  }
  return Math.min(1, entropy / Math.log(areas.length))
}

/** The host clips each footprint to the site first. Only positive finite intersections contribute. */
export function summarizeBuildings(
  buildings: readonly StudyBuilding[],
  areaM2: number,
  floorHeightM: number,
): BuildingSummary {
  const uses = new Map<string | null, BuildingUseSummary>()
  let count = 0
  let footprintM2 = 0
  let floorAreaM2 = 0
  let supportedM2 = 0
  let knownFloors = 0
  let estimatedFloors = 0
  let heightCount = 0
  let heightSum = 0
  let maxHeightM = 0

  for (const building of buildings) {
    const { footprintM2: area, heightM } = building
    if (!positive(area)) continue
    count++
    footprintM2 += area
    const floors = buildingFloorCount(building, floorHeightM)
    for (const part of buildingProgram(building, floors)) {
      const key = part.use?.toLowerCase() ?? null
      const group = uses.get(key) ?? { use: part.use, count: 0, footprintM2: 0, floorAreaM2: 0, missingFloors: 0 }
      group.count++
      if (part.ground) group.footprintM2 += area
      if (part.floors === null) group.missingFloors++
      else group.floorAreaM2 += area * part.floors
      uses.set(key, group)
    }
    if (floors !== null) {
      if (positive(building.floors) && Number.isInteger(building.floors)) knownFloors++
      else estimatedFloors++
      supportedM2 += area
      floorAreaM2 += area * floors
    }
    if (positive(heightM)) {
      heightCount++
      heightSum += heightM
      maxHeightM = Math.max(maxHeightM, heightM)
    }
  }
  const byUse = [...uses.values()].sort((a, b) => b.footprintM2 - a.footprintM2)
  return {
    count,
    footprintM2,
    floorAreaM2,
    coverage: positive(areaM2) ? footprintM2 / areaM2 : null,
    far: positive(areaM2) && (!count || supportedM2) ? floorAreaM2 / areaM2 : null,
    knownFloors,
    estimatedFloors,
    missingFloors: count - knownFloors - estimatedFloors,
    layers: supportedM2 ? floorAreaM2 / supportedM2 : null,
    heightCount,
    meanHeightM: heightCount ? heightSum / heightCount : null,
    maxHeightM: heightCount ? maxHeightM : null,
    byUse,
    mix: buildingUseMix(byUse),
  }
}
