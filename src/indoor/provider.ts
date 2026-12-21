import { createIndoorRouter, type IndoorNetwork } from './routing.js'
import type { IndoorPolicy } from './accessibility.js'
import type { IndoorDrawing } from './geometry.js'

export interface IndoorRevision {
  id: string
  revision: string
}
export interface IndoorBuilding<F extends string> {
  id: string
  floors: readonly F[]
  initial: F
}
/** JSON metadata. Hashes identify the encoded assets before decompression.
 * Drawing positions are local metres in a right-handed Y-up frame. */
export interface IndoorManifest<F extends string> extends IndoorRevision {
  schemaVersion: 1
  axes: 'Y-up'
  units: 'metres'
  outline: string
  floors: readonly { id: F; sha256: string }[]
  buildings: readonly IndoorBuilding<F>[]
}
export interface IndoorDrawingSource<F extends string> {
  /** Verify the supplied SHA-256 before decoding. */
  read(floor: F | null, sha256: string, signal: AbortSignal): Promise<IndoorDrawing>
}
function sameRevision(expected: IndoorRevision, actual: IndoorRevision) {
  if (
    !expected.id?.trim() ||
    !expected.revision?.trim() ||
    expected.id !== actual.id ||
    expected.revision !== actual.revision
  )
    throw new Error('Indoor venue or revision mismatch')
}
function unique(ids: readonly string[]) {
  return ids.length > 0 && new Set(ids).size === ids.length && ids.every((s) => typeof s === 'string' && s.trim())
}
export function createIndoorDrawingProvider<F extends string>(
  expected: IndoorRevision,
  manifest: IndoorManifest<F>,
  source: IndoorDrawingSource<F>,
) {
  sameRevision(expected, manifest)
  const { outline, buildings, floors } = manifest
  if (
    manifest.schemaVersion !== 1 ||
    manifest.axes !== 'Y-up' ||
    manifest.units !== 'metres' ||
    !unique(floors.map((f) => f.id)) ||
    !unique(buildings.map((b) => b.id)) ||
    ![outline, ...floors.map((f) => f.sha256)].every((s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s))
  )
    throw new Error('Invalid indoor manifest')
  const hashes = new Map(floors.map((f) => [f.id, f.sha256]))
  for (const building of buildings) {
    if (
      !unique(building.floors) ||
      !building.floors.includes(building.initial) ||
      building.floors.some((f) => !hashes.has(f))
    )
      throw new Error('Invalid building floors')
  }
  const byId = new Map(buildings.map((b) => [b.id, { initial: b.initial, floors: new Set(b.floors) }]))
  return {
    buildingFloor(id: string, current: F) {
      const b = byId.get(id)
      return b && !b.floors.has(current) ? b.initial : current
    },
    async loadDrawing(floor: F | null, signal: AbortSignal) {
      signal.throwIfAborted()
      const hash = floor === null ? outline : hashes.get(floor)
      if (!hash) throw new Error('Unknown drawing floor')
      const drawing = await source.read(floor, hash, signal)
      signal.throwIfAborted()
      return drawing
    },
  }
}

/** The source translates its own access-controlled projection into the common graph.
 * Workers need only the venue identity, not the drawing or directory payload. */
export interface IndoorNetworkSource extends IndoorRevision {
  read(): IndoorNetwork
}
export function createIndoorNetworkRouter(expected: IndoorRevision, source: IndoorNetworkSource, policy: IndoorPolicy) {
  sameRevision(expected, source)
  return createIndoorRouter(source.read(), policy)
}

/** A single response per worker. Cancellation never reuses stale work. */
export function runIndoorWorker<I, O>(create: () => Worker, input: I, signal: AbortSignal): Promise<O> {
  return new Promise<O>((resolve, reject) => {
    signal.throwIfAborted()
    const worker = create()
    const dispose = () => {
      signal.removeEventListener('abort', abort)
      worker.onmessage = worker.onmessageerror = worker.onerror = null
      worker.terminate()
    }
    const abort = () => {
      dispose()
      reject(signal.reason)
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }: MessageEvent<O>) => {
      dispose()
      resolve(data)
    }
    worker.onerror = worker.onmessageerror = () => {
      dispose()
      reject(new Error('Indoor worker failed'))
    }
    try {
      worker.postMessage(input)
    } catch (error) {
      dispose()
      reject(error)
    }
  })
}
