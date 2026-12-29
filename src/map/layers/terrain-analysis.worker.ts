/**
 * Computes terrain analysis tiles off the page's thread (`MapTerrainAnalysis`). Each job loads its
 * DEM tiles through one loader (a decoded-tile LRU, shared reads, a cap on requests), so
 * neighbouring tiles decode each DEM tile once; a cancel aborts the job's reads, and a read every
 * job has given up on is dropped. The arithmetic goes a tile at a time with a pause between, so a
 * cancel that came in meanwhile is read before the next tile is drawn. The answer is an `ImageBitmap`, transferred, so the page only
 * hands it to MapLibre.
 */
import {
  createDemTileLoader,
  createTileTurns,
  decodeDemImage,
  fetchDemTile,
  measureReliefStretch,
  renderTerrainAnalysisTile,
  type TerrainAnalysisWorkerMessage,
  type TerrainAnalysisWorkerReply,
} from './terrain-analysis-tiles.js'

const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<TerrainAnalysisWorkerMessage>) => void) | null
  postMessage(message: TerrainAnalysisWorkerReply, transfer?: Transferable[]): void
}

const load = createDemTileLoader({ fetchTile: fetchDemTile, decodeImage: decodeDemImage })

// A message to itself: behind the messages already waiting, and without a timer's least delay.
const channel = new MessageChannel()
let resume: (() => void) | null = null
channel.port1.onmessage = () => {
  const go = resume
  resume = null
  go?.()
}
const turns = createTileTurns((next) => {
  resume = next
  channel.port2.postMessage(null)
})
const jobs = new Map<number, AbortController>()

async function draw(id: number, message: Exclude<TerrainAnalysisWorkerMessage, { type: 'cancel' }>) {
  const controller = new AbortController()
  jobs.set(id, controller)
  try {
    if (message.type === 'stretch') {
      const stretch = await measureReliefStretch(message.request, load, controller.signal, turns)
      if (!controller.signal.aborted) scope.postMessage({ id, stretch })
      return
    }
    const image = await renderTerrainAnalysisTile(message.job, load, controller.signal, turns)
    if (controller.signal.aborted) return
    if (!image) {
      scope.postMessage({ id, image: null })
      return
    }
    const pixels = new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height)
    const bitmap = await createImageBitmap(pixels)
    scope.postMessage({ id, image: bitmap }, [bitmap])
  } catch (error) {
    if (controller.signal.aborted) return
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) })
  } finally {
    jobs.delete(id)
  }
}

scope.onmessage = (event) => {
  const message = event.data
  if (message.type === 'cancel') jobs.get(message.id)?.abort()
  else void draw(message.id, message)
}
