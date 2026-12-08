/** Raster-tile report pictures without WebGL. Importing this module does not need a browser. */
export type RasterTilePoint = readonly [longitude: number, latitude: number]

export interface RasterTileLayoutOptions {
  /** Picture dimensions in logical pixels; projection coordinates use these same units. */
  width: number
  height: number
  /** Output pixels per logical pixel, (0, 4], default 1. */
  scale?: number
  /** Integer tile zoom limits, 0–22; defaults 0 and 18. */
  minZoom?: number
  maxZoom?: number
  /** Fraction of each dimension the points may occupy, (0, 1]; defaults to 0.8 on each axis. */
  paddingRatio?: { x: number; y: number }
}

export interface RasterTile {
  x: number
  y: number
  z: number
}

export interface RasterTilePlacement extends RasterTile {
  /** Top-left of this 256-pixel tile within the picture, in logical pixels. */
  left: number
  top: number
}

export interface RasterTileSnapshotLayout {
  width: number
  height: number
  scale: number
  pixelWidth: number
  pixelHeight: number
  zoom: number
  tiles: readonly RasterTilePlacement[]
  project: (point: RasterTilePoint) => { x: number; y: number }
}

export interface RasterTileSnapshotOptions extends RasterTileLayoutOptions {
  /** XYZ raster tiles. The caller owns the provider choice, access, and attribution. */
  tileUrl: (tile: RasterTile) => string
  /** Canvas fill behind missing tiles; default '#edf2f7'. */
  background?: string
  /** Per-tile deadline in milliseconds, (0, 60000], default 8000. */
  timeoutMs?: number
  signal?: AbortSignal
}

export interface RasterTileSnapshot {
  imageDataUrl: string
  zoom: number
  project: RasterTileSnapshotLayout['project']
  /** Tile placements requested, including repeated world copies. */
  tileCount: number
  loadedTileCount: number
  failedTileCount: number
}

const TILE_SIZE = 256
const MERCATOR_LATITUDE = 85.0511287798066
const MAX_TILES = 128

function inRange(value: number, min: number, max: number, name: string) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be finite and between ${min} and ${max}`)
  }
}

function validPoint(point: RasterTilePoint): boolean {
  return (
    Array.isArray(point) &&
    Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) &&
    Math.abs(point[0]) <= 180 &&
    Math.abs(point[1]) <= 90
  )
}

function worldX(longitude: number) {
  return ((longitude + 180) / 360) % 1
}

function worldY(latitude: number) {
  const sin = Math.sin((Math.max(-MERCATOR_LATITUDE, Math.min(MERCATOR_LATITUDE, latitude)) * Math.PI) / 180)
  return Math.max(0, Math.min(1, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)))
}

/**
 * Pure XYZ-tile layout. Invalid coordinates are ignored; at least one valid point is required.
 * Longitudes use the shortest circular interval, so a network crossing ±180° stays together.
 * The chosen zoom never goes below minZoom, even if that means some points fall outside the picture.
 * Limits: 8192 pixels per output axis, 16,777,216 output pixels, and 128 tile placements.
 */
export function layoutRasterTileSnapshot(
  points: readonly RasterTilePoint[],
  { width, height, scale = 1, minZoom = 0, maxZoom = 18, paddingRatio = { x: 0.8, y: 0.8 } }: RasterTileLayoutOptions,
): RasterTileSnapshotLayout {
  inRange(width, Number.MIN_VALUE, 8192, 'width')
  inRange(height, Number.MIN_VALUE, 8192, 'height')
  inRange(scale, Number.MIN_VALUE, 4, 'scale')
  inRange(minZoom, 0, 22, 'minZoom')
  inRange(maxZoom, minZoom, 22, 'maxZoom')
  if (!Number.isInteger(minZoom) || !Number.isInteger(maxZoom)) throw new RangeError('Tile zooms must be integers')
  inRange(paddingRatio.x, Number.MIN_VALUE, 1, 'paddingRatio.x')
  inRange(paddingRatio.y, Number.MIN_VALUE, 1, 'paddingRatio.y')
  const pixelWidth = Math.ceil(width * scale)
  const pixelHeight = Math.ceil(height * scale)
  if (
    pixelWidth < 1 ||
    pixelHeight < 1 ||
    pixelWidth > 8192 ||
    pixelHeight > 8192 ||
    pixelWidth * pixelHeight > 16_777_216
  ) {
    throw new RangeError('Raster snapshot exceeds the output pixel limit')
  }
  const valid = points.filter(validPoint)
  if (!valid.length) throw new RangeError('A raster snapshot needs at least one valid longitude/latitude point')
  const xs = valid.map(([longitude]) => worldX(longitude)).sort((a, b) => a - b)
  let gap = -1
  let start = xs[0]
  for (let i = 0; i < xs.length; i++) {
    const next = i + 1 < xs.length ? xs[i + 1] : xs[0] + 1
    if (next - xs[i] > gap) {
      gap = next - xs[i]
      start = next % 1
    }
  }
  const end = start + 1 - gap
  const ys = valid.map(([, latitude]) => worldY(latitude))
  const north = ys.reduce((a, b) => Math.min(a, b), 1)
  const south = ys.reduce((a, b) => Math.max(a, b), 0)
  let zoom = minZoom
  for (let z = maxZoom; z >= minZoom; z--) {
    const size = TILE_SIZE * 2 ** z
    if ((end - start) * size <= width * paddingRatio.x && (south - north) * size <= height * paddingRatio.y) {
      zoom = z
      break
    }
  }
  const count = 2 ** zoom
  const size = TILE_SIZE * count
  const centerX = (start + end) / 2
  const left = centerX * size - width / 2
  const top = ((north + south) / 2) * size - height / 2
  const tiles: RasterTilePlacement[] = []
  for (
    let y = Math.max(0, Math.floor(top / TILE_SIZE));
    y <= Math.min(count - 1, Math.ceil((top + height) / TILE_SIZE) - 1);
    y++
  ) {
    for (let x = Math.floor(left / TILE_SIZE); x <= Math.ceil((left + width) / TILE_SIZE) - 1; x++) {
      if (tiles.length === MAX_TILES) throw new RangeError(`Raster snapshot exceeds the ${MAX_TILES}-tile limit`)
      tiles.push({ x: ((x % count) + count) % count, y, z: zoom, left: x * TILE_SIZE - left, top: y * TILE_SIZE - top })
    }
  }
  return {
    width,
    height,
    scale,
    pixelWidth,
    pixelHeight,
    zoom,
    tiles,
    project(point) {
      if (!validPoint(point)) throw new RangeError('Cannot project an invalid longitude/latitude point')
      const x = worldX(point[0])
      return { x: (x + Math.round(centerX - x)) * size - left, y: worldY(point[1]) * size - top }
    },
  }
}

function abortError() {
  return new DOMException('Raster snapshot was cancelled', 'AbortError')
}

function drawTile(
  url: string,
  tile: RasterTilePlacement,
  context: CanvasRenderingContext2D,
  scale: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    let done = false
    const cleanup = (cancel: boolean) => {
      done = true
      clearTimeout(timer)
      image.onload = null
      image.onerror = null
      signal.removeEventListener('abort', cancelLoad)
      if (cancel) image.removeAttribute('src')
    }
    const cancelLoad = () => {
      if (done) return
      cleanup(true)
      reject(abortError())
    }
    const failed = () => {
      if (done) return
      cleanup(true)
      resolve(false)
    }
    image.crossOrigin = 'anonymous'
    image.decoding = 'async'
    image.onload = () => {
      if (done) return
      try {
        context.drawImage(image, tile.left * scale, tile.top * scale, TILE_SIZE * scale, TILE_SIZE * scale)
        cleanup(false)
        resolve(true)
      } catch {
        failed()
      }
    }
    image.onerror = failed
    const timer = setTimeout(failed, timeoutMs)
    signal.addEventListener('abort', cancelLoad, { once: true })
    if (signal.aborted) cancelLoad()
    else image.src = url
  })
}

/**
 * Browser-only Canvas2D raster export; the import and layout helper are DOM-free.
 * Failed or timed-out tiles leave the background visible and are counted. A caller may retain
 * its own analytical figure when every tile fails. Cancellation rejects instead of returning a partial map.
 */
export async function renderRasterTileSnapshot(
  points: readonly RasterTilePoint[],
  { tileUrl, background = '#edf2f7', timeoutMs = 8000, signal, ...options }: RasterTileSnapshotOptions,
): Promise<RasterTileSnapshot> {
  if (signal?.aborted) throw abortError()
  const layout = layoutRasterTileSnapshot(points, options)
  inRange(timeoutMs, Number.MIN_VALUE, 60_000, 'timeoutMs')
  if (typeof document === 'undefined' || typeof Image === 'undefined')
    throw new Error('Raster snapshots need browser Canvas2D')
  const urls = layout.tiles.map(({ x, y, z }) => {
    const url = tileUrl({ x, y, z })
    if (typeof url !== 'string' || !url.trim()) throw new TypeError('tileUrl must return a nonempty URL')
    return url
  })
  const canvas = document.createElement('canvas')
  canvas.width = layout.pixelWidth
  canvas.height = layout.pixelHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas2D is unavailable for the raster snapshot')
  context.fillStyle = background
  context.fillRect(0, 0, canvas.width, canvas.height)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  try {
    const loaded = await Promise.all(
      layout.tiles.map((tile, i) => drawTile(urls[i], tile, context, layout.scale, timeoutMs, controller.signal)),
    )
    if (controller.signal.aborted) throw abortError()
    const imageDataUrl = canvas.toDataURL('image/png')
    if (!imageDataUrl.startsWith('data:image/png')) throw new Error('Canvas did not produce a PNG snapshot')
    const loadedTileCount = loaded.filter(Boolean).length
    return {
      imageDataUrl,
      zoom: layout.zoom,
      project: layout.project,
      tileCount: layout.tiles.length,
      loadedTileCount,
      failedTileCount: layout.tiles.length - loadedTileCount,
    }
  } catch (error) {
    controller.abort()
    throw error
  } finally {
    signal?.removeEventListener('abort', cancel)
  }
}
