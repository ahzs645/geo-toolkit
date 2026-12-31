/** One observed footprint, including cells left without terrain. No-data outside it is excluded. */
export interface GroundCounts {
  measured: number
  interpolated: number
  /** Prefer this count to areas rounded for display. */
  footprint?: number
  /** For older products which expose only the combined percentage and two counts. */
  supportedPercent?: number
}

export interface GroundCoverage {
  measured: { cells: number; percent: number }
  interpolated: { cells: number; percent: number }
  missing: { cells: number | null; percent: number }
  footprint: number | null
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

/** The missing count stays unknown when the denominator would have to be inferred. */
export function groundCoverage(input: GroundCounts): GroundCoverage | null {
  const { measured, interpolated, footprint, supportedPercent } = input
  const valid = measured + interpolated
  if (!count(measured) || !count(interpolated) || !count(valid)) return null
  let percent: number
  if (footprint !== undefined) {
    if (!count(footprint) || !footprint || valid > footprint) return null
    percent = (valid / footprint) * 100
  } else {
    if (
      supportedPercent === undefined ||
      !Number.isFinite(supportedPercent) ||
      supportedPercent < 0 ||
      supportedPercent > 100 ||
      (valid === 0 && supportedPercent !== 0)
    )
      return null
    percent = supportedPercent
  }
  return {
    measured: { cells: measured, percent: valid ? (measured / valid) * percent : 0 },
    interpolated: { cells: interpolated, percent: valid ? (interpolated / valid) * percent : 0 },
    missing: { cells: footprint === undefined ? null : footprint - valid, percent: 100 - percent },
    footprint: footprint ?? null,
  }
}

/** Aligned grids in the same order. A measured ground cell has zero distance.
 * The caller maps file-specific no-data values to NaN before calling. */
export function groundCoverageFromGrids(
  distance: ArrayLike<number>,
  terrain: ArrayLike<number>,
): GroundCoverage | null {
  if (distance.length !== terrain.length) throw Error('Ground grids have different sizes')
  let footprint = 0,
    measured = 0,
    interpolated = 0
  for (let i = 0; i < distance.length; i++) {
    const d = distance[i]
    if (!Number.isFinite(d) || d < 0) continue
    footprint++
    if (!Number.isFinite(terrain[i])) continue
    if (d === 0) measured++
    else interpolated++
  }
  return groundCoverage({ footprint, measured, interpolated })
}

export type SurveyGoal = 'terrain' | 'canopy' | 'buildings' | 'streaming'
export interface SurveyEvidence {
  format: 'las' | 'laz' | 'copc' | 'ept' | 'copc-index'
  points?: number
  bytes?: number
  /** Only complete, original class counts. Omit for an unclassified header or a preview. */
  classes?: Readonly<Record<string, number>>
  crs?: string
  verticalDatum?: string
  horizontalUnit?: string
  acquired?: string
  sourceHash?: string
  cellMetres?: number
  coverage?: GroundCoverage
}

/** A missing class table is different from a known table with no ground. */
export function surveyClasses(classes: unknown, points?: number): Record<string, number> | undefined {
  if (!classes || typeof classes !== 'object' || Array.isArray(classes)) return undefined
  const result: Record<string, number> = {}
  let sum = 0
  for (const [key, n] of Object.entries(classes)) {
    if (!/^(0|[1-9]\d{0,2})$/.test(key) || Number(key) > 255 || !count(n)) return undefined
    result[key] = n
    sum += n
  }
  if (!count(sum) || sum === 0 || (points !== undefined && sum !== points)) return undefined
  return result
}

/** Deterministic, read-only guidance. Nothing is uploaded, classified or written. */
export function surveyPlan(evidence: SurveyEvidence, goal: SurveyGoal) {
  const checks: string[] = [],
    steps: string[] = []
  const classes = surveyClasses(evidence.classes, evidence.points)
  if (!evidence.crs) checks.push('Confirm the horizontal coordinate system before placing the cloud.')
  if (!evidence.horizontalUnit) checks.push('Check coordinate units before measuring distances or choosing a grid.')
  if (!evidence.verticalDatum) checks.push('Confirm the vertical datum and height units before comparing elevations.')
  if (!evidence.acquired) checks.push('Check the flight date before combining surveys.')
  if (goal === 'streaming') {
    if (evidence.format === 'copc' || evidence.format === 'copc-index') {
      steps.push('Open the required COPC block and keep the original file and row identifiers for joins.')
    } else if (evidence.format === 'ept') {
      steps.push('Keep the EPT hierarchy and data nodes together and check access from the viewer.')
    } else {
      steps.push('Use a bounded local read for one inspection. For repeated access, make indexed COPC derivatives.')
      steps.push(
        'Preserve the original row before partitioning. Verify record counts, dimensions, coordinates and spatial queries.',
      )
    }
    checks.push('For remote access check cross-origin reads. COPC also requires byte-range responses.')
  } else {
    if (!classes)
      checks.push('Inspect the full class histogram. A file header or a thinned view cannot establish ground coverage.')
    else if (!classes[2])
      checks.push(
        'No class 2 returns are recorded. Obtain suitable terrain or validate a ground filter on a separate copy.',
      )
    if (evidence.coverage?.missing.percent) checks.push('Mask cells without terrain. Do not substitute zero elevation.')
    if (evidence.coverage?.interpolated.cells)
      checks.push('Inspect interpolated ground against support distance and independent elevations.')
    if (!evidence.coverage) checks.push('Measure the share of cells with a ground return at the proposed resolution.')
    steps.push(
      'Keep the source classifications intact. Check ground support and survey seams before normalising heights.',
    )
    if (goal === 'terrain')
      steps.push('Use a bounded ground interpolation and keep separate masks for direct, filled and missing cells.')
    if (goal === 'canopy') {
      if (classes && !classes[3] && !classes[4] && !classes[5])
        checks.push('No vegetation classes are recorded. Elevated surfaces can include roofs and other structures.')
      steps.push(
        'Subtract terrain from returns in the same height reference. Review vegetation evidence before interpreting canopy heights.',
      )
    }
    if (goal === 'buildings') {
      if (classes && !classes[6])
        checks.push('No building class is recorded. Treat height-screened roof patches as candidates.')
      steps.push(
        'Check footprints and roof fits against independent evidence. Use decoded mesh bounds and a documented local origin for export.',
      )
    }
  }
  return { goal, checks, steps }
}
