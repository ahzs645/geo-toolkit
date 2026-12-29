import { describe, expect, it, vi } from 'vitest'
import { createTerrainTileCache } from './terrainTileCache.js'

describe('decoded terrain tile cache', () => {
  it('reuses overlapping tiles and evicts the least recently used tile', async () => {
    const cache = createTerrainTileCache(2)
    const load = vi.fn(async () => new Float32Array([800]))
    await cache.get('a', load)
    await cache.get('b', load)
    await cache.get('a', load)
    await cache.get('c', load)
    await cache.get('a', load)
    await cache.get('b', load)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('deduplicates in-flight loads without cancelling another consumer', async () => {
    const cache = createTerrainTileCache()
    let complete!: (data: Float32Array) => void
    let active!: AbortSignal
    const load = vi.fn((signal: AbortSignal) => {
      active = signal
      return new Promise<Float32Array>((resolve) => {
        complete = resolve
      })
    })
    const abort = new AbortController()
    const first = cache.get('a', load, abort.signal)
    const second = cache.get('a', load)
    abort.abort()
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(active.aborted).toBe(false)
    complete(new Float32Array([123]))
    expect((await second)[0]).toBe(123)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('aborts when every consumer leaves and retries failures instead of caching them', async () => {
    const cache = createTerrainTileCache()
    const abort = new AbortController()
    let active!: AbortSignal
    const pending = cache.get(
      'a',
      (signal) => {
        active = signal
        return new Promise<Float32Array>(() => {})
      },
      abort.signal,
    )
    abort.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(active.aborted).toBe(true)
    const load = vi.fn(async () => new Float32Array([700]))
    await cache.get('a', load)
    await expect(
      cache.get('bad', async () => {
        throw new Error('503')
      }),
    ).rejects.toThrow('503')
    expect((await cache.get('bad', load))[0]).toBe(700)
    expect(load).toHaveBeenCalledTimes(2)
    cache.clear()
    await cache.get('a', load)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('gives a load that has begun a moment to be asked for again before it is aborted', async () => {
    vi.useFakeTimers()
    try {
      const cache = createTerrainTileCache(4, { lingerMs: 300 })
      const signals: AbortSignal[] = []
      let finish!: (data: Float32Array) => void
      const load = (signal: AbortSignal, begin: () => void) => {
        signals.push(signal)
        begin()
        return new Promise<Float32Array>((resolve) => (finish = resolve))
      }
      const dropped = async (key: string, using = load) => {
        const abort = new AbortController()
        const waiting = cache.get(key, using, abort.signal)
        abort.abort()
        await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
      }
      await dropped('a')
      vi.advanceTimersByTime(299)
      const again = cache.get('a', load)
      vi.advanceTimersByTime(1000)
      expect(signals).toHaveLength(1)
      expect(signals[0].aborted).toBe(false)
      finish(new Float32Array([700]))
      expect((await again)[0]).toBe(700)

      await dropped('b')
      vi.advanceTimersByTime(300)
      expect(signals[1].aborted).toBe(true)
      // One still queued has nothing worth keeping.
      await dropped('c', (signal) => {
        signals.push(signal)
        return new Promise(() => {})
      })
      expect(signals[2].aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

it('shares stored PNGs across consumers, expires old bytes, and tolerates unavailable storage', async () => {
  const { createTerrainTileStore } = await import('./terrainTileCache.js')
  const entries = new Map<string, Response>()
  const storage = {
    match: vi.fn(async (key: string) => entries.get(key)?.clone()),
    put: vi.fn(async (key: string, value: Response) => {
      entries.set(key, value.clone())
    }),
    keys: vi.fn(async () => [...entries.keys()]),
    delete: vi.fn(async (key: string) => entries.delete(key)),
  }
  const open = vi.fn(async () => storage)
  vi.stubGlobal('caches', { open })
  try {
    const store = createTerrainTileStore('host-terrain-v1')
    const bytes = new Uint8Array([1, 2, 3]).buffer
    await store.write('https://example.com/tile', bytes)
    expect(open).toHaveBeenCalledWith('host-terrain-v1')
    expect(new Uint8Array((await store.read('https://example.com/tile'))!)).toEqual(new Uint8Array([1, 2, 3]))
    entries.set('https://example.com/old', new Response(bytes, { headers: { 'x-geo-toolkit-cached-at': '1' } }))
    expect(await store.read('https://example.com/old')).toBeNull()
    expect(storage.delete).toHaveBeenCalledWith('https://example.com/old')
    vi.stubGlobal('caches', {
      open: async () => {
        throw new Error('quota')
      },
    })
    expect(await store.read('https://example.com/tile')).toBeNull()
    await expect(store.write('https://example.com/tile', bytes)).resolves.toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
  }
})
