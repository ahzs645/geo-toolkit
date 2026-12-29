/**
 * Elevations cut from raster DEM tiles onto a grid: which tiles a grid reads, the padded grid of a
 * map tile (`terrainAnalysisTilePlan`, `assembleTerrainElevations`), and a square window of ground
 * round a place (`loadGroundWindow`).
 *
 * No DOM, MapLibre or Node APIs: a page, a worker and the phone app each bring their own tile
 * reader (`DemTileLoad`).
 */
import type { TerrainRaster } from './analysis.js'
import { decodeTerrariumElevation, demResolutionMeters, lngLatToMercator, mercatorToLngLat } from './terrain.js'

export type DemEncoding = 'terrarium' | 'mapbox'

/** The DEM a layer reads: an XYZ template, its encoding and its own zoom range. */
export interface TerrainAnalysisDem {
  tiles: string[]
  encoding: DemEncoding
  /** Pixels a side of one DEM tile. */
  tileSize: number
  /** The last zoom the DEM has tiles for; finer analysis tiles are cut from these. */
  maxZoom: number
  minZoom?: number
  /**
   * For a source that rounds its heights more coarsely as it zooms out (Mapterhorn): the zoom
   * where they keep the encoding's full 1/256 m. Each zoom out doubles the step, so 19 means 6 cm
   * at zoom 15. Relief views smooth those steps out (`softenRounding`).
   */
  fullPrecisionZoom?: number
}

/** The step a DEM's heights are rounded to at a zoom, metres; 0 where the source does not say. */
export function demHeightStep(dem: Pick<TerrainAnalysisDem, 'fullPrecisionZoom'>, zoom: number): number {
  return dem.fullPrecisionZoom ? 2 ** Math.max(0, dem.fullPrecisionZoom - zoom) / 256 : 0
}

/** Cells of padding round a tile, at the analysis tile's own resolution. */
export interface TerrainAnalysisMargins {
  west: number
  east: number
  north: number
  south: number
}

/**
 * Where a padded analysis tile samples the DEM. DEM pixel `p` of the zoom-`demZoom` world has its
 * centre at `p`, so the cell `(col, row)` of the padded grid samples
 * `(originX + col × scale, originY + row × scale)`.
 */
export interface TerrainAnalysisTilePlan {
  z: number
  x: number
  y: number
  size: number
  demZoom: number
  demTileSize: number
  /** DEM pixels per analysis cell: 1 at the DEM's own resolution, ½ a zoom past its last. */
  scale: number
  margins: TerrainAnalysisMargins
  /** The padded grid. */
  width: number
  height: number
  originX: number
  originY: number
  /** DEM tiles the grid reads, unwrapped (x may run past the antimeridian). */
  tiles: { minX: number; maxX: number; minY: number; maxY: number }
  /** The DEM tiles under the tile itself, without its padding or the pixels it blends in from beside them. */
  core: { minX: number; maxX: number; minY: number; maxY: number }
}

/** The DEM tiles cells `first..last` read: with the pixel past each (`reach`), or only the one under it. */
function pixelSpan(origin: number, scale: number, first: number, last: number, tileSize: number, reach: boolean) {
  const low = Math.floor(origin + first * scale),
    high = (reach ? Math.ceil : Math.floor)(origin + last * scale)
  return [Math.floor(low / tileSize), Math.floor(high / tileSize)] as const
}

/**
 * The DEM zoom and the cells an analysis tile `z/x/y` of `size` pixels reads: the DEM's own
 * zoom for the tile's resolution (`z + log2(size / dem.tileSize)`) up to its `maxZoom`, past which
 * the tile is cut from the last DEM tile and resampled; padded by `margins`.
 */
export function terrainAnalysisTilePlan(
  z: number,
  x: number,
  y: number,
  size: number,
  dem: Pick<TerrainAnalysisDem, 'tileSize' | 'maxZoom' | 'minZoom'>,
  margins: TerrainAnalysisMargins,
): TerrainAnalysisTilePlan {
  if (!(size > 0) || !(dem.tileSize > 0)) throw new Error('Terrain analysis tile sizes must be positive')
  const ideal = Math.floor(z + Math.log2(size / dem.tileSize) + 1e-9)
  const demZoom = Math.max(dem.minZoom ?? 0, Math.min(dem.maxZoom, ideal))
  const scale = (dem.tileSize * 2 ** demZoom) / (size * 2 ** z)
  const width = size + margins.west + margins.east
  const height = size + margins.north + margins.south
  const originX = (x * size - margins.west + 0.5) * scale - 0.5
  const originY = (y * size - margins.north + 0.5) * scale - 0.5
  const T = dem.tileSize
  const [minX, maxX] = pixelSpan(originX, scale, 0, width - 1, T, true)
  const [minY, maxY] = pixelSpan(originY, scale, 0, height - 1, T, true)
  const [coreMinX, coreMaxX] = pixelSpan(originX, scale, margins.west, margins.west + size - 1, T, false)
  const [coreMinY, coreMaxY] = pixelSpan(originY, scale, margins.north, margins.north + size - 1, T, false)
  return {
    z,
    x,
    y,
    size,
    demZoom,
    demTileSize: T,
    scale,
    margins,
    width,
    height,
    originX,
    originY,
    tiles: { minX, maxX, minY, maxY },
    core: { minX: coreMinX, maxX: coreMaxX, minY: coreMinY, maxY: coreMaxY },
  }
}

/** The DEM tile address for an unwrapped tile column, or `null` off the top or bottom of the world. */
export function wrapDemTile(demZoom: number, x: number, y: number): { z: number; x: number; y: number } | null {
  const n = 2 ** demZoom
  if (y < 0 || y >= n) return null
  return { z: demZoom, x: ((x % n) + n) % n, y }
}

/** `assembleTerrainElevations` where every raster cell is one DEM pixel. */
function copyElevations(
  { width, height, originX, originY, demTileSize: T, tiles }: TerrainAnalysisTilePlan,
  grid: readonly (ArrayLike<number> | null)[],
): Float32Array {
  const out = new Float32Array(width * height)
  const across = tiles.maxX - tiles.minX + 1
  for (let r = 0; r < height; r++) {
    const y = originY + r
    const ty = Math.floor(y / T)
    for (let c = 0; c < width; ) {
      const x = originX + c
      const tx = Math.floor(x / T)
      const count = Math.min(width - c, (tx + 1) * T - x)
      const from = (y - ty * T) * T + (x - tx * T)
      const at = r * width + c
      const data = grid[(ty - tiles.minY) * across + (tx - tiles.minX)]
      if (!data) out.fill(NaN, at, at + count)
      else if (data instanceof Float32Array && data.length >= T * T) out.set(data.subarray(from, from + count), at)
      else for (let i = 0; i < count; i++) out[at + i] = data[from + i]
      c += count
    }
  }
  return out
}

/**
 * The padded grid of elevations for a plan. `tile(x, y)` gives the DEM tile at unwrapped `x`,
 * `y` (null where there is none: off the world, missing or failed). Cells are bilinear between
 * the four DEM pixels round them, exact where they fall on a pixel; a cell beside a missing pixel
 * takes its nearest pixel, and is NaN when that is missing too.
 */
export function assembleTerrainElevations(
  plan: TerrainAnalysisTilePlan,
  tile: (x: number, y: number) => ArrayLike<number> | null,
): Float32Array {
  const { width, height, scale, originX, originY, demTileSize: T, tiles } = plan
  const across = tiles.maxX - tiles.minX + 1
  const grid: (ArrayLike<number> | null)[] = []
  for (let ty = tiles.minY; ty <= tiles.maxY; ty++)
    for (let tx = tiles.minX; tx <= tiles.maxX; tx++) grid.push(tile(tx, ty))

  // One raster cell to one DEM pixel, as at the DEM's own zooms: nothing to blend, so rows are copied.
  if (scale === 1 && Number.isInteger(originX) && Number.isInteger(originY)) return copyElevations(plan, grid)

  // Per column and row: the tile index and the offset inside it for both pixels, and the weight.
  const axis = (origin: number, count: number, minTile: number, stride: number) => {
    const tile0 = new Int32Array(count),
      tile1 = new Int32Array(count),
      at0 = new Int32Array(count),
      at1 = new Int32Array(count),
      weight = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      const position = origin + i * scale
      let p0 = Math.floor(position)
      let f = position - p0
      if (f < 1e-9) f = 0
      else if (f > 1 - 1e-9) {
        p0 += 1
        f = 0
      }
      const p1 = f === 0 ? p0 : p0 + 1
      const t0 = Math.floor(p0 / T),
        t1 = Math.floor(p1 / T)
      tile0[i] = (t0 - minTile) * stride
      tile1[i] = (t1 - minTile) * stride
      at0[i] = p0 - t0 * T
      at1[i] = p1 - t1 * T
      weight[i] = f
    }
    return { tile0, tile1, at0, at1, weight }
  }
  const cols = axis(originX, width, tiles.minX, 1)
  const rows = axis(originY, height, tiles.minY, across)
  const out = new Float32Array(width * height)
  const sample = (tileIndex: number, offset: number) => {
    const data = grid[tileIndex]
    return data ? data[offset] : NaN
  }
  for (let r = 0; r < height; r++) {
    const ty0 = rows.tile0[r],
      ty1 = rows.tile1[r],
      oy0 = rows.at0[r] * T,
      oy1 = rows.at1[r] * T,
      fy = rows.weight[r]
    for (let c = 0; c < width; c++) {
      const tx0 = cols.tile0[c],
        tx1 = cols.tile1[c],
        ox0 = cols.at0[c],
        ox1 = cols.at1[c],
        fx = cols.weight[c]
      const a = sample(ty0 + tx0, oy0 + ox0)
      let value: number
      if (fx === 0 && fy === 0) value = a
      else {
        const b = fx === 0 ? a : sample(ty0 + tx1, oy0 + ox1)
        const d = fy === 0 ? a : sample(ty1 + tx0, oy1 + ox0)
        const e = fx === 0 ? d : fy === 0 ? b : sample(ty1 + tx1, oy1 + ox1)
        value = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy
        if (!Number.isFinite(value)) value = presentOnly(a, b, d, e, fx, fy)
      }
      out[r * width + c] = value
    }
  }
  return out
}

/** Bilinear over the pixels that are there, their weights scaled up to one; NaN with none. */
function presentOnly(a: number, b: number, d: number, e: number, fx: number, fy: number): number {
  let sum = 0,
    weight = 0
  const add = (value: number, w: number) => {
    if (w > 0 && Number.isFinite(value)) {
      sum += value * w
      weight += w
    }
  }
  add(a, (1 - fx) * (1 - fy))
  add(b, fx * (1 - fy))
  add(d, (1 - fx) * fy)
  add(e, fx * fy)
  return weight > 0 ? sum / weight : NaN
}

/** Loads DEM tile `z/x/y` (wrapped), `null` where the DEM has none. */
export type DemTileLoad = (
  dem: TerrainAnalysisDem,
  tile: { z: number; x: number; y: number },
  signal?: AbortSignal,
) => Promise<ArrayLike<number> | null>

/** Elevations in metres from one decoded DEM pixel; alpha 0 is missing ground. */
export function decodeDemPixel(encoding: DemEncoding, r: number, g: number, b: number, a = 255): number {
  if (a === 0) return NaN
  return encoding === 'mapbox' ? -10000 + (r * 65536 + g * 256 + b) * 0.1 : decodeTerrariumElevation(r, g, b)
}

/** Elevations from RGBA pixels of a DEM tile. */
export function decodeDemRgba(encoding: DemEncoding, rgba: ArrayLike<number>): Float32Array {
  const out = new Float32Array(rgba.length / 4)
  for (let i = 0; i < out.length; i++) {
    const o = i * 4
    out[i] = decodeDemPixel(encoding, rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3])
  }
  return out
}

/** The URL of one tile of a DEM source, spread over its hosts. */
export function demSourceTileUrl(dem: TerrainAnalysisDem, tile: { z: number; x: number; y: number }): string {
  const template = dem.tiles[(tile.x + tile.y) % dem.tiles.length]
  return template.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y))
}

// ---------------------------------------------------------------------------------------------
// A window of ground round a place

/** A square of ground round a place, north up, with nearly square ground cells. */
export interface GroundWindow extends TerrainRaster {
  elevations: Float32Array
  /** Metres a cell covers on the ground at the centre's latitude. */
  cellSizeMeters: number
  /** Longitude, latitude of the place asked for: the middle of the window. */
  center: readonly [lng: number, lat: number]
  /** West, south, east, north of the outer cell edges. */
  bounds: readonly [number, number, number, number]
  /** Position of `center` in cells: cell centres are whole numbers. */
  centerCell: readonly [col: number, row: number]
  /** The DEM zoom read, or null for a window that did not come from map tiles. */
  demZoom: number | null
}

export interface GroundWindowOptions {
  dem: TerrainAnalysisDem
  center: readonly [lng: number, lat: number]
  /** Half the window's side, metres. */
  radiusMeters: number
  /** Most cells a side (default 1024): a wider window reads a coarser DEM zoom. */
  maxCells?: number
  /** Finest DEM zoom to read (default the DEM's own last). */
  maxZoom?: number
  load: DemTileLoad
  signal?: AbortSignal
}

/** The finest DEM zoom whose window of `radiusMeters` stays within `maxCells` a side. */
export function groundWindowZoom(
  dem: Pick<TerrainAnalysisDem, 'tileSize' | 'maxZoom' | 'minZoom'>,
  latitude: number,
  radiusMeters: number,
  maxCells = 1024,
  maxZoom = dem.maxZoom,
): number {
  const last = Math.min(dem.maxZoom, maxZoom)
  for (let zoom = last; zoom > (dem.minZoom ?? 0); zoom--) {
    // demResolutionMeters is for 256 px tiles.
    const cell = (demResolutionMeters(latitude, zoom) * 256) / dem.tileSize
    if ((2 * radiusMeters) / cell <= maxCells) return zoom
  }
  return dem.minZoom ?? 0
}

/**
 * Elevations in a square round a place, on the DEM's own pixels (nothing is resampled). Missing
 * tiles leave NaN. Where the DEM has no tile under the centre at its finest zoom (its detail stops
 * earlier in some regions) the next coarser zoom is read, so a place always gets the best ground
 * the source has; `cellSizeMeters` says how fine that is. Null when no zoom has ground there.
 */
export async function loadGroundWindow(options: GroundWindowOptions): Promise<GroundWindow | null> {
  const { dem, center, radiusMeters, maxCells = 1024, load, signal } = options
  const [lng, lat] = center
  const T = dem.tileSize
  const [mx, my] = lngLatToMercator(lng, lat)
  const first = groundWindowZoom(dem, lat, radiusMeters, maxCells, options.maxZoom)
  for (let zoom = first; zoom >= (dem.minZoom ?? 0); zoom--) {
    const world = T * 2 ** zoom
    const cell = (demResolutionMeters(lat, zoom) * 256) / T
    // The pixel under the centre must be there before the rest of the window is asked for.
    const under = wrapDemTile(zoom, Math.floor((mx * world) / T), Math.floor((my * world) / T))
    if (!under || !(await load(dem, under, signal))) continue
    const half = Math.max(1, Math.round(radiusMeters / cell))
    const col0 = Math.floor(mx * world) - half,
      row0 = Math.floor(my * world) - half
    const size = 2 * half + 1
    const minX = Math.floor(col0 / T),
      maxX = Math.floor((col0 + size - 1) / T),
      minY = Math.floor(row0 / T),
      maxY = Math.floor((row0 + size - 1) / T)
    const reads: Promise<{ x: number; y: number; data: ArrayLike<number> | null }>[] = []
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const address = wrapDemTile(zoom, x, y)
        reads.push((address ? load(dem, address, signal) : Promise.resolve(null)).then((data) => ({ x, y, data })))
      }
    const elevations = new Float32Array(size * size).fill(NaN)
    for (const { x, y, data } of await Promise.all(reads)) {
      if (!data) continue
      const left = Math.max(col0, x * T),
        right = Math.min(col0 + size, (x + 1) * T)
      const top = Math.max(row0, y * T),
        bottom = Math.min(row0 + size, (y + 1) * T)
      for (let row = top; row < bottom; row++)
        for (let col = left; col < right; col++)
          elevations[(row - row0) * size + (col - col0)] = data[(row - y * T) * T + (col - x * T)]
    }
    const [west, north] = mercatorToLngLat(col0 / world, row0 / world)
    const [east, south] = mercatorToLngLat((col0 + size) / world, (row0 + size) / world)
    return {
      width: size,
      height: size,
      elevations,
      cellSizeMeters: cell,
      center,
      bounds: [west, south, east, north],
      centerCell: [mx * world - 0.5 - col0, my * world - 0.5 - row0],
      demZoom: zoom,
    }
  }
  return null
}

/** Longitude and latitude of a position in cells (whole numbers are cell centres) in a window. */
export function groundWindowLngLat(
  window: Pick<GroundWindow, 'width' | 'height' | 'bounds'>,
  col: number,
  row: number,
): [lng: number, lat: number] {
  const [west, south, east, north] = window.bounds
  const [x0, y0] = lngLatToMercator(west, north)
  const [x1, y1] = lngLatToMercator(east, south)
  return mercatorToLngLat(x0 + ((col + 0.5) / window.width) * (x1 - x0), y0 + ((row + 0.5) / window.height) * (y1 - y0))
}

/** The position in cells of a longitude and latitude in a window (it may lie outside it). */
export function groundWindowCell(
  window: Pick<GroundWindow, 'width' | 'height' | 'bounds'>,
  lng: number,
  lat: number,
): [col: number, row: number] {
  const [west, south, east, north] = window.bounds
  const [x0, y0] = lngLatToMercator(west, north)
  const [x1, y1] = lngLatToMercator(east, south)
  const [x, y] = lngLatToMercator(lng, lat)
  return [((x - x0) / (x1 - x0)) * window.width - 0.5, ((y - y0) / (y1 - y0)) * window.height - 0.5]
}
