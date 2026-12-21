/**
 * Draws hatch map tiles for `MapHatchLayer`: in a worker where the page can start one, otherwise on
 * the page's thread one tile a task. Areas are sent once by key and projected there; each tile is a
 * job that an abort cancels while it still waits. One renderer serves every hatch layer of a page.
 *
 * A worker that fails (an error it throws outside a job, a message it cannot read, a crash) would
 * leave every tile it holds waiting for good. The renderer rejects those tiles at once, starts a new
 * worker from the factory and sends it the areas again, up to `maxRestarts` times; past that it draws
 * on the page's thread. Listeners hear each restart, so a layer can ask for its failed tiles again.
 */
import {
  prepareHatchAreas,
  renderHatchTile,
  type HatchEdge,
  type HatchTileAreas,
  type PreparedHatchAreas,
} from '../../patterns/hatch-tiles.js'
import type { HatchRgbaImage } from '../../patterns/raster.js'
import type { OrganicHatchRecipe } from '../../patterns/recipe.js'

export interface HatchTileJob {
  type: 'tile'
  id: number
  areas: string
  recipe: OrganicHatchRecipe
  anchor: [number, number]
  z: number
  x: number
  y: number
  tileSize: number
  pixelRatio: number
  /** The zoom the field is measured at; below `z`, the tile shows it enlarged (`renderHatchTile`). */
  fieldZoom?: number
  edge?: HatchEdge
}

export type HatchWorkerMessage =
  | { type: 'areas'; key: string; areas: HatchTileAreas }
  | { type: 'drop'; key: string }
  | { type: 'cancel'; id: number }
  | HatchTileJob

type Reply = { id: number; image?: HatchRgbaImage | null; error?: string }

export interface HatchRendererEvent {
  type: 'restart' | 'fallback'
  /** Why the worker stopped, as it reported it. */
  reason: string
}

export interface HatchTileRenderer {
  setAreas(key: string, areas: HatchTileAreas): void
  dropAreas(key: string): void
  render(job: Omit<HatchTileJob, 'type' | 'id'>, signal?: AbortSignal): Promise<HatchRgbaImage | null>
  /** Hears a worker restart, or the fall back to the page's thread. Returns the unsubscribe. */
  subscribe(listener: (event: HatchRendererEvent) => void): () => void
  /** Where tiles are drawn now. */
  readonly mode: 'worker' | 'page'
  dispose(): void
}

/** Workers started again after a failure before the renderer draws on the page's thread instead. */
export const HATCH_WORKER_MAX_RESTARTS = 2

const abortError = () => Object.assign(new Error('The hatch tile left the view.'), { name: 'AbortError' })

/**
 * A renderer posting to a worker, or drawing on this thread when there is none. Pass a factory to let
 * it start a worker again after one fails; a plain worker (or `null`) is used as it is, and a failure
 * then moves drawing to the page's thread.
 */
export function createHatchTileRenderer(
  source: Worker | null | (() => Worker | null),
  { maxRestarts = HATCH_WORKER_MAX_RESTARTS }: { maxRestarts?: number } = {},
): HatchTileRenderer {
  const factory = typeof source === 'function' ? source : null
  let worker: Worker | null = factory ? safely(factory) : (source as Worker | null)
  let restarts = 0
  let disposed = false
  let nextId = 1
  const pending = new Map<number, { resolve: (image: HatchRgbaImage | null) => void; reject: (error: Error) => void }>()
  /** Every area set, to send a new worker or to prepare here after a fall back. */
  const sent = new Map<string, HatchTileAreas>()
  const local = new Map<string, PreparedHatchAreas>()
  const listeners = new Set<(event: HatchRendererEvent) => void>()

  const prepareHere = (key: string) => {
    if (!local.has(key) && sent.has(key)) local.set(key, prepareHatchAreas(sent.get(key)!))
    return local.get(key)
  }

  function attach(target: Worker) {
    target.onmessage = (event: MessageEvent<Reply>) => {
      const reply = pending.get(event.data.id)
      if (!reply) return
      pending.delete(event.data.id)
      if (event.data.error) reply.reject(new Error(event.data.error))
      else reply.resolve(event.data.image ?? null)
    }
    target.onerror = (event: ErrorEvent) => {
      event.preventDefault?.()
      fail(target, event.message || 'The hatch worker stopped.')
    }
    target.onmessageerror = () => fail(target, 'The hatch worker sent a message the page could not read.')
  }

  /** The worker failed: reject what it held, then start another or draw here. */
  function fail(failed: Worker, reason: string) {
    if (disposed || failed !== worker) return
    failed.terminate()
    const error = new Error(`The hatch worker stopped (${reason}); the tile will be drawn again.`)
    for (const reply of pending.values()) reply.reject(error)
    pending.clear()
    worker = factory && restarts < maxRestarts ? safely(factory) : null
    if (worker) {
      restarts++
      attach(worker)
      for (const [key, areas] of sent) worker.postMessage({ type: 'areas', key, areas } satisfies HatchWorkerMessage)
    }
    const event: HatchRendererEvent = { type: worker ? 'restart' : 'fallback', reason }
    for (const listener of listeners) listener(event)
  }

  if (worker) attach(worker)

  return {
    get mode() {
      return worker ? 'worker' : 'page'
    },
    setAreas(key, areas) {
      sent.set(key, areas)
      local.delete(key)
      if (worker) worker.postMessage({ type: 'areas', key, areas } satisfies HatchWorkerMessage)
      else prepareHere(key)
    },
    dropAreas(key) {
      sent.delete(key)
      local.delete(key)
      if (worker) worker.postMessage({ type: 'drop', key } satisfies HatchWorkerMessage)
    },
    render(job, signal) {
      if (signal?.aborted) return Promise.reject(abortError())
      const id = nextId++
      return new Promise((resolve, reject) => {
        const onAbort = () => {
          if (!pending.delete(id)) return
          if (worker) worker.postMessage({ type: 'cancel', id } satisfies HatchWorkerMessage)
          reject(abortError())
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        const settle = {
          resolve: (image: HatchRgbaImage | null) => {
            signal?.removeEventListener('abort', onAbort)
            resolve(image)
          },
          reject: (error: Error) => {
            signal?.removeEventListener('abort', onAbort)
            reject(error)
          },
        }
        pending.set(id, settle)
        if (worker) {
          worker.postMessage({ type: 'tile', id, ...job } satisfies HatchWorkerMessage)
          return
        }
        // No worker: one tile a task, so the page keeps drawing frames between tiles.
        setTimeout(() => {
          if (!pending.delete(id)) return
          try {
            const areas = prepareHere(job.areas)
            settle.resolve(
              areas
                ? renderHatchTile(areas, job.recipe, job.anchor, job.z, job.x, job.y, {
                    tileSize: job.tileSize,
                    pixelRatio: job.pixelRatio,
                    fieldZoom: job.fieldZoom,
                    edge: job.edge,
                  })
                : null,
            )
          } catch (error) {
            settle.reject(error instanceof Error ? error : new Error(String(error)))
          }
        }, 0)
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      disposed = true
      worker?.terminate()
      for (const reply of pending.values()) reply.reject(abortError())
      pending.clear()
      local.clear()
      sent.clear()
      listeners.clear()
    },
  }
}

/** A worker from the factory, or `null` when it cannot start one. */
function safely(factory: () => Worker | null): Worker | null {
  try {
    return factory()
  } catch {
    return null
  }
}

/** At most this many hatch workers draw at once (`hatchWorkerCount`). */
export const HATCH_WORKER_POOL_MAX = 3

/** How many workers a page with `cores` logical cores draws hatch tiles in: one core left for the page. */
export function hatchWorkerCount(cores: number | undefined): number {
  const known = Number.isFinite(cores) && (cores as number) > 0 ? (cores as number) : 2
  return Math.max(1, Math.min(HATCH_WORKER_POOL_MAX, Math.floor(known) - 1))
}

/**
 * Several renderers drawing as one: every area set goes to each, and each tile to the one with the
 * fewest tiles in hand, so a zoom out that asks for a screen of tiles fills them side by side rather
 * than one after another. Each member keeps its own restarts and fall back.
 */
export function createHatchTileRendererPool(members: HatchTileRenderer[]): HatchTileRenderer {
  if (members.length === 0) throw new Error('A hatch renderer pool needs at least one renderer.')
  if (members.length === 1) return members[0]
  const inHand = members.map(() => 0)
  return {
    get mode() {
      return members.some((member) => member.mode === 'worker') ? 'worker' : 'page'
    },
    setAreas(key, areas) {
      for (const member of members) member.setAreas(key, areas)
    },
    dropAreas(key) {
      for (const member of members) member.dropAreas(key)
    },
    render(job, signal) {
      let pick = 0
      for (let k = 1; k < members.length; k++) if (inHand[k] < inHand[pick]) pick = k
      inHand[pick]++
      const done = () => {
        inHand[pick]--
      }
      const drawn = members[pick].render(job, signal)
      drawn.then(done, done)
      return drawn
    },
    subscribe(listener) {
      const stops = members.map((member) => member.subscribe(listener))
      return () => {
        for (const stop of stops) stop()
      }
    },
    dispose() {
      for (const member of members) member.dispose()
    },
  }
}
