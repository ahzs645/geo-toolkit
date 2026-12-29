/** Bounded decoded-tile LRU and shared in-flight requests. Each JS realm owns its
 * decoded arrays; browser Cache Storage (`createTerrainTileStore`) shares validated
 * PNGs between workers, pages and later visits.
 *
 * A load nobody waits for any more is aborted. With `lingerMs`, one that has said it began
 * (the second argument of `load`) is given that long first, for a caller that drops a tile and
 * asks for it again at once, as a slider does at each step. */
export function createTerrainTileCache(limit = 128, { lingerMs = 0 }: { lingerMs?: number } = {}) {
  const completed = new Map<string, Float32Array>()
  interface Pending {
    promise: Promise<Float32Array>
    controller: AbortController
    users: number
    begun: boolean
    leaving?: ReturnType<typeof setTimeout>
  }
  const pending = new Map<string, Pending>()
  return {
    clear() {
      completed.clear()
    },
    async get(
      key: string,
      load: (signal: AbortSignal, begin: () => void) => Promise<Float32Array>,
      signal?: AbortSignal,
    ): Promise<Float32Array> {
      if (signal?.aborted) throw new DOMException('Terrain loading cancelled', 'AbortError')
      const hit = completed.get(key)
      if (hit) {
        completed.delete(key)
        completed.set(key, hit)
        return hit
      }
      let entry = pending.get(key)
      if (!entry || entry.controller.signal.aborted) {
        const controller = new AbortController()
        const next: Pending = {
          controller,
          users: 0,
          begun: false,
          promise: Promise.resolve(new Float32Array()),
        }
        const begin = () => {
          next.begun = true
        }
        next.promise = load(controller.signal, begin)
          .then((data) => {
            if (!controller.signal.aborted) {
              completed.set(key, data)
              while (completed.size > limit) completed.delete(completed.keys().next().value!)
            }
            return data
          })
          .finally(() => {
            clearTimeout(next.leaving)
            if (pending.get(key) === next) pending.delete(key)
          })
        pending.set(key, next)
        entry = next
      }
      entry.users++
      clearTimeout(entry.leaving)
      const active = entry
      return new Promise<Float32Array>((resolve, reject) => {
        let settled = false
        const finish = (data?: Float32Array, error?: unknown) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', cancel)
          active.users--
          if (!active.users && pending.get(key) === active) {
            if (lingerMs > 0 && active.begun)
              active.leaving = setTimeout(() => !active.users && active.controller.abort(), lingerMs)
            else active.controller.abort()
          }
          if (error) reject(error)
          else resolve(data!)
        }
        const cancel = () => finish(undefined, new DOMException('Terrain loading cancelled', 'AbortError'))
        signal?.addEventListener('abort', cancel, { once: true })
        active.promise.then(
          (data) => finish(data),
          (error) => finish(undefined, error),
        )
        if (signal?.aborted) cancel()
      })
    },
  }
}
export const terrainTileCache = createTerrainTileCache()

/** The Cache Storage name a host's tiles are kept under unless it names its own. */
export const DEFAULT_TERRAIN_STORAGE_NAME = 'geo-toolkit-terrarium-png-v1'
const MAX_STORED_TILES = 128
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const CACHED_AT_HEADER = 'x-geo-toolkit-cached-at'

export type TerrainTileStore = {
  read(url: string): Promise<ArrayBuffer | null>
  write(url: string, bytes: ArrayBuffer): Promise<void>
  remove(url: string): Promise<void>
}

/**
 * Validated tile PNGs in browser Cache Storage under `name`, at most 128 and
 * for a week. Storage failures never turn successful terrain into unknown
 * ground: a quota, private mode or disabled storage falls back to memory and
 * HTTP caching.
 */
export function createTerrainTileStore(name = DEFAULT_TERRAIN_STORAGE_NAME): TerrainTileStore {
  return {
    async read(url) {
      try {
        if (typeof caches === 'undefined') return null
        const cache = await caches.open(name)
        const response = await cache.match(url)
        if (!response) return null
        const age = Date.now() - Number(response.headers.get(CACHED_AT_HEADER) || 0)
        if (age > MAX_AGE_MS) {
          await cache.delete(url)
          return null
        }
        return await response.arrayBuffer()
      } catch {
        return null
      }
    },
    async write(url, bytes) {
      try {
        if (typeof caches === 'undefined') return
        const cache = await caches.open(name)
        await cache.put(
          url,
          new Response(bytes, { headers: { 'Content-Type': 'image/png', [CACHED_AT_HEADER]: String(Date.now()) } }),
        )
        const keys = await cache.keys()
        for (const key of keys.slice(0, Math.max(0, keys.length - MAX_STORED_TILES))) await cache.delete(key)
      } catch {
        /* Quota, private mode, or disabled storage: use memory/HTTP caching. */
      }
    },
    async remove(url) {
      try {
        if (typeof caches !== 'undefined') await (await caches.open(name)).delete(url)
      } catch {
        /* Optional cache. */
      }
    },
  }
}
