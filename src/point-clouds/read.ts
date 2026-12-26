/** Reads LAS and LAZ files into one cloud. LAZ needs laz-perf, which the application gives (npm `laz-perf`, Apache-2.0). */
import { cloudBuffers, pointColumns, type PointCloud, type PointColumns } from './cloud.js'
import { keepPointTiles, makePointTiles, type PointTiles } from './tiles.js'
import { hasColours, hasWaves, moveInto, readLasHeader, smallColours, takeRecords, type LasHeader } from './las.js'

/** The part of laz-perf's module that this uses. */
export type LazPerf = {
  HEAPU8: Uint8Array
  _malloc(size: number): number
  _free(at: number): void
  LASZip: new () => {
    delete(): void
    open(data: number, length: number): void
    getPoint(to: number): void
  }
}
export type ReadOptions = {
  /** laz-perf's module. It is asked for once a file needs it. */
  laz?: () => Promise<LazPerf>
  /** Points read so far, and of how many. */
  progress?: (read: number, of: number) => void
  /** The most points it takes, all files together. */
  limit?: number
}
/** What fits in a page with room to work: about 800 MB. */
export const pointLimit = 40_000_000
const batch = 65_536

/** Points of one file, a batch at a time. */
async function eachBatch(
  source: Blob,
  header: LasHeader,
  laz: ReadOptions['laz'],
  take: (view: DataView, count: number, at: number) => void,
) {
  const { name, count, length, start, compressed, format } = header
  if (!compressed) {
    if (start + count * length > source.size)
      throw Error(`${name} is cut short: it says it has ${count.toLocaleString('en')} points, and there is room for ${Math.max(0, Math.floor((source.size - start) / length)).toLocaleString('en')}.`) // prettier-ignore
    const step = Math.max(1, Math.floor((8 << 20) / length))
    for (let at = 0; at < count; at += step) {
      const some = Math.min(step, count - at)
      take(new DataView(await source.slice(start + at * length, start + (at + some) * length).arrayBuffer()), some, at)
    }
    return
  }
  if (hasWaves(format)) throw Error(`${name} is a LAZ file with waveforms (point format ${format}), which cannot be unpacked here. Save it as LAS first.`) // prettier-ignore
  if (!laz) throw Error(`${name} is compressed (LAZ), which cannot be unpacked here.`)
  const perf = await laz()
  const file = perf._malloc(source.size)
  if (!file) throw Error(`${name} is too large to unpack here.`)
  const room = perf._malloc(batch * length)
  const reader = new perf.LASZip()
  try {
    // In parts, so the file is not in memory twice.
    for (let at = 0; at < source.size; at += 32 << 20)
      perf.HEAPU8.set(new Uint8Array(await source.slice(at, at + (32 << 20)).arrayBuffer()), file + at)
    reader.open(file, source.size)
    for (let at = 0; at < count; at += batch) {
      const some = Math.min(batch, count - at)
      for (let n = 0; n < some; n++) reader.getPoint(room + n * length)
      take(new DataView(perf.HEAPU8.buffer, room, some * length), some, at)
    }
  } catch (error) {
    // laz-perf throws the number of a C++ exception.
    throw typeof error === 'number' || !(error instanceof Error) || error.name === 'BindingError' ? Error(`${name} cannot be unpacked: the file is damaged or cut short.`) : error // prettier-ignore
  } finally {
    reader.delete()
    perf._free(room)
    perf._free(file)
  }
}

/** Files are placed on the first one's scale and offset. They have to share its coordinate system and unit of height. */
export async function readPointCloud(
  files: { name: string; data: Blob }[],
  { laz, progress, limit = pointLimit }: ReadOptions = {},
): Promise<PointCloud> {
  const headers: LasHeader[] = []
  for (const { name, data } of files) headers.push(await readLasHeader(data, name))
  const count = headers.reduce((sum, h) => sum + h.count, 0)
  if (!headers.length || !count)
    throw Error(headers.length === 1 ? `${headers[0].name} has no points.` : 'The files have no points.')
  if (count > limit)
    throw Error(`${headers.length === 1 ? headers[0].name + ' has' : 'These files have'} ${count.toLocaleString('en')} points. At most ${limit.toLocaleString('en')} can be open at once here: use fewer or smaller tiles.`) // prettier-ignore
  const full = headers.filter((h) => h.count)
  const other = full.find(({ system: { epsg, zMetres } }) => differ(epsg, full[0].system.epsg) || differ(zMetres, full[0].system.zMetres)) // prettier-ignore
  if (other) throw Error(`${other.name} is in another coordinate system or unit than ${full[0].name}, so they cannot be read as one.`) // prettier-ignore
  const colours = headers.some((h) => hasColours(h.format))
  let columns: PointColumns
  try {
    columns = pointColumns(count, colours)
  } catch {
    throw Error(`There is not enough memory for ${count.toLocaleString('en')} points.`)
  }
  const { scale, offset, system } = full[0]
  const cloud: PointCloud = { ...columns, count, scale, offset, system, files: [] }
  let from = 0
  for (const [i, header] of headers.entries()) {
    const move = moveInto(cloud, header)
    let small = true
    await eachBatch(files[i].data, header, laz, (view, some, at) => {
      takeRecords(view, some, header, cloud, from + at, move)
      small &&= smallColours(view, some, header)
      progress?.(from + at + some, count)
    })
    // Some programs write colours as 0 to 255: the high half of each is then empty.
    if (small && cloud.rgb && hasColours(header.format)) await eachBatch(files[i].data, header, laz, (view, some, at) => lowColours(view, some, header, cloud.rgb!, from + at)) // prettier-ignore
    from += header.count
    cloud.files.push(plainFile(header))
  }
  return cloud
}
const differ = (a?: number, b?: number) => a !== undefined && b !== undefined && a !== b
function lowColours(view: DataView, count: number, { format, length }: LasHeader, rgb: Uint8Array, to: number) {
  const red = format === 2 ? 20 : format === 3 || format === 5 ? 28 : 30
  for (let n = 0; n < count; n++)
    for (let c = 0; c < 3; c++) rgb[(to + n) * 3 + c] = view.getUint16(n * length + red + c * 2, true)
}
function plainFile({ name, version, format, count, min, max, software, created }: LasHeader) {
  return { name, version, format, count, min, max, ...(software ? { software } : {}), ...(created ? { created } : {}) }
}

type Ask = { files: { name: string; data: Blob }[]; limit?: number }
type Told = { read: number; of: number } | { cloud: PointCloud; tiles: PointTiles } | { failed: string }
/** Answers `createPointCloudReader` in the application's worker. */
export function servePointClouds({ laz }: Pick<ReadOptions, 'laz'>) {
  const scope = self as unknown as { onmessage: ((event: MessageEvent<Ask>) => void) | null; postMessage(told: Told, transfer?: Transferable[]): void } // prettier-ignore
  scope.onmessage = async ({ data: { files, limit } }) => {
    let last = 0
    try {
      const cloud = await readPointCloud(files, {
        laz, limit,
        progress(read, of) {
          if (performance.now() - last < 100) return
          last = performance.now()
          scope.postMessage({ read, of })
        },
      }) // prettier-ignore
      const tiles = makePointTiles(cloud)
      const buffers = [tiles.order, tiles.starts].map(({ buffer }) => buffer as ArrayBuffer)
      scope.postMessage({ cloud, tiles }, [...cloudBuffers(cloud), ...buffers])
    } catch (error) {
      scope.postMessage({ failed: error instanceof Error ? error.message : String(error) })
    }
  }
}
/** Reads files away from the page. The worker ends with the read, so nothing of the files stays. */
export function createPointCloudReader(open: () => Worker) {
  return (
    files: Ask['files'],
    { progress, limit, signal }: Pick<ReadOptions, 'progress' | 'limit'> & { signal?: AbortSignal } = {},
  ) =>
    new Promise<PointCloud>((resolve, reject) => {
      const worker = open()
      const end = (settle: () => void) => {
        worker.terminate()
        signal?.removeEventListener('abort', stop)
        settle()
      }
      const stop = () => end(() => reject(new DOMException('Stopped.', 'AbortError')))
      if (signal?.aborted) return stop()
      signal?.addEventListener('abort', stop)
      worker.onerror = (event) => end(() => reject(Error(event.message || 'The files could not be read.')))
      worker.onmessage = ({ data }: MessageEvent<Told>) => {
        if ('cloud' in data) {
          keepPointTiles(data.cloud, data.tiles)
          end(() => resolve(data.cloud))
        } else if ('failed' in data) end(() => reject(Error(data.failed)))
        else progress?.(data.read, data.of)
      }
      worker.postMessage({ files, limit } satisfies Ask)
    })
}
