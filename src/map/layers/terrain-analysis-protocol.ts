/**
 * The page's one worker and one MapLibre protocol for tiles computed from a DEM, shared by
 * `MapTerrainAnalysis` and `MapRelief` so both read each elevation tile once.
 */
import { useEffect, useState } from 'react'
import * as MapLibreGLRuntime from 'maplibre-gl'
import {
  createTerrainAnalysisRenderer,
  createTerrainAnalysisTileHandler,
  TERRAIN_ANALYSIS_PROTOCOL,
  type ReliefStretch,
  type ReliefStretchRequest,
  type TerrainAnalysisRenderer,
  type TerrainAnalysisRgbaImage,
} from './terrain-analysis-tiles.js'

/** The worker and the protocol stay this long after the last layer goes, for a layer shown again. */
export const TERRAIN_ANALYSIS_RELEASE_MS = 10_000

// One renderer and one protocol for the page: MapLibre's protocols are global.
let shared: { renderer: TerrainAnalysisRenderer; users: number; release: ReturnType<typeof setTimeout> | null } | null =
  null
let registered = false

function sharedRenderer() {
  if (!shared) {
    const startWorker = () =>
      typeof Worker === 'undefined'
        ? null
        : new Worker(new URL('./terrain-analysis.worker.js', import.meta.url), { type: 'module' })
    shared = { renderer: createTerrainAnalysisRenderer(startWorker), users: 0, release: null }
  }
  return shared
}

function toBitmap(image: TerrainAnalysisRgbaImage) {
  if (typeof createImageBitmap !== 'function' || typeof ImageData === 'undefined') return Promise.resolve(image)
  return createImageBitmap(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height))
}

const loadTile = createTerrainAnalysisTileHandler({ renderer: () => sharedRenderer().renderer, toBitmap })

/** Registers the protocol (once however many layers ask) and holds the renderer. Returns the release. */
function retainTerrainAnalysis(): () => void {
  const entry = sharedRenderer()
  entry.users++
  if (entry.release) clearTimeout(entry.release)
  entry.release = null
  if (!registered) {
    registered = true
    MapLibreGLRuntime.addProtocol(
      TERRAIN_ANALYSIS_PROTOCOL,
      loadTile as unknown as Parameters<typeof MapLibreGLRuntime.addProtocol>[1],
    )
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--entry.users > 0) return
    // Kept a while, so a layer turned off and on again finds the DEM tiles decoded.
    entry.release = setTimeout(() => {
      if (entry.users > 0 || shared !== entry) return
      entry.renderer.dispose()
      shared = null
      if (registered) {
        registered = false
        MapLibreGLRuntime.removeProtocol(TERRAIN_ANALYSIS_PROTOCOL)
      }
    }, TERRAIN_ANALYSIS_RELEASE_MS)
  }
}

/**
 * Keeps the protocol registered while the caller is mounted. The number goes up when the worker
 * fails: put it in the layer's hand-off key, so tiles the worker held are asked for again.
 */
export function useTerrainTileProtocol(): number {
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    const release = retainTerrainAnalysis()
    const unsubscribe = sharedRenderer().renderer.subscribe(() => setGeneration((n) => n + 1))
    return () => {
      unsubscribe()
      release()
    }
  }, [])
  return generation
}

/** Asks for a view's contrast in the page's worker; the caller keeps the protocol (`useTerrainTileProtocol`). */
export const askReliefStretch = (request: ReliefStretchRequest, signal?: AbortSignal): Promise<ReliefStretch | null> =>
  sharedRenderer().renderer.stretch(request, signal)
