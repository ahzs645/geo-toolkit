/**
 * Warming the tiles a layer will ask for next (a timeline's next frame): which Web Mercator tiles
 * cover a view at the zoom a raster source draws, their URLs, and a fetch of them a few at a time
 * that a newer view or frame aborts. The browser's HTTP cache (or a host's own cache behind a
 * custom protocol) then answers the map when the frame changes. DOM-free.
 */

export interface TileAddress {
  z: number
  x: number
  y: number
}

/** `[west, south, east, north]`, degrees. */
export type TileBounds = readonly [number, number, number, number]

const clampLatitude = (latitude: number) => Math.max(-85.0511, Math.min(85.0511, latitude))

/**
 * The zoom MapLibre draws a raster source of `tileSize` at for a map zoom: rounded, as raster
 * sources are, and clamped to the source's range.
 */
export function rasterTileZoom(mapZoom: number, tileSize = 512, minZoom = 0, maxZoom = 22): number {
  return Math.max(minZoom, Math.min(maxZoom, Math.round(mapZoom + Math.log2(512 / tileSize))))
}

/**
 * The tiles covering `bounds` at zoom `z`, nearest the middle first, at most `maxTiles` of them
 * (the rest of a very wide view is left to the map). Crossing the antimeridian wraps `x`.
 */
export function tilesCovering(bounds: TileBounds, z: number, maxTiles = 64): TileAddress[] {
  const n = 2 ** z
  const column = (longitude: number) => Math.floor(((longitude + 180) / 360) * n)
  const row = (latitude: number) => {
    const rad = (clampLatitude(latitude) * Math.PI) / 180
    return Math.min(
      n - 1,
      Math.max(0, Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n)),
    )
  }
  const [west, south, east, north] = bounds
  const x0 = column(west)
  const x1 = column(east < west ? east + 360 : east)
  const y0 = row(north)
  const y1 = row(south)
  const cx = (x0 + x1) / 2
  const cy = (y0 + y1) / 2
  const tiles: (TileAddress & { d: number })[] = []
  for (let x = x0; x <= Math.min(x1, x0 + n - 1); x += 1)
    for (let y = y0; y <= y1; y += 1) tiles.push({ z, x: ((x % n) + n) % n, y, d: (x - cx) ** 2 + (y - cy) ** 2 })
  tiles.sort((a, b) => a.d - b.d)
  return tiles.slice(0, maxTiles).map(({ z: tz, x, y }) => ({ z: tz, x, y }))
}

/**
 * A tile's Web Mercator bounds as `minx,miny,maxx,maxy`, character for character as MapLibre 5+
 * writes `{bbox-epsg-3857}` (full float precision, the same arithmetic): a prefetched URL must be
 * the one the map then asks for, or the browser's cache does not know it.
 */
export function tileBbox3857({ z, x, y }: TileAddress): string {
  const radius = 6378137
  const extent = 2 * Math.PI * radius
  const minX = -Math.PI * radius
  const minY = Math.PI * radius - extent
  const tileExtent = extent / Math.pow(2, z)
  const row = Math.pow(2, z) - y - 1
  return `${minX + x * tileExtent},${minY + row * tileExtent},${minX + (x + 1) * tileExtent},${minY + (row + 1) * tileExtent}`
}

/** Fills a tile template's `{z}`, `{x}`, `{y}` and `{bbox-epsg-3857}` as MapLibre does. */
export function tileUrl(template: string, tile: TileAddress): string {
  return template
    .replace(/\{z\}/g, String(tile.z))
    .replace(/\{x\}/g, String(tile.x))
    .replace(/\{y\}/g, String(tile.y))
    .replace(/\{bbox-epsg-3857\}/g, tileBbox3857(tile))
}

export interface PrefetchOptions {
  /** Loads one URL; a rejection is ignored (the map asks again and reports it). */
  load: (url: string, signal: AbortSignal) => Promise<unknown>
  /** Requests in flight at once (default 3): a public host is shared with the map's own. */
  concurrency?: number
  signal?: AbortSignal
}

/** Loads `urls` a few at a time; resolves with how many loaded once all are done or the signal aborts. */
export async function prefetchUrls(urls: readonly string[], { load, concurrency = 3, signal }: PrefetchOptions) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  signal?.addEventListener('abort', stop, { once: true })
  if (signal?.aborted) stop()
  let next = 0
  let loaded = 0
  const worker = async () => {
    while (next < urls.length && !controller.signal.aborted) {
      const url = urls[next++]
      try {
        await load(url, controller.signal)
        loaded += 1
      } catch {
        // The map makes its own request for the tile and reports a failure there.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, urls.length)) }, worker))
  signal?.removeEventListener('abort', stop)
  return loaded
}

/** The default `load`: a GET the HTTP cache keeps, as MapLibre's own request for the tile would be. */
export function fetchForCache(url: string, signal: AbortSignal): Promise<unknown> {
  return fetch(url, { signal, credentials: 'same-origin' }).then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.arrayBuffer()
  })
}
