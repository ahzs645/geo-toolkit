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
import {
  assembleTerrainElevations,
  decodeDemRgba,
  demHeightStep,
  demSourceTileUrl,
  terrainAnalysisTilePlan,
  wrapDemTile,
  type DemTileLoad,
  type TerrainAnalysisDem,
  type TerrainAnalysisMargins,
  type TerrainAnalysisTilePlan,
} from '../../terrain/dem-grid.js'
import {
  reliefReach,
  reliefRgba,
  reliefStretch,
  reliefValues,
  softenRounding,
  type ReliefLook,
  type ReliefQuality,
  type ReliefSettings,
  type ReliefValues,
} from '../../terrain/relief.js'
import { anaglyphReach, anaglyphRgba } from '../../terrain/anaglyph.js'
import { decodeReliefParams, encodeReliefParams, reliefMeasureKey } from '../../terrain/relief-params.js'
import { mercatorToLngLat } from '../../terrain/terrain.js'
import { createTerrainTileCache } from '../../terrain/terrainTileCache.js'

export {
  assembleTerrainElevations,
  decodeDemPixel,
  decodeDemRgba,
  demSourceTileUrl as demTileUrl,
  terrainAnalysisTilePlan,
  wrapDemTile,
  type DemEncoding,
  type DemTileLoad,
  type TerrainAnalysisDem,
  type TerrainAnalysisMargins,
  type TerrainAnalysisTilePlan,
} from '../../terrain/dem-grid.js'

export const TERRAIN_ANALYSIS_PROTOCOL = 'pgmaps-terrain-analysis'

/**
 * Cast shadows see only the terrain inside the padded raster, so a `shade` tile is padded toward
 * the sun by this many tiles of its own size (and by the sun's sideways share of it on the other
 * axis). Terrain further away casts nothing: at 54° N that is about 5.6 km at zoom 12 and 0.7 km
 * at zoom 15 for 512 px tiles, so a long low-sun shadow can end at a tile edge there.
 */
export const TERRAIN_ANALYSIS_SHADE_MARGIN_TILES = 1

/** Decoded DEM tiles kept in each worker (a 512 px tile is 1 MiB of elevations). */
export const TERRAIN_ANALYSIS_DEM_CACHE_TILES = 80

/** DEM requests in flight at once from one worker: the map's own relief reads the same host. */
export const TERRAIN_ANALYSIS_MAX_DEM_REQUESTS = 6

/**
 * How long a DEM read under way goes on after the last tile waiting for it is dropped. Each step of a
 * slider drops its tiles and asks for new ones over the same ground at once; without this every step
 * cancelled the reads and started them again. Reads still queued are dropped straight away.
 */
export const TERRAIN_ANALYSIS_DEM_LINGER_MS = 300

/** Every terrain analysis kind, in the order a picker lists them. */
export const TERRAIN_ANALYSIS_KINDS: readonly TerrainAnalysisKind[] = Object.freeze([
  'slope',
  'aspect',
  'elevation',
  'flat',
  'custom',
  'shade',
])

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

/** A relief view (`terrain/relief.ts`) as a tile: what is measured, and how it is coloured. */
export interface ReliefTileParams {
  kind: 'relief'
  settings: ReliefSettings
  look: ReliefLook
  quality?: ReliefQuality
}

export interface TerrainAnalysisTileJob {
  dem: TerrainAnalysisDem
  z: number
  x: number
  y: number
  /** Pixels a side of the analysis tile. */
  size: number
  params: TerrainAnalysisTileParams | ReliefTileParams
}

/** Straight-alpha RGBA pixels of one tile. */
export interface TerrainAnalysisRgbaImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

const abortError = () => Object.assign(new Error('The terrain analysis tile left the view.'), { name: 'AbortError' })

/** Does a tile's arithmetic, now or when its turn comes; rejects if the tile is dropped first. */
export type TileTurns = <T>(work: () => T, signal?: AbortSignal) => Promise<T>

const atOnce: TileTurns = async (work) => work()

/**
 * One tile's arithmetic at a time, each after a `yieldThread`, so the messages and DEM reads that
 * arrived meanwhile are heard in between. Tiles whose heights are at hand would otherwise all be drawn
 * before the message cancelling them was read: a slider's old positions held up its last one.
 */
export function createTileTurns(yieldThread: (resume: () => void) => void): TileTurns {
  const waiting: { run: () => void; drop: () => void; signal?: AbortSignal }[] = []
  let booked = false
  const book = () => {
    if (booked || !waiting.length) return
    booked = true
    yieldThread(next)
  }
  const next = () => {
    booked = false
    let turn = waiting.shift()
    while (turn?.signal?.aborted) {
      turn.drop()
      turn = waiting.shift()
    }
    turn?.run()
    // Booked after the work, so what came in during it goes first.
    book()
  }
  return (work, signal) =>
    new Promise((resolve, reject) => {
      const run = () => {
        try {
          resolve(work())
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }
      waiting.push({ run, drop: () => reject(abortError()), signal })
      book()
    })
}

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
export function encodeTerrainAnalysisParams(params: TerrainAnalysisTileParams | ReliefTileParams): string {
  if (params.kind === 'relief') return `k=relief&${encodeReliefParams(params)}`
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
export function decodeTerrainAnalysisParams(query: string): TerrainAnalysisTileParams | ReliefTileParams {
  const fields = new Map<string, string>()
  for (const part of query.replace(/^\?/, '').split('&')) {
    if (!part) continue
    const at = part.indexOf('=')
    fields.set(at < 0 ? part : part.slice(0, at), at < 0 ? '' : part.slice(at + 1))
  }
  const kind = fields.get('k') ?? ''
  if (kind === 'relief') return { kind, ...decodeReliefParams(fields) }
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
  if (dem.fullPrecisionZoom) fields.p = dem.fullPrecisionZoom
  return encodeURIComponent(JSON.stringify(fields))
}

function decodeDem(text: string | undefined): TerrainAnalysisDem {
  const fields = JSON.parse(decodeURIComponent(text ?? '')) as Record<string, unknown>
  const { t: tiles, e: encoding, s: tileSize, z: maxZoom, m: minZoom, p: fullPrecisionZoom } = fields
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
  if (typeof fullPrecisionZoom === 'number') dem.fullPrecisionZoom = fullPrecisionZoom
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
  params: TerrainAnalysisTileParams | ReliefTileParams,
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

// ---------------------------------------------------------------------------------------------
// One tile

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
 * `turns` says when the arithmetic runs (`createTileTurns`); by default as soon as the heights are in.
 */
export async function renderTerrainAnalysisTile(
  job: TerrainAnalysisTileJob,
  load: DemTileLoad,
  signal?: AbortSignal,
  turns: TileTurns = atOnce,
): Promise<TerrainAnalysisRgbaImage | null> {
  if (signal?.aborted) throw abortError()
  const { dem, z, x, y, size, params } = job
  if (params.kind === 'relief') return renderReliefTile(job, params, load, signal, turns)
  const sun = params.kind === 'shade' ? terrainAnalysisTileSun(z, x, y, params.time ?? Date.now()) : null
  const plan = terrainAnalysisTilePlan(z, x, y, size, dem, terrainAnalysisMargins(params.kind, sun, size))
  const assemble = await loadPlanElevations(plan, dem, load, signal)
  if (!assemble) return null
  return turns(() => {
    const data = terrainAnalysisRgba(
      params.kind,
      {
        width: plan.width,
        height: plan.height,
        elevations: assemble(),
        cellSizeMeters: tileCellSizeMeters(z, y, size),
      },
      {
        filter: params.filter,
        slopeClasses: params.slopeClasses,
        sun: sun ?? undefined,
        crop: { col: plan.margins.west, row: plan.margins.north, width: size, height: size },
      },
    )
    return drawnTile(data, size)
  }, signal)
}

/**
 * Reads the DEM tiles of a plan. Gives the function that lays them out as the padded grid, for the
 * tile's turn, or null where the DEM has no tile under the map tile itself.
 */
async function loadPlanElevations(
  plan: TerrainAnalysisTilePlan,
  dem: TerrainAnalysisDem,
  load: DemTileLoad,
  signal?: AbortSignal,
): Promise<(() => Float32Array) | null> {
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
  return () => assembleTerrainElevations(plan, (tx, ty) => byKey.get(`${tx}/${ty}`) ?? null)
}

/** Measured relief tiles kept, so a change of contrast or colour only recolours them (about 1 MB each). */
export const RELIEF_MEASURED_TILES = 32

interface MeasuredRelief {
  values: ReliefValues
  /** The tile's own cells, softened, for a water level. */
  elevations: Float32Array
  demZoom: number
}

const measuredRelief = new Map<string, MeasuredRelief>()

/** Passes of `softenRounding`, each reading one cell further out. */
const SOFTEN_PASSES = 4

/** Cells kept round a tile for a red-cyan picture, whose two eyes read a little to either side. */
const ANAGLYPH_PAD = { across: anaglyphReach(), down: 1 }
const NO_PAD = { across: 0, down: 0 }

/**
 * Measures one relief tile, or finds it measured. Where the DEM has no tile at the zoom asked for,
 * the next coarser one is read: its detail stops at different zooms in different places.
 */
async function measureReliefTile(
  { dem, z, x, y, size }: Omit<TerrainAnalysisTileJob, 'params'>,
  { settings, quality }: Pick<ReliefTileParams, 'settings' | 'quality'>,
  load: DemTileLoad,
  signal?: AbortSignal,
  turns: TileTurns = atOnce,
  pad = NO_PAD,
): Promise<MeasuredRelief | null> {
  const key = `${dem.tiles[0]}|${size}+${pad.across}/${z}/${x}/${y}|${reliefMeasureKey(settings, quality)}`
  let measured = measuredRelief.get(key)
  if (measured) measuredRelief.delete(key)
  else {
    const cell = tileCellSizeMeters(z, y, size)
    const reach = reliefReach(settings, cell, quality) + (dem.fullPrecisionZoom ? SOFTEN_PASSES : 0)
    const across = reach + pad.across,
      down = reach + pad.down
    const margins = { west: across, east: across, north: down, south: down }
    let plan: TerrainAnalysisTilePlan | null = null
    let assemble: (() => Float32Array) | null = null
    for (let last = dem.maxZoom; !assemble && last >= (dem.minZoom ?? 0); last = plan.demZoom - 1) {
      plan = terrainAnalysisTilePlan(z, x, y, size, { ...dem, maxZoom: last }, margins)
      assemble = await loadPlanElevations(plan, dem, load, signal)
    }
    if (!plan || !assemble) return null
    const { width, height, demZoom } = plan
    const layOut = assemble
    measured = await turns(() => {
      const raster = { width, height, elevations: layOut(), cellSizeMeters: cell }
      if (dem.fullPrecisionZoom) raster.elevations = softenRounding(raster, demHeightStep(dem, demZoom), SOFTEN_PASSES)
      const crop = { col: reach, row: reach, width: size + 2 * pad.across, height: size + 2 * pad.down }
      const own = new Float32Array(crop.width * crop.height)
      for (let row = 0; row < crop.height; row++) {
        const from = (row + reach) * width + reach
        own.set(raster.elevations.subarray(from, from + crop.width), row * crop.width)
      }
      return { values: reliefValues(raster, settings, { crop, quality }), elevations: own, demZoom }
    }, signal)
  }
  measuredRelief.set(key, measured)
  if (measuredRelief.size > RELIEF_MEASURED_TILES) measuredRelief.delete(measuredRelief.keys().next().value!)
  return measured
}

async function renderReliefTile(
  job: TerrainAnalysisTileJob,
  params: ReliefTileParams,
  load: DemTileLoad,
  signal?: AbortSignal,
  turns: TileTurns = atOnce,
): Promise<TerrainAnalysisRgbaImage | null> {
  const pad = params.look.anaglyph ? ANAGLYPH_PAD : NO_PAD
  const measured = await measureReliefTile(job, params, load, signal, turns, pad)
  return measured && turns(() => colourReliefTile(job, params, measured, pad), signal)
}

function colourReliefTile(
  job: TerrainAnalysisTileJob,
  params: ReliefTileParams,
  measured: MeasuredRelief,
  pad: typeof NO_PAD,
): TerrainAnalysisRgbaImage | null {
  const { size } = job
  const { anaglyph } = params.look
  let data = reliefRgba(measured.values, params.look, measured.elevations)
  if (anaglyph) {
    const width = size + 2 * pad.across
    const both = anaglyphRgba({
      rgba: data,
      elevations: measured.elevations,
      width,
      height: size + 2 * pad.down,
      cellSizeMeters: tileCellSizeMeters(job.z, job.y, size),
      ...anaglyph,
    })
    data = new Uint8ClampedArray(size * size * 4)
    for (let row = 0; row < size; row++) {
      const from = ((row + pad.down) * width + pad.across) * 4
      data.set(both.subarray(from, from + size * 4), row * size * 4)
    }
  }
  return drawnTile(data, size)
}

/** The view whose contrast is wanted: what a map shows, and which part of it. */
export interface ReliefStretchRequest {
  dem: TerrainAnalysisDem
  settings: ReliefSettings
  quality?: ReliefQuality
  /** The map's zoom; the same tiles the map draws are measured. */
  zoom: number
  size: number
  bounds: { west: number; south: number; east: number; north: number }
  /** Only the cells inside the circle that fits the bounds, for a lens. */
  round?: boolean
}

export interface ReliefStretch {
  /** What `reliefStretch` gives for those cells; null with too few of them, or all alike. */
  range: [low: number, high: number] | null
  /** Heights of the ground shown, metres. */
  ground: [low: number, high: number] | null
  /** The coarsest elevation zoom read there, and the one the map asked for. */
  demZoom: number
  wantedZoom: number
}

/** Tiles read for one stretch at most, those nearest the middle first. */
const STRETCH_TILES = 9
/** Cells kept for one stretch at most, spread evenly. */
const STRETCH_CELLS = 60_000

/** The values on show in part of a map, for a contrast that suits them. Null with no ground there. */
export async function measureReliefStretch(
  { dem, settings, quality, zoom, size, bounds, round }: ReliefStretchRequest,
  load: DemTileLoad,
  signal?: AbortSignal,
  turns: TileTurns = atOnce,
): Promise<ReliefStretch | null> {
  const z = Math.max(0, Math.min(dem.maxZoom, Math.round(zoom + Math.log2(512 / size))))
  const across = 2 ** z
  const tileX = (lng: number) => ((lng + 180) / 360) * across
  const tileY = (lat: number) => {
    const s = Math.sin((lat * Math.PI) / 180)
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * across
  }
  const west = tileX(bounds.west),
    east = tileX(bounds.east),
    north = tileY(bounds.north),
    south = tileY(bounds.south)
  const midX = (west + east) / 2,
    midY = (north + south) / 2
  const tiles: { x: number; y: number; far: number }[] = []
  for (let y = Math.max(0, Math.floor(north)); y <= Math.min(across - 1, Math.floor(south)); y++)
    for (let x = Math.floor(west); x <= Math.floor(east); x++)
      tiles.push({ x, y, far: Math.hypot(x + 0.5 - midX, y + 0.5 - midY) })
  tiles.sort((a, b) => a.far - b.far)
  tiles.length = Math.min(tiles.length, STRETCH_TILES)
  const wantedZoom = terrainAnalysisTilePlan(z, 0, 0, size, dem, { west: 0, east: 0, north: 0, south: 0 }).demZoom
  const every = Math.max(1, Math.round(Math.sqrt(((east - west) * (south - north) * size * size) / STRETCH_CELLS)))
  const values: number[] = []
  let low = Infinity,
    high = -Infinity,
    demZoom = wantedZoom
  const measured = await Promise.all(
    tiles.map(({ x, y }) =>
      measureReliefTile(
        { dem, z, x: ((x % across) + across) % across, y, size },
        { settings, quality },
        load,
        signal,
        turns,
      ),
    ),
  )
  measured.forEach((tile, index) => {
    if (!tile) return
    const { x, y } = tiles[index]
    let any = false
    for (let row = 0; row < size; row += every)
      for (let col = 0; col < size; col += every) {
        const px = x + (col + 0.5) / size,
          py = y + (row + 0.5) / size
        if (px < west || px > east || py < north || py > south) continue
        if (round && Math.hypot((px - midX) / (east - west), (py - midY) / (south - north)) > 0.5) continue
        const cell = row * size + col
        const height = tile.elevations[cell]
        if (height !== height) continue
        values.push(tile.values.value[cell])
        if (height < low) low = height
        if (height > high) high = height
        any = true
      }
    if (any) demZoom = Math.min(demZoom, tile.demZoom)
  })
  if (!values.length) return null
  const range = reliefStretch({
    view: settings.view,
    width: values.length,
    height: 1,
    value: Float32Array.from(values),
  })
  return { range, ground: [low, high], demZoom, wantedZoom }
}

/** A tile's picture, or `null` when every pixel is clear. */
function drawnTile(data: Uint8ClampedArray, size: number): TerrainAnalysisRgbaImage | null {
  for (let i = 3; i < data.length; i += 4) if (data[i]) return { width: size, height: size, data }
  return null
}

// ---------------------------------------------------------------------------------------------
// DEM tiles: fetch, decode, cache

export interface DemTileLoaderOptions {
  /** The tile's bytes, or `null` where the host has no tile (a 404). Throw for a failed read. */
  fetchTile: (url: string, signal: AbortSignal) => Promise<Blob | ArrayBuffer | null>
  /** RGBA pixels of an image (`tileSize`² × 4). */
  decodeImage: (bytes: Blob | ArrayBuffer) => Promise<ArrayLike<number>>
  cacheTiles?: number
  maxRequests?: number
  lingerMs?: number
}

/**
 * Loads DEM tiles for analysis: at most `maxRequests` reads at once, decoded tiles kept in an LRU
 * of `cacheTiles`, one read shared by every job that wants the same tile while it is in flight,
 * and that read aborted once every job waiting for it has been gone for `lingerMs` (at once while it is
 * still queued). A tile the host does not have is remembered as missing; a failed read is not, so the
 * next job asks again.
 */
export function createDemTileLoader({
  fetchTile,
  decodeImage,
  cacheTiles = TERRAIN_ANALYSIS_DEM_CACHE_TILES,
  maxRequests = TERRAIN_ANALYSIS_MAX_DEM_REQUESTS,
  lingerMs = TERRAIN_ANALYSIS_DEM_LINGER_MS,
}: DemTileLoaderOptions): DemTileLoad & { requests: () => number } {
  const cache = createTerrainTileCache(cacheTiles, { lingerMs })
  const slots = createRequestSlots(maxRequests)
  let requests = 0
  const load = async (dem: TerrainAnalysisDem, tile: { z: number; x: number; y: number }, signal?: AbortSignal) => {
    const url = demSourceTileUrl(dem, tile)
    const data = await cache.get(
      `${dem.encoding}|${url}`,
      async (active, begin) => {
        await slots.acquire(active)
        begin()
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
  | { type: 'stretch'; id: number; request: ReliefStretchRequest }
  | { type: 'cancel'; id: number }

export type TerrainAnalysisWorkerReply = {
  id: number
  image?: ImageBitmap | TerrainAnalysisRgbaImage | null
  stretch?: ReliefStretch | null
  error?: string
}

/** A tile's picture: an `ImageBitmap` from the worker, or pixels drawn on this thread. */
export type TerrainAnalysisTileImage = ImageBitmap | TerrainAnalysisRgbaImage

export interface TerrainAnalysisRenderer {
  render(job: TerrainAnalysisTileJob, signal?: AbortSignal): Promise<TerrainAnalysisTileImage | null>
  /** `measureReliefStretch` where the tiles are measured, so what is on the map is not measured twice. */
  stretch(request: ReliefStretchRequest, signal?: AbortSignal): Promise<ReliefStretch | null>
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
  let loadHere: DemTileLoad | null = null
  const loader = () => (loadHere ??= createDemTileLoader({ fetchTile: fetchDemTile, decodeImage: decodeDemImage }))
  // A pause between tiles matters most here, where they hold up the page itself.
  const turns = createTileTurns((resume) => setTimeout(resume, 0))
  const here = (job: TerrainAnalysisTileJob, signal?: AbortSignal) =>
    renderHere ? renderHere(job, signal) : renderTerrainAnalysisTile(job, loader(), signal, turns)
  let nextId = 1
  const pending = new Map<
    number,
    { resolve: (reply: TerrainAnalysisWorkerReply) => void; reject: (error: Error) => void }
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
      else reply.resolve(event.data)
    }
    target.onerror = (event: ErrorEvent) => {
      event.preventDefault?.()
      fail(target, event.message || 'an error outside a tile')
    }
    target.onmessageerror = () => fail(target, 'a message the page could not read')
  }

  const ask = (
    target: Worker,
    message: (id: number) => TerrainAnalysisWorkerMessage,
    signal?: AbortSignal,
  ): Promise<TerrainAnalysisWorkerReply> => {
    const id = nextId++
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (!pending.delete(id)) return
        target.postMessage({ type: 'cancel', id } satisfies TerrainAnalysisWorkerMessage)
        reject(abortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.set(id, {
        resolve: (reply) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(reply)
        },
        reject: (error) => {
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
      })
      target.postMessage(message(id))
    })
  }

  return {
    get mode() {
      return worker ? 'worker' : 'page'
    },
    render(job, signal) {
      if (signal?.aborted) return Promise.reject(abortError())
      if (!worker) return here(job, signal)
      return ask(worker, (id) => ({ type: 'tile', id, job }), signal).then((reply) => reply.image ?? null)
    },
    stretch(request, signal) {
      if (signal?.aborted) return Promise.reject(abortError())
      if (!worker) return measureReliefStretch(request, loader(), signal, turns)
      return ask(worker, (id) => ({ type: 'stretch', id, request }), signal).then((reply) => reply.stretch ?? null)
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
