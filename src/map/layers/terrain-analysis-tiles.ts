/**
 * Terrain analysis as map tiles (`MapTerrainAnalysis`): each raster tile is computed from the DEM
 * tiles under it, padded with its neighbours' edges so tiles meet without a seam, and coloured by
 * `terrainAnalysisRgba`. What a tile shows is all in its URL
 * (`pgmaps-terrain-analysis://tile/<size>/{z}/{x}/{y}?k=slope…&d=<dem>`), so a new kind, filter or
 * sun time is a new source the hand-off swaps in whole, and the protocol keeps no state.
 *
 * The tile maths here (the plan, the padding, the overzoom, the URL codec) is pure and runs in
 * tests; `fetch` and the image decoder are passed in. The worker (`terrain-analysis.worker.ts`)
 * and the page-thread fallback both call `renderTerrainAnalysisTile`, and `createDemTileLoader`
 * keeps decoded DEM tiles in an LRU, shares a tile between the jobs that want it and drops it
 * when every one of them is aborted.
 */
import {
  ASPECT_SECTORS,
  DEFAULT_TERRAIN_ANALYSIS_FILTER,
  sunAngleAt,
  terrainAnalysisRgba,
  tileCellSizeMeters,
  type AspectSector,
  type SlopeClass,
  type SunAngle,
  type TerrainAnalysisFilter,
  type TerrainAnalysisKind,
} from '../../terrain/analysis.js'
import { decodeTerrariumElevation, mercatorToLngLat } from '../../terrain/terrain.js'
import { createTerrainTileCache } from '../../terrain/terrainTileCache.js'

export const TERRAIN_ANALYSIS_PROTOCOL = 'pgmaps-terrain-analysis'

/**
 * Cast shadows see only the terrain inside the padded raster, so a `shade` tile is padded toward
 * the sun by this many tiles of its own size (and by the sun's sideways share of it on the other
 * axis). Terrain further away casts nothing: at 54° N that is about 5.6 km at zoom 12 and 0.7 km
 * at zoom 15 for 512 px tiles, so a long low-sun shadow can end at a tile edge there.
 */
export const TERRAIN_ANALYSIS_SHADE_MARGIN_TILES = 1

/** Decoded DEM tiles kept in each worker (a 512 px tile is 1 MiB of elevations). */
export const TERRAIN_ANALYSIS_DEM_CACHE_TILES = 40

/** DEM requests in flight at once from one worker: the map's own relief reads the same host. */
export const TERRAIN_ANALYSIS_MAX_DEM_REQUESTS = 6

/** Every terrain analysis kind, in the order a picker lists them. */
export const TERRAIN_ANALYSIS_KINDS: readonly TerrainAnalysisKind[] = Object.freeze([
  'slope',
  'aspect',
  'elevation',
  'flat',
  'custom',
  'shade',
])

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
}

/** What one analysis tile shows: everything that changes its pixels. */
export interface TerrainAnalysisTileParams {
  kind: TerrainAnalysisKind
  /** Only the fields the kind reads are kept (`encodeTerrainAnalysisParams`). */
  filter?: Partial<TerrainAnalysisFilter>
  /** `slope` only. Labels are not part of the tile. */
  slopeClasses?: readonly SlopeClass[]
  /** `shade` only: the sun's time, milliseconds since 1970. */
  time?: number
}

export interface TerrainAnalysisTileJob {
  dem: TerrainAnalysisDem
  z: number
  x: number
  y: number
  /** Pixels a side of the analysis tile. */
  size: number
  params: TerrainAnalysisTileParams
}

/** Straight-alpha RGBA pixels of one tile. */
export interface TerrainAnalysisRgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

const abortError = () => Object.assign(new Error('The terrain analysis tile left the view.'), { name: 'AbortError' })
const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === 'AbortError'

// ---------------------------------------------------------------------------------------------
// Parameters in the tile URL

const isKind = (value: string): value is TerrainAnalysisKind =>
  (TERRAIN_ANALYSIS_KINDS as readonly string[]).includes(value)
const isSector = (value: string): value is AspectSector => (ASPECT_SECTORS as readonly string[]).includes(value)

function finite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new Error(`Terrain analysis ${name} must be a number, got ${String(value)}`)
  return value
}

const pair = (low: number, high: number, name: string) => `${finite(low, name)},${finite(high, name)}`
const sectors = (aspects: readonly AspectSector[]) => ASPECT_SECTORS.filter((s) => aspects.includes(s)).join(',')

/**
 * The query part of a tile URL for these parameters: canonical (the same picture gives the same
 * text) and holding only what the kind draws, so changing the elevation band does not reload a
 * slope layer. `custom` takes the filter's defaults for fields not passed; `aspect` lists sectors
 * only when the filter names them.
 */
export function encodeTerrainAnalysisParams(params: TerrainAnalysisTileParams): string {
  const { kind } = params
  if (!isKind(kind)) throw new Error(`Unknown terrain analysis kind: ${String(kind)}`)
  const filter = { ...DEFAULT_TERRAIN_ANALYSIS_FILTER, ...params.filter }
  const parts = [`k=${kind}`]
  switch (kind) {
    case 'slope':
      if (params.slopeClasses)
        parts.push(
          `c=${encodeURIComponent(
            JSON.stringify(params.slopeClasses.map((c) => [finite(c.min, 'slope class'), c.max ?? null, c.color])),
          )}`,
        )
      break
    case 'aspect':
      if (params.filter?.aspects) parts.push(`a=${sectors(params.filter.aspects)}`)
      break
    case 'elevation':
      parts.push(`e=${pair(filter.minElevation, filter.maxElevation, 'elevation')}`)
      break
    case 'flat':
      parts.push(`f=${finite(filter.flatMaxSlope, 'flat slope')}`)
      break
    case 'custom':
      parts.push(
        `e=${pair(filter.minElevation, filter.maxElevation, 'elevation')}`,
        `s=${pair(filter.minSlope, filter.maxSlope, 'slope')}`,
        `a=${sectors(filter.aspects)}`,
      )
      break
    case 'shade':
      parts.push(`t=${Math.round(finite(params.time ?? NaN, 'shade time'))}`)
      break
  }
  return parts.join('&')
}

function readPair(text: string | undefined, name: string): [number, number] {
  const values = (text ?? '').split(',').map(Number)
  if (values.length !== 2 || !values.every(Number.isFinite)) throw new Error(`Bad terrain analysis ${name}: ${text}`)
  return [values[0], values[1]]
}

function readSectors(text: string | undefined): AspectSector[] {
  if (!text) return []
  const values = text.split(',')
  for (const value of values) if (!isSector(value)) throw new Error(`Bad terrain analysis aspect: ${value}`)
  return values as AspectSector[]
}

/** Reads what `encodeTerrainAnalysisParams` wrote; throws on anything else. */
export function decodeTerrainAnalysisParams(query: string): TerrainAnalysisTileParams {
  const fields = new Map<string, string>()
  for (const part of query.replace(/^\?/, '').split('&')) {
    if (!part) continue
    const at = part.indexOf('=')
    fields.set(at < 0 ? part : part.slice(0, at), at < 0 ? '' : part.slice(at + 1))
  }
  const kind = fields.get('k') ?? ''
  if (!isKind(kind)) throw new Error(`Unknown terrain analysis kind: ${kind}`)
  switch (kind) {
    case 'slope': {
      const classes = fields.get('c')
      if (classes === undefined) return { kind }
      const rows = JSON.parse(decodeURIComponent(classes)) as unknown
      if (!Array.isArray(rows)) throw new Error('Bad terrain analysis slope classes')
      return {
        kind,
        slopeClasses: rows.map((row: unknown) => {
          if (!Array.isArray(row) || typeof row[0] !== 'number' || typeof row[2] !== 'string')
            throw new Error('Bad terrain analysis slope class')
          const entry: SlopeClass = { min: row[0], color: row[2], label: '' }
          if (typeof row[1] === 'number') entry.max = row[1]
          return entry
        }),
      }
    }
    case 'aspect':
      return fields.has('a') ? { kind, filter: { aspects: readSectors(fields.get('a')) } } : { kind }
    case 'elevation': {
      const [minElevation, maxElevation] = readPair(fields.get('e'), 'elevation')
      return { kind, filter: { minElevation, maxElevation } }
    }
    case 'flat': {
      const flatMaxSlope = Number(fields.get('f'))
      return { kind, filter: { flatMaxSlope: finite(flatMaxSlope, 'flat slope') } }
    }
    case 'custom': {
      const [minElevation, maxElevation] = readPair(fields.get('e'), 'elevation')
      const [minSlope, maxSlope] = readPair(fields.get('s'), 'slope')
      return { kind, filter: { minElevation, maxElevation, minSlope, maxSlope, aspects: readSectors(fields.get('a')) } }
    }
    case 'shade':
      return { kind, time: finite(Number(fields.get('t')), 'shade time') }
  }
}

/** The DEM as a URL field: compact JSON, escaped so MapLibre leaves its `{z}/{x}/{y}` alone. */
function encodeDem(dem: TerrainAnalysisDem): string {
  const fields: Record<string, unknown> = { t: dem.tiles, e: dem.encoding, s: dem.tileSize, z: dem.maxZoom }
  if (dem.minZoom) fields.m = dem.minZoom
  return encodeURIComponent(JSON.stringify(fields))
}

function decodeDem(text: string | undefined): TerrainAnalysisDem {
  const fields = JSON.parse(decodeURIComponent(text ?? '')) as Record<string, unknown>
  const { t: tiles, e: encoding, s: tileSize, z: maxZoom, m: minZoom } = fields
  if (
    !Array.isArray(tiles) ||
    !tiles.length ||
    !tiles.every((tile) => typeof tile === 'string') ||
    (encoding !== 'terrarium' && encoding !== 'mapbox') ||
    typeof tileSize !== 'number' ||
    typeof maxZoom !== 'number'
  )
    throw new Error('Bad terrain analysis DEM')
  const dem: TerrainAnalysisDem = { tiles, encoding, tileSize, maxZoom }
  if (typeof minZoom === 'number') dem.minZoom = minZoom
  return dem
}

/**
 * The tile URL template MapLibre fills in. It names the DEM too, so the protocol keeps no state
 * of its own: a tile asked for after its layer has gone still draws, and two maps on the same DEM
 * share the worker's decoded tiles.
 */
export function terrainAnalysisTileUrl(
  dem: TerrainAnalysisDem,
  size: number,
  params: TerrainAnalysisTileParams,
): string {
  return `${TERRAIN_ANALYSIS_PROTOCOL}://tile/${size}/{z}/{x}/{y}?${encodeTerrainAnalysisParams(params)}&d=${encodeDem(dem)}`
}

const TILE_URL = new RegExp(`^${TERRAIN_ANALYSIS_PROTOCOL}://tile/(\\d+)/(\\d+)/(\\d+)/(\\d+)\\?(.*)$`)

/** A requested tile, or `null` for a URL this protocol did not write. */
export function parseTerrainAnalysisTileUrl(url: string): TerrainAnalysisTileJob | null {
  const match = TILE_URL.exec(url)
  if (!match) return null
  const [size, z, x, y] = match.slice(1, 5).map(Number)
  const query = match[5]
  const dem = /(?:^|&)d=([^&]*)/.exec(query)?.[1]
  return { dem: decodeDem(dem), size, z, x, y, params: decodeTerrainAnalysisParams(query) }
}

// ---------------------------------------------------------------------------------------------
// Which DEM cells a tile needs

/** Cells of padding round a tile, at the analysis tile's own resolution. */
export interface TerrainAnalysisMargins {
  west: number
  east: number
  north: number
  south: number
}

/**
 * The padding a kind needs: none for `elevation` (no neighbours read), one cell for the
 * gradient kinds, and for `shade` with the sun up `TERRAIN_ANALYSIS_SHADE_MARGIN_TILES` tiles on
 * the sun's side of its major axis and the matching share on the minor one, so every cast-shadow
 * ray through the tile is followed that far toward the sun.
 */
export function terrainAnalysisMargins(
  kind: TerrainAnalysisKind,
  sun: SunAngle | null,
  size: number,
): TerrainAnalysisMargins {
  if (kind === 'elevation') return { west: 0, east: 0, north: 0, south: 0 }
  const margins = { west: 1, east: 1, north: 1, south: 1 }
  if (kind !== 'shade' || !sun || !(sun.altitudeDegrees > 0)) return margins
  const reach = Math.round(size * TERRAIN_ANALYSIS_SHADE_MARGIN_TILES)
  const azimuth = (sun.azimuthDegrees * Math.PI) / 180
  const east = Math.sin(azimuth),
    north = Math.cos(azimuth)
  const major = Math.max(Math.abs(east), Math.abs(north))
  const along = (share: number) => Math.max(1, Math.ceil((reach * Math.abs(share)) / major))
  if (east > 1e-9) margins.east = along(east)
  else if (east < -1e-9) margins.west = along(east)
  if (north > 1e-9) margins.north = along(north)
  else if (north < -1e-9) margins.south = along(north)
  return margins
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

// ---------------------------------------------------------------------------------------------
// One tile

/** Loads DEM tile `z/x/y` (wrapped), `null` where the DEM has none. */
export type DemTileLoad = (
  dem: TerrainAnalysisDem,
  tile: { z: number; x: number; y: number },
  signal?: AbortSignal,
) => Promise<ArrayLike<number> | null>

/** The sun at a tile's centre at `time`. */
export function terrainAnalysisTileSun(z: number, x: number, y: number, time: number): SunAngle {
  const n = 2 ** z
  const [lng, lat] = mercatorToLngLat((x + 0.5) / n, (y + 0.5) / n)
  return sunAngleAt(new Date(time), lat, lng)
}

/**
 * Computes one analysis tile: loads the DEM tiles its plan reads (all at once, each through
 * `load`), builds the padded grid, colours it and crops the padding. `null` when nothing is drawn
 * (no DEM under the tile, or every pixel clear), which MapLibre draws as an empty tile. A DEM tile
 * under the tile that fails fails the tile; a neighbour that fails only loses the padding it gave.
 */
export async function renderTerrainAnalysisTile(
  job: TerrainAnalysisTileJob,
  load: DemTileLoad,
  signal?: AbortSignal,
): Promise<TerrainAnalysisRgbaImage | null> {
  if (signal?.aborted) throw abortError()
  const { dem, z, x, y, size, params } = job
  const sun = params.kind === 'shade' ? terrainAnalysisTileSun(z, x, y, params.time ?? Date.now()) : null
  const plan = terrainAnalysisTilePlan(z, x, y, size, dem, terrainAnalysisMargins(params.kind, sun, size))
  const { tiles, core } = plan
  const loads: Promise<ArrayLike<number> | null>[] = []
  const keys: string[] = []
  for (let ty = tiles.minY; ty <= tiles.maxY; ty++)
    for (let tx = tiles.minX; tx <= tiles.maxX; tx++) {
      keys.push(`${tx}/${ty}`)
      const address = wrapDemTile(plan.demZoom, tx, ty)
      const isCore = tx >= core.minX && tx <= core.maxX && ty >= core.minY && ty <= core.maxY
      const loaded = address ? load(dem, address, signal) : Promise.resolve(null)
      loads.push(
        isCore
          ? loaded
          : loaded.catch((error: unknown) => {
              if (signal?.aborted || isAbort(error)) throw error
              return null
            }),
      )
    }
  const data = await Promise.all(loads)
  if (signal?.aborted) throw abortError()
  const byKey = new Map(keys.map((key, i) => [key, data[i]]))
  let anyCore = false
  for (let ty = core.minY; ty <= core.maxY; ty++)
    for (let tx = core.minX; tx <= core.maxX; tx++) if (byKey.get(`${tx}/${ty}`)) anyCore = true
  if (!anyCore) return null

  const elevations = assembleTerrainElevations(plan, (tx, ty) => byKey.get(`${tx}/${ty}`) ?? null)
  const rgba = terrainAnalysisRgba(
    params.kind,
    { width: plan.width, height: plan.height, elevations, cellSizeMeters: tileCellSizeMeters(z, y, size) },
    { filter: params.filter, slopeClasses: params.slopeClasses, sun: sun ?? undefined },
  )
  return cropTile(rgba, plan)
}

/** The tile itself out of the padded RGBA, or `null` when every pixel is clear. */
function cropTile(rgba: Uint8ClampedArray, plan: TerrainAnalysisTilePlan): TerrainAnalysisRgbaImage | null {
  const { size, width, margins } = plan
  const out = new Uint8ClampedArray(size * size * 4)
  let drawn = false
  for (let row = 0; row < size; row++) {
    const from = ((row + margins.north) * width + margins.west) * 4
    const line = rgba.subarray(from, from + size * 4)
    out.set(line, row * size * 4)
    for (let i = 3; !drawn && i < line.length; i += 4) if (line[i]) drawn = true
  }
  return drawn ? { width: size, height: size, data: out } : null
}

// ---------------------------------------------------------------------------------------------
// DEM tiles: fetch, decode, cache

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

export function demTileUrl(dem: TerrainAnalysisDem, tile: { z: number; x: number; y: number }): string {
  const template = dem.tiles[(tile.x + tile.y) % dem.tiles.length]
  return template.replace('{z}', String(tile.z)).replace('{x}', String(tile.x)).replace('{y}', String(tile.y))
}

export interface DemTileLoaderOptions {
  /** The tile's bytes, or `null` where the host has no tile (a 404). Throw for a failed read. */
  fetchTile: (url: string, signal: AbortSignal) => Promise<Blob | ArrayBuffer | null>
  /** RGBA pixels of an image (`tileSize`² × 4). */
  decodeImage: (bytes: Blob | ArrayBuffer) => Promise<ArrayLike<number>>
  cacheTiles?: number
  maxRequests?: number
}

/**
 * Loads DEM tiles for analysis: at most `maxRequests` reads at once, decoded tiles kept in an LRU
 * of `cacheTiles`, one read shared by every job that wants the same tile while it is in flight,
 * and that read aborted once every job waiting for it is. A tile the host does not have is
 * remembered as missing; a failed read is not, so the next job asks again.
 */
export function createDemTileLoader({
  fetchTile,
  decodeImage,
  cacheTiles = TERRAIN_ANALYSIS_DEM_CACHE_TILES,
  maxRequests = TERRAIN_ANALYSIS_MAX_DEM_REQUESTS,
}: DemTileLoaderOptions): DemTileLoad & { requests: () => number } {
  const cache = createTerrainTileCache(cacheTiles)
  const slots = createRequestSlots(maxRequests)
  let requests = 0
  const load = async (dem: TerrainAnalysisDem, tile: { z: number; x: number; y: number }, signal?: AbortSignal) => {
    const url = demTileUrl(dem, tile)
    const data = await cache.get(
      `${dem.encoding}|${url}`,
      async (active) => {
        await slots.acquire(active)
        let bytes: Blob | ArrayBuffer | null
        try {
          requests++
          bytes = await fetchTile(url, active)
        } finally {
          slots.release()
        }
        if (!bytes) return new Float32Array(0)
        const elevations = decodeDemRgba(dem.encoding, await decodeImage(bytes))
        if (elevations.length !== dem.tileSize * dem.tileSize)
          throw new Error(`DEM tile ${url} is not ${dem.tileSize} px square`)
        return elevations
      },
      signal,
    )
    return data.length ? data : null
  }
  return Object.assign(load, { requests: () => requests })
}

/** A counting semaphore whose waiters leave the queue when aborted. */
function createRequestSlots(max: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return {
    acquire(signal: AbortSignal): Promise<void> {
      if (signal.aborted) return Promise.reject(abortError())
      if (active < max) {
        active++
        return Promise.resolve()
      }
      return new Promise((resolve, reject) => {
        const go = () => {
          signal.removeEventListener('abort', stop)
          resolve()
        }
        const stop = () => {
          const index = waiting.indexOf(go)
          if (index >= 0) waiting.splice(index, 1)
          reject(abortError())
        }
        waiting.push(go)
        signal.addEventListener('abort', stop, { once: true })
      })
    },
    /** Hands the slot to the next waiter, so the count never passes `max`. */
    release() {
      const next = waiting.shift()
      if (next) next()
      else active--
    },
  }
}

/** Fetches a DEM tile in a browser or worker: `null` for 404 and 204, an error for other failures. */
export async function fetchDemTile(url: string, signal: AbortSignal): Promise<Blob | null> {
  const response = await fetch(url, { signal })
  if (response.status === 404 || response.status === 204) return null
  if (!response.ok) throw new Error(`DEM tile ${url}: ${response.status} ${response.statusText}`)
  return response.blob()
}

/**
 * RGBA pixels of an encoded DEM image (PNG or WebP), with colour management and premultiplying
 * off: either would rewrite the RGB triples the elevation is packed into.
 */
export async function decodeDemImage(bytes: Blob | ArrayBuffer): Promise<Uint8ClampedArray> {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes])
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('This browser did not provide an OffscreenCanvas 2D context')
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height).data
  } finally {
    bitmap.close()
  }
}

// ---------------------------------------------------------------------------------------------
// The renderer: a worker, or this thread

export type TerrainAnalysisWorkerMessage =
  | { type: 'tile'; id: number; job: TerrainAnalysisTileJob }
  | { type: 'cancel'; id: number }

export type TerrainAnalysisWorkerReply = {
  id: number
  image?: ImageBitmap | TerrainAnalysisRgbaImage | null
  error?: string
}

/** A tile's picture: an `ImageBitmap` from the worker, or pixels drawn on this thread. */
export type TerrainAnalysisTileImage = ImageBitmap | TerrainAnalysisRgbaImage

export interface TerrainAnalysisRenderer {
  render(job: TerrainAnalysisTileJob, signal?: AbortSignal): Promise<TerrainAnalysisTileImage | null>
  /** Hears the worker failing and drawing moving to this thread. Returns the unsubscribe. */
  subscribe(listener: (reason: string) => void): () => void
  readonly mode: 'worker' | 'page'
  dispose(): void
}

/**
 * Posts tile jobs to a worker and cancels them when MapLibre aborts the tile. With no worker
 * (`null`, a factory that throws, or one that fails), tiles are drawn on this thread with
 * `renderHere`, whose DEM loader is made on first use.
 */
export function createTerrainAnalysisRenderer(
  source: Worker | null | (() => Worker | null),
  {
    renderHere,
  }: {
    renderHere?: (job: TerrainAnalysisTileJob, signal?: AbortSignal) => Promise<TerrainAnalysisRgbaImage | null>
  } = {},
): TerrainAnalysisRenderer {
  let worker: Worker | null = null
  try {
    worker = typeof source === 'function' ? source() : source
  } catch {
    worker = null
  }
  let local = renderHere
  const here = (job: TerrainAnalysisTileJob, signal?: AbortSignal) => {
    if (!local) {
      const loader = createDemTileLoader({ fetchTile: fetchDemTile, decodeImage: decodeDemImage })
      local = (next, nextSignal) => renderTerrainAnalysisTile(next, loader, nextSignal)
    }
    return local(job, signal)
  }
  let nextId = 1
  const pending = new Map<
    number,
    { resolve: (image: TerrainAnalysisTileImage | null) => void; reject: (error: Error) => void }
  >()
  const listeners = new Set<(reason: string) => void>()

  const fail = (failed: Worker, reason: string) => {
    if (failed !== worker) return
    failed.terminate()
    worker = null
    const error = new Error(`The terrain analysis worker stopped (${reason}); tiles are drawn on the page now.`)
    for (const reply of pending.values()) reply.reject(error)
    pending.clear()
    for (const listener of listeners) listener(reason)
  }
  if (worker) {
    const target = worker
    target.onmessage = (event: MessageEvent<TerrainAnalysisWorkerReply>) => {
      const reply = pending.get(event.data.id)
      if (!reply) {
        // A tile cancelled after it was drawn: free its bitmap.
        const image = event.data.image as { close?: () => void } | null | undefined
        image?.close?.()
        return
      }
      pending.delete(event.data.id)
      if (event.data.error) reply.reject(new Error(event.data.error))
      else reply.resolve(event.data.image ?? null)
    }
    target.onerror = (event: ErrorEvent) => {
      event.preventDefault?.()
      fail(target, event.message || 'an error outside a tile')
    }
    target.onmessageerror = () => fail(target, 'a message the page could not read')
  }

  return {
    get mode() {
      return worker ? 'worker' : 'page'
    },
    render(job, signal) {
      if (signal?.aborted) return Promise.reject(abortError())
      if (!worker) return here(job, signal)
      const id = nextId++
      const target = worker
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          if (!pending.delete(id)) return
          target.postMessage({ type: 'cancel', id } satisfies TerrainAnalysisWorkerMessage)
          reject(abortError())
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        pending.set(id, {
          resolve: (image) => {
            signal?.removeEventListener('abort', onAbort)
            resolve(image)
          },
          reject: (error) => {
            signal?.removeEventListener('abort', onAbort)
            reject(error)
          },
        })
        target.postMessage({ type: 'tile', id, job } satisfies TerrainAnalysisWorkerMessage)
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      worker?.terminate()
      worker = null
      for (const reply of pending.values()) reply.reject(abortError())
      pending.clear()
      listeners.clear()
    },
  }
}

/**
 * The `addProtocol` handler: reads the tile from its URL and draws it with the renderer, passing
 * MapLibre's abort on. `toBitmap` turns pixels drawn on this thread into what MapLibre takes.
 */
export function createTerrainAnalysisTileHandler({
  renderer,
  toBitmap,
}: {
  renderer: () => TerrainAnalysisRenderer
  toBitmap: (image: TerrainAnalysisRgbaImage) => Promise<ImageBitmap | TerrainAnalysisRgbaImage>
}) {
  return async (
    request: { url: string },
    abort: AbortController,
  ): Promise<{ data: ImageBitmap | TerrainAnalysisRgbaImage | null }> => {
    const job = parseTerrainAnalysisTileUrl(request.url)
    if (!job) throw new Error(`Not a terrain analysis tile: ${request.url}`)
    const image = await renderer().render(job, abort.signal)
    if (!image) return { data: null }
    return { data: 'data' in image ? await toBitmap(image) : image }
  }
}
