/** Rectangular, north-up cells measured in local ground metres. */
export interface DrainageGrid {
  /** Centre of the top-left cell, projected metres. */
  origin: [number, number]
  /** East-west spacing. Square cells use this for both axes. */
  cellM: number
  /** North-south spacing, for grids with rectangular cells. */
  cellHeightM?: number
  width: number
  height: number
}
export interface DrainageSurface extends DrainageGrid {
  /** Row-major elevation in metres. Rows run south and NaN marks missing ground. */
  values: Float64Array
}
export type DrainageCoordinate = [number, number]
export type DrainageToLonLat = (xy: DrainageCoordinate) => DrainageCoordinate

export const MAX_CATCHMENT_CELLS = 4_194_304

export function validateDrainageGrid(grid: DrainageGrid, length: number) {
  const n = grid.width * grid.height
  const dy = grid.cellHeightM ?? grid.cellM
  if (
    !Number.isInteger(grid.width) ||
    !Number.isInteger(grid.height) ||
    grid.width < 1 ||
    grid.height < 1 ||
    n > MAX_CATCHMENT_CELLS ||
    length !== n ||
    !(grid.cellM > 0) ||
    !(dy > 0) ||
    !Number.isFinite(grid.cellM * dy) ||
    !grid.origin.every(Number.isFinite)
  )
    throw Error('Catchment grid is invalid or exceeds 4,194,304 cells.')
  return n
}

export function drainageCellCentre(grid: DrainageGrid, index: number): DrainageCoordinate {
  const row = Math.floor(index / grid.width)
  return [
    grid.origin[0] + (index - row * grid.width) * grid.cellM,
    grid.origin[1] - row * (grid.cellHeightM ?? grid.cellM),
  ]
}

/** Index of the cell containing (x, y), or -1 outside the grid. */
export function drainageCellIndexAt(grid: DrainageGrid, x: number, y: number): number {
  const col = Math.round((x - grid.origin[0]) / grid.cellM),
    row = Math.round((grid.origin[1] - y) / (grid.cellHeightM ?? grid.cellM))
  if (!(col >= 0 && row >= 0 && col < grid.width && row < grid.height)) return -1
  return row * grid.width + col
}

export function cloneDrainageSurface(grid: DrainageSurface, values = new Float64Array(grid.values)): DrainageSurface {
  return { ...grid, origin: [grid.origin[0], grid.origin[1]], values }
}
