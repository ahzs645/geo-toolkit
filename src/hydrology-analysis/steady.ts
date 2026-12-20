import { checkGrid, type HydroGrid } from './drainage.js'

export interface SteadyReach {
  /** Rows are successive cross sections, upstream first. One connected channel, equally spaced. */
  grid: HydroGrid
  /** One known low point per row. A single column is allowed for a straight reach. */
  channel: number | readonly number[]
  dischargeM3s: number
  roughness: number
  /** Water surface elevation at the last row, in the grid's vertical datum. */
  tailwaterM: number
}
const g = 9.80665

/** Integrate the piecewise linear wetted section outwards from the channel.
 * Stop at the first dry bank in each direction, including partial panels. */
function section(grid: HydroGrid, index: number, stageM: number, q: number, n: number) {
  const { width: w, cellM: step, elevationM: z } = grid
  if (stageM <= z[index]) return null
  let areaM2 = 0,
    perimeterM = 0,
    topWidthM = 0,
    left = index,
    right = index
  for (const direction of [-1, 1]) {
    let i = index
    while (stageM > z[i]) {
      if ((direction < 0 && i % w === 0) || (direction > 0 && i % w === w - 1)) return null
      const j = i + direction
      const h = stageM - z[i],
        h2 = stageM - z[j]
      const width = h2 < 0 ? (step * h) / (h - h2) : step
      const wet = Math.max(0, h2)
      areaM2 += (width * (h + wet)) / 2
      topWidthM += width
      perimeterM += Math.hypot(width, h - wet)
      if (h2 > 0) {
        left = Math.min(left, j)
        right = Math.max(right, j)
      }
      i = j
    }
  }
  const velocityMs = q / areaM2
  const froude = velocityMs / Math.sqrt((g * areaM2) / topWidthM)
  const conveyance = (areaM2 * (areaM2 / perimeterM) ** (2 / 3)) / n
  return {
    stageM,
    areaM2,
    perimeterM,
    topWidthM,
    velocityMs,
    froude,
    conveyance,
    headM: stageM + velocityMs ** 2 / (2 * g),
    left,
    right,
  }
}
type Section = NonNullable<ReturnType<typeof section>>

/** Constant discharge, single Manning n, alpha=1 and no local losses.
 * Standard step, upstream march using the average-conveyance friction slope.
 * Reject an unresolved transition instead of returning a partial extent. */
export function steadyInundation(input: SteadyReach) {
  const { grid, dischargeM3s: q, roughness: n, channel, tailwaterM } = input
  checkGrid(grid)
  const { elevationM: z, width: w, height: h, cellM: step } = grid
  if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(n) || n <= 0 || !Number.isFinite(tailwaterM))
    throw new Error('Check discharge, Manning roughness and downstream water elevation.')
  if (typeof channel !== 'number' && channel.length !== h) throw new Error('Supply one channel column per row.')
  for (let i = 0; i < z.length; i++)
    if (!Number.isFinite(z[i])) throw new Error('Sections require complete bed and bank elevations.')
  const profile: Section[] = new Array(h)
  const depthM = new Float64Array(w * h)
  let wetCells = 0,
    maxDepthM = 0,
    maxResidualM = 0
  for (let row = h - 1; row >= 0; row--) {
    const x = typeof channel === 'number' ? channel : channel[row]
    const idx = row * w + x
    if (!Number.isInteger(x) || x < 1 || x >= w - 1 || z[idx] > Math.min(z[idx - 1], z[idx + 1]))
      throw new Error('Check the channel low point in row ' + (row + 1) + '.')
    function at(stage: number) {
      return section(grid, idx, stage, q, n)
    }
    let solution: Section | null = null
    if (row === h - 1) {
      solution = at(tailwaterM)
      if (!solution || solution.froude >= 1)
        throw new Error('Tailwater must wet the channel, stay between the banks and give subcritical flow.')
    } else {
      const down = profile[row + 1]
      const residual = (s: Section) => s.headM - down.headM - step * ((2 * q) / (s.conveyance + down.conveyance)) ** 2
      // Work down from a contained, high stage to bracket the upper (subcritical)
      // root. A sudden connection to a hollow can make the residual discontinuous.
      let l = z[idx],
        r = z[idx]
      for (let i = 0; i < w; i++) {
        if (i < x) l = Math.max(l, z[row * w + i])
        if (i > x) r = Math.max(r, z[row * w + i])
      }
      const ceiling = Math.min(l, r)
      let upper = at(ceiling)
      if (upper && residual(upper) >= 0) {
        for (let pass = 0; pass < 80; pass++) {
          const mid = at((upper.stageM + z[idx]) / 2)
          if (!mid) break
          if (mid.froude < 1 && residual(mid) > 0) {
            upper = mid
            continue
          }
          let low = mid.stageM,
            high = upper.stageM
          for (let k = 0; k < 50; k++) {
            const trial = at((low + high) / 2)
            if (!trial) break
            if (trial.froude >= 1 || residual(trial) < 0) low = trial.stageM
            else high = trial.stageM
          }
          solution = at(high)
          break
        }
      }
      if (
        !solution ||
        !Number.isFinite(residual(solution)) ||
        Math.abs(residual(solution)) > 1e-5 ||
        solution.froude >= 1
      )
        throw new Error(
          'No contained subcritical solution in row ' + (row + 1) + '. Check banks, controls and section spacing.',
        )
      maxResidualM = Math.max(maxResidualM, Math.abs(residual(solution)))
    }
    if (!Number.isFinite(solution.headM) || !Number.isFinite(solution.conveyance))
      throw new Error('Invalid section hydraulics.')
    profile[row] = solution
    for (let i = solution.left; i <= solution.right; i++) {
      // Round-off at a bank exactly on the water surface must not add a wet cell.
      if (solution.stageM - z[i] <= 1e-8) continue
      depthM[i] = solution.stageM - z[i]
      maxDepthM = Math.max(maxDepthM, depthM[i])
      wetCells++
    }
  }
  return { profile, depthM, wetAreaM2: wetCells * step * step, maxDepthM, maxResidualM }
}
