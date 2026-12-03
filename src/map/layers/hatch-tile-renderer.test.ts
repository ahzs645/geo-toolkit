import { describe, expect, it } from 'vitest'
import { organicHatchRecipe } from '../../patterns/recipe.js'
import { mercatorUnit } from '../../patterns/hatch-tiles.js'
import {
  createHatchTileRenderer,
  createHatchTileRendererPool,
  hatchWorkerCount,
  HATCH_WORKER_POOL_MAX,
} from './hatch-tile-renderer.js'

const land = [
  [
    [-124, 50],
    [-120, 50],
    [-120, 54],
    [-124, 54],
  ] as [number, number][],
]

describe('hatch tile renderer without a worker', () => {
  it('draws a tile of the areas sent, and drops a tile aborted while it waits', async () => {
    const renderer = createHatchTileRenderer(null)
    renderer.setAreas('a', { land })
    const [u, v] = mercatorUnit(-122, 52)
    const job = {
      areas: 'a',
      recipe: organicHatchRecipe({ style: 'patch' }),
      anchor: [-125, 55] as [number, number],
      z: 6,
      x: Math.floor(u * 64),
      y: Math.floor(v * 64),
      tileSize: 256,
      pixelRatio: 1,
    }
    const image = await renderer.render(job)
    expect(image?.width).toBe(256)
    const abort = new AbortController()
    const dropped = renderer.render(job, abort.signal)
    abort.abort()
    await expect(dropped).rejects.toMatchObject({ name: 'AbortError' })
    renderer.dropAreas('a')
    expect(await renderer.render(job)).toBeNull()
    renderer.dispose()
  })
})

/** A worker stand-in: records what it is sent, answers nothing until told, and can fail. */
class FakeWorker {
  sent: unknown[] = []
  terminated = false
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: (() => void) | null = null
  postMessage(message: unknown) {
    this.sent.push(message)
  }
  terminate() {
    this.terminated = true
  }
  crash(message = 'out of memory') {
    this.onerror?.({ message, preventDefault() {} } as ErrorEvent)
  }
}

describe('hatch tile renderer with a worker that fails', () => {
  const job = {
    areas: 'a',
    recipe: organicHatchRecipe({ style: 'patch' }),
    anchor: [-125, 55] as [number, number],
    z: 6,
    x: Math.floor(mercatorUnit(-122, 52)[0] * 64),
    y: Math.floor(mercatorUnit(-122, 52)[1] * 64),
    tileSize: 256,
    pixelRatio: 1,
  }

  it('rejects the tiles it held, starts another worker and sends it the areas again', async () => {
    const workers: FakeWorker[] = []
    const renderer = createHatchTileRenderer(() => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker as unknown as Worker
    })
    const events: string[] = []
    renderer.subscribe((event) => events.push(`${event.type}: ${event.reason}`))
    renderer.setAreas('a', { land })
    const waiting = renderer.render(job)
    workers[0].crash()
    await expect(waiting).rejects.toThrow('The hatch worker stopped (out of memory)')
    expect(workers[0].terminated).toBe(true)
    expect(workers).toHaveLength(2)
    expect(workers[1].sent).toEqual([{ type: 'areas', key: 'a', areas: { land } }])
    expect(events).toEqual(['restart: out of memory'])
    expect(renderer.mode).toBe('worker')
    renderer.dispose()
  })

  it('draws on the page’s thread once the worker has failed too often', async () => {
    const workers: FakeWorker[] = []
    const renderer = createHatchTileRenderer(
      () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker as unknown as Worker
      },
      { maxRestarts: 1 },
    )
    renderer.setAreas('a', { land })
    workers[0].crash()
    workers[1].crash('again')
    expect(workers).toHaveLength(2)
    expect(renderer.mode).toBe('page')
    // The areas sent before are prepared here, so tiles draw.
    expect((await renderer.render(job))?.width).toBe(256)
    renderer.dispose()
  })

  it('ignores a failure from a worker it has already replaced', () => {
    const workers: FakeWorker[] = []
    const renderer = createHatchTileRenderer(() => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker as unknown as Worker
    })
    workers[0].crash()
    workers[0].crash()
    expect(workers).toHaveLength(2)
    renderer.dispose()
  })
})

describe('hatch tile renderer pool', () => {
  const job = {
    areas: 'a',
    recipe: organicHatchRecipe({ style: 'patch' }),
    anchor: [-125, 55] as [number, number],
    z: 6,
    x: 0,
    y: 0,
    tileSize: 256,
    pixelRatio: 1,
  }

  it('sends the areas to every worker and each tile to the one with the fewest in hand', async () => {
    const workers = [new FakeWorker(), new FakeWorker(), new FakeWorker()]
    const pool = createHatchTileRendererPool(
      workers.map((worker) => createHatchTileRenderer(worker as unknown as Worker)),
    )
    pool.setAreas('a', { land })
    for (const worker of workers) expect(worker.sent).toEqual([{ type: 'areas', key: 'a', areas: { land } }])
    const tiles = [pool.render(job), pool.render(job), pool.render(job), pool.render(job)]
    const ids = workers.map((worker) =>
      worker.sent.filter((m) => (m as { type: string }).type === 'tile').map((m) => (m as { id: number }).id),
    )
    expect(ids.map((list) => list.length)).toEqual([2, 1, 1])
    // The second and third workers finish; the next tile goes to whichever has none left.
    workers[1].onmessage?.({ data: { id: ids[1][0], image: null } } as MessageEvent)
    await tiles[1]
    pool.render(job)
    expect(workers[1].sent.filter((m) => (m as { type: string }).type === 'tile')).toHaveLength(2)
    expect(pool.mode).toBe('worker')
    pool.dispose()
    expect(workers.every((worker) => worker.terminated)).toBe(true)
    await Promise.allSettled(tiles)
  })

  it('leaves one core for the page and draws in at most a few workers', () => {
    expect(hatchWorkerCount(undefined)).toBe(1)
    expect(hatchWorkerCount(2)).toBe(1)
    expect(hatchWorkerCount(4)).toBe(3)
    expect(hatchWorkerCount(32)).toBe(HATCH_WORKER_POOL_MAX)
  })
})
