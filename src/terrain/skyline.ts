/**
 * Adapted from LiDAR Lens (MIT, © 2026 Tim Daw), see NOTICE-LIDAR-LENS.md
 *
 * The skyline from a place: for every bearing, how high the ground stands against the sky, how far
 * away that ground is and how sure the answer is; which ground can be seen; and which named peaks.
 *
 * Ground comes as rings (`SkylineRing`): fine cells near the observer and coarser ones farther out,
 * because a ridge 100 km away needs no metre-sized cells. `planSkyline` picks the rings for a range
 * within a budget of DEM tiles, `loadSkylineRing` reads one, `computeSkyline` sweeps them.
 *
 * Geometry: positions, distances and bearings are worked on the Gaussian conformal sphere of the
 * WGS84 ellipsoid at the observer, which holds distances to centimetres and true bearings to about
 * an arc-second over 200 km (plain spherical bearings are up to 0.1° out, a fifth of the Sun).
 * Apparent altitude is the exact angle on a sphere enlarged to R / (1 − k), the usual way to allow
 * for light bending with the air (k = 0.13 on an ordinary day). Heights are bare ground as the DEM
 * has it: no trees or buildings.
 *
 * No DOM, MapLibre or Node APIs, so a page, a worker and the phone app share it.
 */
import {
  groundWindowCell,
  groundWindowLngLat,
  loadGroundWindow,
  wrapDemTile,
  type DemTileLoad,
  type GroundWindow,
  type TerrainAnalysisDem,
} from './dem-grid.js'
import { demResolutionMeters, lngLatToMercator } from './terrain.js'

const RAD = Math.PI / 180
const WGS84_A = 6378137
const WGS84_E2 = 0.00669437999014

/** The usual refraction coefficient: light bends to follow about an eighth of the Earth's curve. */
export const STANDARD_REFRACTION = 0.13
/** Refraction to choose from: none, an ordinary day, and a strong bend such as over cold ground. */
export const REFRACTION_CHOICES = [0, STANDARD_REFRACTION, 0.25] as const
export const SKYLINE_BEARINGS = 1440
export const MAX_SKYLINE_RANGE_METERS = 200_000

export interface SkylineObserver {
  lng: number
  lat: number
  /** Height of the eye above the ground, metres. */
  eyeMeters: number
}

// ---------------------------------------------------------------------------------------------
// Distances, bearings and altitudes

export interface LocalSphere {
  /** Radius that fits the ellipsoid best at the observer, metres. */
  radiusMeters: number
  /** Distance along the ground and true bearing (0 to 360) from the observer to a place. */
  to(lng: number, lat: number): { distanceMeters: number; bearing: number }
  /** The place at a true bearing and distance. */
  from(bearing: number, distanceMeters: number): [lng: number, lat: number]
}

interface SphereFrame extends LocalSphere {
  /** Conformal latitude's sine and cosine, and the scaled longitude difference, for a place. */
  alpha: number
  sinChi0: number
  cosChi0: number
  chi(lat: number): [sin: number, cos: number]
}

/**
 * The Gaussian conformal sphere at a place: the sphere of radius √(MN) with latitude and longitude
 * mapped so angles are kept and distances near the place are true.
 */
function sphereFrame(lng0: number, lat0: number): SphereFrame {
  const e = Math.sqrt(WGS84_E2)
  const sin0 = Math.sin(lat0 * RAD),
    cos0 = Math.cos(lat0 * RAD)
  const radiusMeters = (WGS84_A * Math.sqrt(1 - WGS84_E2)) / (1 - WGS84_E2 * sin0 * sin0)
  const alpha = Math.sqrt(1 + (WGS84_E2 / (1 - WGS84_E2)) * cos0 ** 4)
  const isometric = (sinLat: number) => Math.atanh(sinLat) - e * Math.atanh(e * sinLat)
  const sinChi0 = sin0 / alpha,
    cosChi0 = Math.sqrt(1 - sinChi0 * sinChi0)
  const shift = Math.atanh(sinChi0) - alpha * isometric(sin0)
  const chi = (lat: number): [number, number] => {
    const q = alpha * isometric(Math.sin(lat * RAD)) + shift
    return [Math.tanh(q), 1 / Math.cosh(q)]
  }
  return {
    radiusMeters,
    alpha,
    sinChi0,
    cosChi0,
    chi,
    to(lng, lat) {
      const [sinChi, cosChi] = chi(lat)
      const turn = ((((lng - lng0 + 540) % 360) + 360) % 360) - 180
      const dLng = turn * RAD * alpha
      const east = cosChi * Math.sin(dLng),
        north = cosChi0 * sinChi - sinChi0 * cosChi * Math.cos(dLng),
        up = sinChi0 * sinChi + cosChi0 * cosChi * Math.cos(dLng)
      return {
        distanceMeters: Math.atan2(Math.hypot(east, north), up) * radiusMeters,
        bearing: (Math.atan2(east, north) / RAD + 360) % 360,
      }
    },
    from(bearing, distanceMeters) {
      const angle = distanceMeters / radiusMeters
      const s = Math.sin(angle),
        c = Math.cos(angle),
        northing = Math.cos(bearing * RAD),
        easting = Math.sin(bearing * RAD)
      const sinChi = sinChi0 * c + cosChi0 * s * northing
      const dLng = Math.atan2(easting * s * cosChi0, c - sinChi0 * sinChi)
      const q = (Math.atanh(sinChi) - shift) / alpha
      // The ellipsoid's latitude from its isometric latitude; each round gains over two digits.
      let sinLat = Math.tanh(q)
      for (let i = 0; i < 4; i++) sinLat = Math.tanh(q + e * Math.atanh(e * sinLat))
      return [lng0 + dLng / alpha / RAD, Math.asin(sinLat) / RAD]
    },
  }
}

/** Distances and true bearings from one place, good to centimetres and arc-seconds within 200 km. */
export function localSphere(lng: number, lat: number): LocalSphere {
  const { radiusMeters, to, from } = sphereFrame(lng, lat)
  return { radiusMeters, to, from }
}

/**
 * Apparent altitude in degrees of a point at an elevation and ground distance, seen from an eye at
 * an elevation: exact on a sphere of radius `radiusMeters / (1 − refraction)`.
 */
export function apparentAltitude(
  eyeElevationMeters: number,
  targetElevationMeters: number,
  distanceMeters: number,
  { radiusMeters = 6371008.8, refraction = STANDARD_REFRACTION }: { radiusMeters?: number; refraction?: number } = {},
): number {
  const bent = radiusMeters / (1 - refraction)
  const angle = distanceMeters / bent
  // (bent + target)·cos(angle) − (bent + eye), written so two Earth-sized numbers are never subtracted.
  const above =
    targetElevationMeters - eyeElevationMeters - 2 * (bent + targetElevationMeters) * Math.sin(angle / 2) ** 2
  return Math.atan2(above, (bent + targetElevationMeters) * Math.sin(angle)) / RAD
}

/** The dip of a level sea horizon in degrees (negative) and its distance, from an eye above the sea. */
export function seaHorizon(
  eyeElevationMeters: number,
  { radiusMeters = 6371008.8, refraction = STANDARD_REFRACTION }: { radiusMeters?: number; refraction?: number } = {},
): { altitude: number; distanceMeters: number } {
  const bent = radiusMeters / (1 - refraction)
  const angle = Math.acos(bent / (bent + Math.max(0, eyeElevationMeters)))
  return { altitude: -angle / RAD, distanceMeters: angle * bent }
}

// ---------------------------------------------------------------------------------------------
// Which ground to read

/** DEM tiles a skyline may read: a phone's budget is about 6 MB of Mapterhorn tiles, a desktop's 14. */
export const SKYLINE_TILE_BUDGET = { phone: 48, desktop: 112 } as const

export interface SkylineRingPlan {
  zoom: number
  fromMeters: number
  toMeters: number
  /** Ground size of a cell at the observer's latitude. */
  cellMeters: number
  /** DEM tiles the ring reads. */
  tiles: number
}

export interface SkylinePlan {
  rings: SkylineRingPlan[]
  tiles: number
  rangeMeters: number
}

export interface SkylinePlanOptions {
  center: readonly [lng: number, lat: number]
  rangeMeters: number
  dem: Pick<TerrainAnalysisDem, 'tileSize' | 'maxZoom' | 'minZoom'>
  /** Most DEM tiles to read (default the desktop budget). */
  maxTiles?: number
  /** Most cells a side of one ring's window (default 1792: 12 MB of elevations). */
  maxCells?: number
}

const cellSize = (dem: Pick<TerrainAnalysisDem, 'tileSize'>, lat: number, zoom: number) =>
  (demResolutionMeters(lat, zoom) * 256) / dem.tileSize

/** Mercator's scale changes across a wide ring: how much wider to read so its poleward side is reached. */
const mercatorPad = (lat: number, meters: number) => 1 + (Math.tan(Math.abs(lat) * RAD) + 0.05) * (meters / 6371008.8)

/** Whether a DEM tile holds any ground between two distances of a place. */
function tileInRing(
  center: readonly [number, number],
  tileSize: number,
  ring: Pick<SkylineRingPlan, 'zoom' | 'fromMeters' | 'toMeters' | 'cellMeters'>,
  x: number,
  y: number,
): boolean {
  const [mx, my] = lngLatToMercator(center[0], center[1])
  const n = 2 ** ring.zoom,
    tileMeters = tileSize * ring.cellMeters
  // A pixel of slack all round, for the neighbours the bilinear reads take in.
  const slack = 2 / tileSize
  const left = x - mx * n - slack,
    right = x + 1 - mx * n + slack,
    top = y - my * n - slack,
    bottom = y + 1 - my * n + slack
  const near = Math.hypot(Math.max(0, left, -right), Math.max(0, top, -bottom))
  const far = Math.hypot(Math.max(-left, right), Math.max(-top, bottom))
  const pad = mercatorPad(center[1], ring.toMeters)
  return near * tileMeters <= ring.toMeters * pad && far * tileMeters >= ring.fromMeters / pad
}

function countRingTiles(center: readonly [number, number], tileSize: number, ring: Omit<SkylineRingPlan, 'tiles'>) {
  const [mx, my] = lngLatToMercator(center[0], center[1])
  const n = 2 ** ring.zoom
  const reach = Math.ceil((ring.toMeters * mercatorPad(center[1], ring.toMeters)) / (tileSize * ring.cellMeters)) + 1
  let tiles = 0
  for (let y = Math.floor(my * n) - reach; y <= Math.floor(my * n) + reach; y++)
    for (let x = Math.floor(mx * n) - reach; x <= Math.floor(mx * n) + reach; x++)
      if (y >= 0 && y < n && tileInRing(center, tileSize, ring, x, y)) tiles++
  return tiles
}

/**
 * Rings for a range within a tile budget. Every ring reaches the same number of its own tiles from
 * the observer, so a cell takes up about the same angle at every distance; the budget sets how many
 * tiles that is. If even the smallest rings are too many, the finest zooms are given up.
 */
export function planSkyline(options: SkylinePlanOptions): SkylinePlan {
  const { center, dem, maxTiles = SKYLINE_TILE_BUDGET.desktop, maxCells = 1792 } = options
  if (!Number.isFinite(center[0]) || !(Math.abs(center[1]) <= 80))
    throw new Error('Choose a place between 80°S and 80°N.')
  if (!(options.rangeMeters > 0)) throw new Error('The skyline range must be a positive distance.')
  const rangeMeters = Math.min(options.rangeMeters, MAX_SKYLINE_RANGE_METERS)
  const build = (first: number, reach: number): SkylinePlan => {
    const rings: SkylineRingPlan[] = []
    let from = 0
    for (let zoom = first; zoom >= (dem.minZoom ?? 0) && from < rangeMeters; zoom--) {
      const cellMeters = cellSize(dem, center[1], zoom)
      const span = reach * dem.tileSize * cellMeters
      // A last ring a sliver wide would read a whole zoom for nothing: stretch this one over it.
      const toMeters = span * 1.15 >= rangeMeters || zoom === (dem.minZoom ?? 0) ? rangeMeters : span
      const ring = { zoom, fromMeters: from, toMeters, cellMeters }
      rings.push({ ...ring, tiles: countRingTiles(center, dem.tileSize, ring) })
      from = toMeters
    }
    return { rings, tiles: rings.reduce((sum, ring) => sum + ring.tiles, 0), rangeMeters }
  }
  const most = Math.min(3, maxCells / 2 / 1.15 / dem.tileSize)
  let plan = build(dem.maxZoom, 0.5)
  for (let first = dem.maxZoom; first >= (dem.minZoom ?? 0); first--) {
    for (let reach = most; reach >= 0.5; reach -= 0.125) {
      plan = build(first, reach)
      if (plan.tiles <= maxTiles) return plan
    }
  }
  return plan
}

/** One ring of ground: cells between two distances of the observer. */
export interface SkylineRing {
  fromMeters: number
  toMeters: number
  window: GroundWindow
  /** Cell size of the coarsest ground in the ring, where some of it was filled from a coarser zoom. */
  sourceCellMeters?: number
}

/** A DEM tile, or where that zoom has none the part of the nearest coarser tile that covers it. */
async function tileOrCoarser(
  dem: TerrainAnalysisDem,
  tile: { z: number; x: number; y: number },
  load: DemTileLoad,
  signal?: AbortSignal,
): Promise<{ data: ArrayLike<number>; up: number } | null> {
  const T = dem.tileSize
  for (let up = 0; tile.z - up >= (dem.minZoom ?? 0); up++) {
    const scale = 2 ** up
    let data: ArrayLike<number> | null = null
    try {
      const parent = { z: tile.z - up, x: Math.floor(tile.x / scale), y: Math.floor(tile.y / scale) }
      data = await load(dem, parent, signal)
    } catch (error) {
      // One tile that could not be read costs its detail, not the skyline; a cancel stops it all.
      if (signal?.aborted) throw error
    }
    if (!data) continue
    if (up === 0) return { data, up }
    const out = new Float32Array(T * T)
    const left = ((tile.x % scale) * T) / scale,
      top = ((tile.y % scale) * T) / scale
    for (let row = 0; row < T; row++) {
      const y = Math.min(T - 1, Math.max(0, top + (row + 0.5) / scale - 0.5))
      const y0 = Math.min(T - 2, Math.floor(y)),
        fy = y - y0
      for (let col = 0; col < T; col++) {
        const x = Math.min(T - 1, Math.max(0, left + (col + 0.5) / scale - 0.5))
        const x0 = Math.min(T - 2, Math.floor(x)),
          fx = x - x0,
          i = y0 * T + x0
        out[row * T + col] =
          (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + T] * (1 - fx) + data[i + T + 1] * fx) * fy
      }
    }
    return { data: out, up }
  }
  return null
}

/**
 * Reads one ring of a plan. Only tiles with ground in the ring are asked for, so the hole in the
 * middle (already read finer) and the corners stay NaN. Null where the DEM has nothing there.
 */
export async function loadSkylineRing(options: {
  ring: SkylineRingPlan
  center: readonly [lng: number, lat: number]
  dem: TerrainAnalysisDem
  load: DemTileLoad
  signal?: AbortSignal
}): Promise<SkylineRing | null> {
  const { ring, center, dem, load, signal } = options
  const unread = new Float32Array(dem.tileSize * dem.tileSize).fill(NaN)
  const n = 2 ** ring.zoom
  const [mx] = lngLatToMercator(center[0], center[1])
  let read = 0,
    coarsest = 0,
    asked = false
  const window = await loadGroundWindow({
    dem,
    center,
    radiusMeters: ring.toMeters * mercatorPad(center[1], ring.toMeters) + 2 * ring.cellMeters,
    maxCells: Infinity,
    maxZoom: ring.zoom,
    signal,
    load: async (source, tile) => {
      if (tile.z !== ring.zoom) return null
      // The window first asks whether this zoom has the place at all. Coarser tiles stand in for
      // missing ones here, so it need not wait, and rings asked for together queue nearest first.
      if (!asked) {
        asked = true
        return unread
      }
      // Tiles come wrapped; the one nearest the observer is the one meant.
      const x = tile.x + Math.round((mx * n - tile.x) / n) * n
      if (!tileInRing(center, dem.tileSize, ring, x, tile.y)) return unread
      const address = wrapDemTile(ring.zoom, tile.x, tile.y)
      const found = address && (await tileOrCoarser(source, address, load, signal))
      if (!found) return unread
      read++
      coarsest = Math.max(coarsest, found.up)
      return found.data
    },
  })
  if (!window || read === 0) return null
  const { fromMeters, toMeters, cellMeters } = ring
  return { fromMeters, toMeters, window, sourceCellMeters: cellMeters * 2 ** coarsest }
}

// ---------------------------------------------------------------------------------------------
// Rays over the rings

interface RayTracer {
  frame: SphereFrame
  groundMeters: number
  eyeElevation: number
  bentRadius: number
  /** Sample distances, near to far, and each ring's first sample. */
  distances: Float64Array
  ringStart: number[]
  /** Fills `slope` (tangent of the apparent altitude) and `ground` for a bearing's first `count` samples. */
  trace(bearing: number, count: number, slope: Float64Array, ground: Float32Array): void
  /** Tangent of the apparent altitude of an elevation at a distance. */
  slopeOf(elevation: number, distanceMeters: number): number
}

/** Elevation at a position in cells: bilinear, the nearest cell beside missing ground, else NaN. */
function sampleCells(window: GroundWindow, col: number, row: number): number {
  const { width, height, elevations } = window
  if (!(col >= 0 && row >= 0 && col <= width - 1 && row <= height - 1)) return NaN
  const c = Math.min(width - 2, Math.floor(col)),
    r = Math.min(height - 2, Math.floor(row))
  const fx = col - c,
    fy = row - r,
    i = r * width + c
  const value =
    (elevations[i] * (1 - fx) + elevations[i + 1] * fx) * (1 - fy) +
    (elevations[i + width] * (1 - fx) + elevations[i + width + 1] * fx) * fy
  if (value === value) return value
  return elevations[(fy < 0.5 ? r : r + 1) * width + (fx < 0.5 ? c : c + 1)]
}

/** Samples between exact positions: over 64 of them a great circle bends under a cell in Mercator. */
const RAY_BLOCK = 64

function createRayTracer(observer: SkylineObserver, rings: readonly SkylineRing[], refraction: number): RayTracer {
  if (!(refraction < 1)) throw new Error('The refraction coefficient must be below 1.')
  if (!(observer.eyeMeters >= 0)) throw new Error('The eye height must be 0 m or more.')
  const frame = sphereFrame(observer.lng, observer.lat)
  let groundMeters = NaN
  for (const { window } of rings) {
    groundMeters = sampleCells(window, ...groundWindowCell(window, observer.lng, observer.lat))
    if (groundMeters === groundMeters) break
  }
  const eyeElevation = groundMeters + observer.eyeMeters
  const bentRadius = frame.radiusMeters / (1 - refraction)

  const distances: number[] = [],
    ringStart: number[] = [],
    steps: number[] = []
  for (const { window, fromMeters, toMeters } of rings) {
    // Half a cell, so a ridge one cell wide is always met near its full height.
    const step = window.cellSizeMeters / 2
    ringStart.push(distances.length)
    steps.push(step)
    // The ground underfoot is not a skyline: start a cell and a half out.
    for (let i = 0, d = Math.max(fromMeters, 3 * step); d < toMeters; d = Math.max(fromMeters, 3 * step) + ++i * step)
      distances.push(d)
  }
  ringStart.push(distances.length)
  const cot = new Float64Array(distances.length),
    cosec = new Float64Array(distances.length)
  distances.forEach((d, i) => {
    const sin = Math.sin(d / bentRadius)
    cot[i] = Math.cos(d / bentRadius) / sin
    cosec[i] = 1 / sin
  })
  const corner = rings.map(({ window }) => {
    const [west, south, east, north] = window.bounds
    const [x0, y0] = lngLatToMercator(west, north),
      [x1, y1] = lngLatToMercator(east, south)
    return { x0, y0, perX: window.width / (x1 - x0), perY: window.height / (y1 - y0) }
  })
  const eyeRadius = bentRadius + eyeElevation
  return {
    frame,
    groundMeters,
    eyeElevation,
    bentRadius,
    distances: Float64Array.from(distances),
    ringStart,
    slopeOf(elevation, distanceMeters) {
      const angle = distanceMeters / bentRadius
      return (Math.cos(angle) - eyeRadius / (bentRadius + elevation)) / Math.sin(angle)
    },
    trace(bearing, count, slope, ground) {
      rings.forEach(({ window }, r) => {
        const first = ringStart[r],
          last = Math.min(count, ringStart[r + 1])
        if (first >= last) return
        const { x0, y0, perX, perY } = corner[r]
        const cellAt = (distance: number): [number, number] => {
          const [x, y] = lngLatToMercator(...frame.from(bearing, distance))
          return [(x - x0) * perX - 0.5, (y - y0) * perY - 0.5]
        }
        let [col, row] = cellAt(distances[first])
        for (let block = first; block < last; block += RAY_BLOCK) {
          const [colEnd, rowEnd] = cellAt(distances[block] + RAY_BLOCK * steps[r])
          const dCol = (colEnd - col) / RAY_BLOCK,
            dRow = (rowEnd - row) / RAY_BLOCK
          for (let i = block, end = Math.min(last, block + RAY_BLOCK); i < end; i++) {
            const elevation = sampleCells(window, col + dCol * (i - block), row + dRow * (i - block))
            ground[i] = elevation
            slope[i] = cot[i] - (cosec[i] * eyeRadius) / (bentRadius + elevation)
          }
          col = colEnd
          row = rowEnd
        }
      })
    },
  }
}

// ---------------------------------------------------------------------------------------------
// The skyline

/** Why a bearing's skyline is not certain (bits of `Skyline.flags`; 0 is certain). */
export const SKYLINE_FLAG = {
  /** Ground on the bearing could not be read, so something higher may stand there. */
  missingGround: 1,
  /** Another ridge at a very different distance is nearly as high: which one is the skyline is a close call. */
  rivalRidge: 2,
  /** The skyline is at the end of the range read, so ground beyond may stand higher. */
  rangeEnd: 4,
} as const

export interface SkylineOptions {
  /** Refraction coefficient k (default 0.13). */
  refraction?: number
  /** Bearings swept, evenly from true north (default 1440, every quarter degree). */
  bearings?: number
  /** Ridges within this many arc-minutes of the skyline are rivals (default 3). */
  rivalArcminutes?: number
  /** Also work out which ground is seen, as one raster a ring of at most `maxCells` a side. */
  seenGround?: { maxCells: number } | null
}

export interface Skyline {
  observer: SkylineObserver
  refraction: number
  /** Elevation of the ground under the observer, and of the eye. */
  groundMeters: number
  eyeElevationMeters: number
  /** How far out ground was read. */
  rangeMeters: number
  /** Number of bearings: index `i` is the true bearing `i × 360 / count`. */
  count: number
  /** Per bearing: apparent altitude in degrees; NaN with no ground read on the bearing. */
  altitude: Float32Array
  /** Per bearing: distance to the skyline, metres. */
  distance: Float32Array
  /** Per bearing: elevation of the ground on the skyline, metres. */
  elevation: Float32Array
  /** Per bearing: longitude then latitude of the skyline. */
  positions: Float64Array
  /** Per bearing: `SKYLINE_FLAG` bits, 0 when certain. */
  flags: Uint8Array
  /** Per bearing: distance of the rival ridge, 0 with none. */
  rivalDistance: Float32Array
  /**
   * The horizon nearer than some distance, for placing what stands in front of the skyline:
   * `nearHorizon[i × nodes.length + j]` is the highest altitude within `nodes[j]` metres.
   */
  nodes: Float32Array
  nearHorizon: Float32Array
  seenGround: SeenGround[]
}

/** Which ground of one ring can be seen, on its own Mercator raster. */
export interface SeenGround {
  width: number
  height: number
  /** 0 outside the ring or no ground, 1 seen, 2 hidden. Rows run north to south. */
  cells: Uint8Array
  /** West, south, east, north of the outer edges. */
  bounds: readonly [number, number, number, number]
  seenSquareMeters: number
  groundSquareMeters: number
}

const NODES = 256

/**
 * Sweeps the skyline over rings of ground, near to far. Null when there is no ground under the
 * observer. A sweep over the near rings alone is a true answer for their range (`rangeMeters`), so
 * a page can show it while the far ones load.
 */
export function computeSkyline(
  observer: SkylineObserver,
  rings: readonly SkylineRing[],
  options: SkylineOptions = {},
): Skyline | null {
  const { refraction = STANDARD_REFRACTION, bearings: count = SKYLINE_BEARINGS, rivalArcminutes = 3 } = options
  if (!rings.length) return null
  const tracer = createRayTracer(observer, rings, refraction)
  if (!Number.isFinite(tracer.groundMeters)) return null
  const { distances, ringStart, frame } = tracer
  const samples = distances.length
  const rangeMeters = rings[rings.length - 1].toMeters
  const altitude = new Float32Array(count).fill(NaN),
    distance = new Float32Array(count),
    elevation = new Float32Array(count).fill(NaN),
    positions = new Float64Array(count * 2).fill(NaN),
    flags = new Uint8Array(count),
    rivalDistance = new Float32Array(count)
  const nodes = Float32Array.from({ length: NODES }, (_, j) =>
    j === NODES - 1 ? rangeMeters : distances[0] * (rangeMeters / distances[0]) ** (j / (NODES - 1)),
  )
  const nearHorizon = new Float32Array(count * NODES).fill(NaN)
  const seen = options.seenGround ? seenGroundStore(tracer, rings, count, options.seenGround.maxCells) : null

  const slope = new Float64Array(samples),
    ground = new Float32Array(samples)
  const close = (rivalArcminutes / 60) * RAD
  for (let b = 0; b < count; b++) {
    tracer.trace((b * 360) / count, samples, slope, ground)
    let best = -Infinity,
      at = -1,
      node = 0
    for (let i = 0; i < samples; i++) {
      while (node < NODES && distances[i] > nodes[node])
        nearHorizon[b * NODES + node++] = at < 0 ? NaN : Math.atan(best) / RAD
      const value = slope[i]
      if (value > best) {
        best = value
        at = i
      } else if (value !== value) flags[b] |= SKYLINE_FLAG.missingGround
      if (seen) seen.keep(b, i, best)
    }
    while (node < NODES) nearHorizon[b * NODES + node++] = at < 0 ? NaN : Math.atan(best) / RAD
    if (at < 0) continue
    altitude[b] = Math.atan(best) / RAD
    distance[b] = distances[at]
    elevation[b] = ground[at]
    positions.set(frame.from((b * 360) / count, distances[at]), b * 2)
    if (distances[at] > 0.97 * rangeMeters) flags[b] |= SKYLINE_FLAG.rangeEnd
    const rival = rivalRidge(slope, distances, at, close * (1 + best * best))
    if (rival >= 0) {
      flags[b] |= SKYLINE_FLAG.rivalRidge
      rivalDistance[b] = distances[rival]
    }
  }
  return {
    observer: { lng: observer.lng, lat: observer.lat, eyeMeters: observer.eyeMeters },
    refraction,
    groundMeters: tracer.groundMeters,
    eyeElevationMeters: tracer.eyeElevation,
    rangeMeters,
    count,
    altitude,
    distance,
    elevation,
    positions,
    flags,
    rivalDistance,
    nodes,
    nearHorizon,
    seenGround: seen ? rings.map((ring, r) => seen.raster(ring, ringStart[r], r)) : [],
  }
}

/**
 * The highest other ridge within `close` of the skyline and at least 1.5 times nearer or farther,
 * or -1. It must be a ridge of its own, with ground dropping out of line between the two: on a
 * smooth plain the last kilometre before the horizon is as high, and there is no doubt about it.
 */
function rivalRidge(slope: Float64Array, distances: Float64Array, at: number, close: number): number {
  const top = slope[at]
  let rival = -1
  for (const way of [-1, 1]) {
    let valley = top
    for (let i = at + way; i >= 0 && i < slope.length; i += way) {
      const value = slope[i]
      if (value < valley) valley = value
      else if (
        value >= top - close &&
        value - valley >= close / 2 &&
        (way < 0 ? distances[i] * 1.5 <= distances[at] : distances[i] >= 1.5 * distances[at]) &&
        (rival < 0 || value > slope[rival])
      )
        rival = i
    }
  }
  return rival
}

/** Keeps each ray's rising horizon, thinned to the mask's cells, then judges the ground against it. */
function seenGroundStore(tracer: RayTracer, rings: readonly SkylineRing[], count: number, maxCells: number) {
  const { distances, ringStart, frame } = tracer
  const plans = rings.map(({ window }, r) => {
    const stride = Math.max(1, Math.ceil(window.width / maxCells))
    const every = stride * 2
    const length = Math.ceil((ringStart[r + 1] - ringStart[r]) / every)
    return { stride, every, horizon: new Float32Array(count * length), length }
  })
  let ring = 0
  return {
    keep(b: number, i: number, best: number) {
      if (i === 0) ring = 0
      while (i >= ringStart[ring + 1]) ring++
      const { every, horizon, length } = plans[ring]
      const offset = i - ringStart[ring]
      if (offset % every === 0) horizon[b * length + offset / every] = best
    },
    raster({ window, fromMeters, toMeters }: SkylineRing, start: number, r: number): SeenGround {
      const { stride, every, horizon, length } = plans[r]
      const width = Math.ceil(window.width / stride),
        height = Math.ceil(window.height / stride)
      const cells = new Uint8Array(width * height)
      const step = (window.cellSizeMeters / 2) * every
      const middle = (stride - 1) / 2
      let seenSquareMeters = 0,
        groundSquareMeters = 0
      const turnSin = new Float64Array(width),
        turnCos = new Float64Array(width),
        cols = new Int32Array(width)
      for (let c = 0; c < width; c++) {
        cols[c] = Math.min(window.width - 1, Math.round(c * stride + middle))
        const turn = (groundWindowLngLat(window, cols[c], 0)[0] - window.center[0]) * RAD * frame.alpha
        turnSin[c] = Math.sin(turn)
        turnCos[c] = Math.cos(turn)
      }
      const cosCenter = Math.cos(window.center[1] * RAD)
      for (let y = 0; y < height; y++) {
        const row = Math.min(window.height - 1, Math.round(y * stride + middle))
        const lat = groundWindowLngLat(window, 0, row)[1]
        const [sinChi, cosChi] = frame.chi(lat)
        const area = ((window.cellSizeMeters * stride * Math.cos(lat * RAD)) / cosCenter) ** 2
        for (let c = 0; c < width; c++) {
          const elevation = window.elevations[row * window.width + cols[c]]
          if (elevation !== elevation) continue
          const east = cosChi * turnSin[c],
            north = frame.cosChi0 * sinChi - frame.sinChi0 * cosChi * turnCos[c]
          // The chord's angle; within 200 km the sine is monotonic.
          const d = Math.asin(Math.min(1, Math.hypot(east, north))) * frame.radiusMeters
          if (d < fromMeters || d >= toMeters) continue
          groundSquareMeters += area
          const turn = ((Math.atan2(east, north) / (2 * Math.PI) + 1) % 1) * count
          const b0 = Math.floor(turn) % count,
            b1 = (b0 + 1) % count,
            f = turn - Math.floor(turn)
          // The horizon short of this cell: the last one kept at least half a cell nearer.
          const k = Math.min(length - 1, Math.floor((d - distances[start] - window.cellSizeMeters / 2) / step))
          const horizonAt = (b: number) =>
            k >= 0
              ? horizon[b * length + k]
              : r > 0
                ? plans[r - 1].horizon[(b + 1) * plans[r - 1].length - 1]
                : -Infinity
          const h0 = horizonAt(b0),
            h1 = horizonAt(b1)
          const limit = h0 === -Infinity ? h1 : h1 === -Infinity ? h0 : h0 * (1 - f) + h1 * f
          // 5 cm of grace, or level ground flickers with the elevation's rounding.
          const visible = tracer.slopeOf(elevation, d) >= limit - 0.05 / d
          cells[y * width + c] = visible ? 1 : 2
          if (visible) seenSquareMeters += area
        }
      }
      const [west, north] = groundWindowLngLat(window, -0.5, -0.5)
      const [east, south] = groundWindowLngLat(window, width * stride - 0.5, height * stride - 0.5)
      return { width, height, cells, bounds: [west, south, east, north], seenSquareMeters, groundSquareMeters }
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Reading a skyline

export interface SkylineReading {
  /** The bearing asked for, 0 to 360. */
  bearing: number
  /** Index of the nearest swept bearing, whose ridge the distance and position are. */
  index: number
  /** Apparent altitude in degrees, interpolated between the swept bearings. */
  altitude: number
  distanceMeters: number
  elevationMeters: number
  lng: number
  lat: number
  /** `SKYLINE_FLAG` bits, and whether there are none. */
  flags: number
  certain: boolean
  rivalDistanceMeters: number | null
}

/** The skyline on a true bearing. */
export function skylineAt(skyline: Skyline, bearing: number): SkylineReading {
  const turned = ((bearing % 360) + 360) % 360
  const position = (turned / 360) * skyline.count
  const low = Math.floor(position) % skyline.count,
    high = (low + 1) % skyline.count,
    f = position - Math.floor(position)
  const index = f < 0.5 ? low : high
  const a = skyline.altitude[low],
    b = skyline.altitude[high]
  const blend = a * (1 - f) + b * f
  return {
    bearing: turned,
    index,
    altitude: Number.isFinite(blend) ? blend : skyline.altitude[index],
    distanceMeters: skyline.distance[index],
    elevationMeters: skyline.elevation[index],
    lng: skyline.positions[index * 2],
    lat: skyline.positions[index * 2 + 1],
    flags: skyline.flags[index],
    certain: skyline.flags[index] === 0,
    rivalDistanceMeters: skyline.rivalDistance[index] || null,
  }
}

export interface SkylineLineProperties {
  certain: boolean
  /** Bearings of the piece's ends; `toBearing` may pass 360. */
  fromBearing: number
  toBearing: number
  nearestMeters: number
  farthestMeters: number
}

export interface SkylineLines {
  type: 'FeatureCollection'
  features: {
    type: 'Feature'
    properties: SkylineLineProperties
    geometry: { type: 'LineString'; coordinates: [number, number][] }
  }[]
}

/**
 * The skyline as lines on the map. A piece ends where the ridge jumps in distance (over 15 % and
 * 60 m between neighbouring bearings), so no line crosses the valley between two ridges, and where
 * certain turns to uncertain. A ridge met on one bearing only is a point and is left out.
 */
export function skylineLines(skyline: Skyline): SkylineLines {
  const { count, distance, flags, positions } = skyline
  const spread = count / SKYLINE_BEARINGS
  const joined = (a: number, b: number) => {
    const da = distance[a],
      db = distance[b]
    return da > 0 && db > 0 && Math.abs(da - db) <= Math.max(60, (0.15 / Math.min(1, spread)) * Math.min(da, db))
  }
  let start = 0
  for (let i = 0; i < count; i++)
    if (!joined((i + count - 1) % count, i)) {
      start = i
      break
    }
  const features: SkylineLines['features'] = []
  let piece: number[] = []
  const finish = () => {
    if (piece.length > 1) {
      const away = piece.map((i) => distance[i % count])
      features.push({
        type: 'Feature',
        properties: {
          certain: flags[piece[0] % count] === 0 && flags[piece[1] % count] === 0,
          fromBearing: (piece[0] * 360) / count,
          toBearing: (piece[piece.length - 1] * 360) / count,
          nearestMeters: Math.min(...away),
          farthestMeters: Math.max(...away),
        },
        geometry: {
          type: 'LineString',
          coordinates: piece.map((i) => [positions[(i % count) * 2], positions[(i % count) * 2 + 1]]),
        },
      })
    }
  }
  const sure = (a: number, b: number) => flags[a % count] === 0 && flags[b % count] === 0
  for (let i = start; i <= start + count; i++) {
    if (!piece.length) {
      if (distance[i % count] > 0) piece = [i]
      continue
    }
    const last = piece[piece.length - 1]
    if (!joined(last % count, i % count)) {
      finish()
      piece = i < start + count && distance[i % count] > 0 ? [i] : []
    } else {
      if (piece.length > 1 && sure(last, i) !== sure(piece[0], piece[1])) {
        finish()
        piece = [last]
      }
      piece.push(i)
    }
  }
  finish()
  return { type: 'FeatureCollection', features }
}

/** Straight-alpha RGBA pixels of a seen-ground raster: a colour for hidden ground, one for seen, or none. */
export function seenGroundRgba(
  mask: Pick<SeenGround, 'cells'>,
  colors: {
    hidden?: readonly [number, number, number, number]
    seen?: readonly [number, number, number, number]
  },
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(mask.cells.length * 4)
  mask.cells.forEach((cell, i) => {
    const color = cell === 1 ? colors.seen : cell === 2 ? colors.hidden : undefined
    if (color) out.set(color, i * 4)
  })
  return out
}

// ---------------------------------------------------------------------------------------------
// Peaks

export interface SkylinePeak {
  name: string
  lng: number
  lat: number
  /** Surveyed elevation, where the source has one; otherwise it is read from the ground. */
  elevationMeters?: number | null
}

export interface PeakSight {
  peak: SkylinePeak
  status: 'visible' | 'borderline' | 'hidden'
  /** True bearing, distance and apparent altitude of the top. */
  bearing: number
  distanceMeters: number
  altitude: number
  elevationMeters: number
  /**
   * How much of the peak shows above the ridge in front of it, in arc-minutes; when hidden, how far
   * the top is below what hides it (negative). Ground within 300 m of the top (a twelfth of the
   * distance, if that is less) counts as the peak's own and never hides it.
   */
  marginArcminutes: number
  /** The margin within which the answer is borderline. */
  toleranceArcminutes: number
  /** False when ground in front of the peak could not be read. */
  certain: boolean
}

export interface PeakVisibilityOptions {
  /**
   * The ground the skyline was swept over. With it, each peak's top is found on the ground near its
   * mapped point and the sight line is checked on its exact bearing. Without it, a peak needs its
   * elevation and is held against the swept bearings either side.
   */
  rings?: readonly SkylineRing[]
  /** How far from its mapped point a peak's top is looked for (default 300 m: gazetteers round). */
  snapMeters?: number
}

/**
 * Whether each peak within range can be seen. Peaks nearer than 200 m, out of range, or without an
 * elevation from either source are left out. A result inside the tolerance is borderline
 * (`peakHeightError`, and ±0.05 for the refraction).
 */
export function peakVisibility(
  peaks: readonly SkylinePeak[],
  skyline: Skyline,
  { rings, snapMeters = 300 }: PeakVisibilityOptions = {},
): PeakSight[] {
  const { observer, refraction } = skyline
  const sphere = localSphere(observer.lng, observer.lat)
  const tracer = rings?.length ? createRayTracer(observer, rings, refraction) : null
  const slope = tracer && new Float64Array(tracer.distances.length),
    ground = tracer && new Float32Array(tracer.distances.length)
  const sights: PeakSight[] = []
  for (const peak of peaks) {
    let { distanceMeters, bearing } = sphere.to(peak.lng, peak.lat)
    if (!(distanceMeters >= 200) || distanceMeters > skyline.rangeMeters) continue
    let elevation = peak.elevationMeters ?? NaN
    let cellMeters = distanceMeters / 500
    const ring = rings?.find((each) => distanceMeters >= each.fromMeters && distanceMeters < each.toMeters)
    if (ring) {
      cellMeters = ring.window.cellSizeMeters
      const top = highestNear(ring.window, peak, Math.min(snapMeters, distanceMeters / 4))
      if (top) {
        ;({ distanceMeters, bearing } = sphere.to(top.lng, top.lat))
        if (!Number.isFinite(elevation)) elevation = top.elevationMeters
      }
    }
    if (!Number.isFinite(elevation)) continue
    const altitude = apparentAltitude(skyline.eyeElevationMeters, elevation, distanceMeters, {
      radiusMeters: sphere.radiusMeters,
      refraction,
    })
    // Ground on the peak's own top is not in front of it: from below, a summit often stands just
    // behind its own crest, and it is still the peak one sees. Stop 300 m short, less close by.
    const short = distanceMeters - Math.max(4 * cellMeters, Math.min(300, distanceMeters / 12))
    const tolerance =
      ((peakHeightError(cellMeters, ring?.sourceCellMeters) / distanceMeters +
        (0.05 * distanceMeters) / (2 * sphere.radiusMeters)) /
        RAD) *
      60
    let margin: number,
      certain = true
    if (tracer && slope && ground) {
      let samples = 0
      while (samples < tracer.distances.length && tracer.distances[samples] <= short) samples++
      tracer.trace(bearing, samples, slope, ground)
      // Hidden ground this deep ends the mountain's own face and starts what stands in front of it.
      const dip = (Math.max(1.5, tolerance / 4) / 60) * RAD
      let horizon = -Infinity,
        front = -Infinity
      for (let i = 0; i < samples; i++) {
        if (slope[i] > horizon) horizon = slope[i]
        else if (slope[i] < horizon - dip * (1 + horizon * horizon)) front = horizon
        else if (slope[i] !== slope[i]) certain = false
      }
      const above = (tangent: number) => (altitude - Math.atan(tangent) / RAD) * 60
      margin = above(horizon) < 0 ? above(horizon) : above(front)
    } else {
      const near = horizonWithin(skyline, bearing, short)
      margin = (altitude - near.altitude) * 60
      certain = near.certain
    }
    sights.push({
      peak,
      status: margin > tolerance ? 'visible' : margin < -tolerance ? 'hidden' : 'borderline',
      bearing,
      distanceMeters,
      altitude,
      elevationMeters: elevation,
      // Nothing at all in front: clear down to the horizontal and below.
      marginArcminutes: Math.min(margin, 90 * 60),
      toleranceArcminutes: tolerance,
      certain,
    })
  }
  return sights
}

/**
 * How far out a summit's height on the ground can be, metres. Sharp tops are lost between cells: on
 * Mapterhorn round Mount Robson, 23 tops stood 0.2 to 0.35 of a cell lower on each coarser zoom. And
 * where there is no LiDAR the ground itself is from satellites, some 10 m out on steep tops (more on
 * the sharpest: Mount Robson's 3954 m reads 3911 m).
 */
function peakHeightError(cellMeters: number, sourceCellMeters = cellMeters): number {
  return 1 + Math.min(10, 0.9 * sourceCellMeters) + 0.3 * cellMeters
}

/** The highest altitude within a distance on a bearing, between the two swept bearings beside it. */
function horizonWithin(skyline: Skyline, bearing: number, meters: number) {
  const { nodes, nearHorizon, count, flags } = skyline
  let node = nodes.length - 1
  while (node >= 0 && nodes[node] > meters) node--
  if (node < 0) return { altitude: -Infinity, certain: true }
  const position = (bearing / 360) * count
  const low = Math.floor(position) % count,
    high = (low + 1) % count,
    f = position - Math.floor(position)
  const a = nearHorizon[low * nodes.length + node],
    b = nearHorizon[high * nodes.length + node]
  const blend = a * (1 - f) + b * f
  return {
    altitude: Number.isFinite(blend) ? blend : Number.isFinite(a) ? a : Number.isFinite(b) ? b : -Infinity,
    certain: !((flags[low] | flags[high]) & SKYLINE_FLAG.missingGround),
  }
}

/** The highest cell within a distance of a place in a window. */
function highestNear(window: GroundWindow, place: { lng: number; lat: number }, meters: number) {
  const [col, row] = groundWindowCell(window, place.lng, place.lat)
  const reach = Math.max(1, meters / window.cellSizeMeters)
  let best = -1
  for (let r = Math.max(0, Math.ceil(row - reach)); r <= Math.min(window.height - 1, row + reach); r++)
    for (let c = Math.max(0, Math.ceil(col - reach)); c <= Math.min(window.width - 1, col + reach); c++) {
      if (Math.hypot(c - col, r - row) > reach) continue
      const i = r * window.width + c
      if (window.elevations[i] > (best < 0 ? -Infinity : window.elevations[best])) best = i
    }
  if (best < 0) return null
  const [lng, lat] = groundWindowLngLat(window, best % window.width, Math.floor(best / window.width))
  return { lng, lat, elevationMeters: window.elevations[best] }
}
