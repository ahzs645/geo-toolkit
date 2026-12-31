/** WhiteboxTools operations for a projected square-cell DEM. The host owns the
 * runner, files, progress, cancellation and log. No WASM or file I/O here. */
import { MISSING, OUTLET } from './flow.js'

export type WhiteboxTool =
  | 'slope'
  | 'aspect'
  | 'profile_curvature'
  | 'plan_curvature'
  | 'hillshade'
  | 'fill_depressions'
  | 'd8_pointer'
  | 'd8_flow_accum'
  | 'extract_streams'
  | 'strahler_stream_order'
  | 'watershed_from_raster_pour_points'

/** Resolve input flags against the host's working directory. Write each output to <id>.tif. */
export type WhiteboxCommand = (id: WhiteboxTool, inputs: Record<string, string>, options?: string[]) => Promise<void>

/** Derivatives always use the original elevations, before depression filling. */
export async function terrainDerivatives(run: WhiteboxCommand) {
  const source = { input: 'dem.tif' }
  await run('slope', source, ['--units=degrees'])
  await run('aspect', source)
  await run('profile_curvature', source)
  await run('plan_curvature', source)
  await run('hillshade', source)
}

function checkThreshold(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error('The stream threshold must be a positive whole number of cells.')
}

/** Fill depressions, route D8 flow, then extract and order the thresholded network. */
export async function drainageNetwork(run: WhiteboxCommand, thresholdCells: number) {
  checkThreshold(thresholdCells)
  await run('fill_depressions', { input_dem: 'dem.tif' }, ['--fix_flats=true'])
  await run('d8_pointer', { raster: 'fill_depressions.tif' })
  await run('d8_flow_accum', { dem: 'fill_depressions.tif' }, ['--out_type=cells'])
  await run('extract_streams', { input: 'd8_flow_accum.tif' }, ['--threshold=' + thresholdCells])
  await run('strahler_stream_order', { d8_pntr: 'd8_pointer.tif', streams_raster: 'extract_streams.tif' })
}

/** Run for the selected outlet raster after completing drainageNetwork. */
export function drainageBasin(run: WhiteboxCommand) {
  return run('watershed_from_raster_pour_points', { input: 'd8_pointer.tif', pour_pts: 'pour.tif' })
}

/** Translate Whitebox's NE-first clockwise powers of two into /analysis/flow's
 * E-first direction indices. Pass the original DEM including NaN gaps. */
export function whiteboxDirections(pointer: ArrayLike<number>, dem: ArrayLike<number>) {
  if (pointer.length !== dem.length) throw Error('D8 pointer and elevation grids differ in length.')
  const directions = new Int8Array(dem.length)
  const codes = [2, 4, 8, 16, 32, 64, 128, 1]
  for (let i = 0; i < directions.length; i++) {
    const code = pointer[i]
    if (!Number.isFinite(dem[i])) directions[i] = MISSING
    else if (code === 0) directions[i] = OUTLET
    else {
      const direction = codes.indexOf(code)
      if (direction < 0) throw Error('Invalid Whitebox D8 direction.')
      directions[i] = direction
    }
  }
  return directions
}

/** Validate the active network while counting stream cells at alternate contributing
 * areas in one traversal. Both DEM and accumulation use non-finite values for gaps. */
export function streamThresholdCounts(
  grid: { values: ArrayLike<number>; cellM: number },
  cells: ArrayLike<number>,
  streams: ArrayLike<number>,
  threshold: number,
  areasHa: readonly number[],
) {
  checkThreshold(threshold)
  if (cells.length !== grid.values.length || streams.length !== cells.length)
    throw Error('Stream grids differ in length.')
  if (!Number.isFinite(grid.cellM) || grid.cellM <= 0) throw Error('Invalid cell size.')
  const tests = areasHa.map((ha) => {
    const minimumCells = Math.ceil((ha * 10000) / grid.cellM ** 2)
    checkThreshold(minimumCells)
    return { ha, minimumCells, cells: 0 }
  })
  for (let i = 0; i < cells.length; i++) {
    if (Number.isFinite(grid.values[i]) !== Number.isFinite(cells[i]))
      throw Error('Flow accumulation changed DEM coverage.')
    if ((streams[i] === 1) !== cells[i] >= threshold) throw Error('Stream cells disagree with the selected threshold.')
    if (!Number.isFinite(cells[i])) continue
    for (const test of tests) if (cells[i] >= test.minimumCells) test.cells++
  }
  return tests
}
