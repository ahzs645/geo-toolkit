import type { OutputLayer } from '../vector-files.js'
import type { Made } from './engine.js'

/** What a run's new geodatabase holds in place of its files (GEODATABASE in python/arcpy/management.py). */
const marker = 'geo-toolkit: the files of a geodatabase'
const kinds: Record<string, OutputLayer['geometry']> = {
  Point: 'MULTIPOINT',
  Multipoint: 'MULTIPOINT',
  Polyline: 'MULTILINESTRING',
  Polygon: 'MULTIPOLYGON',
}
const layerOf = (made: Made): OutputLayer => ({
  name: made.name,
  features: made.features as OutputLayer['features'],
  integers: made.fields.filter((f) => /integer|oid/i.test(f.type)).map((f) => f.name),
  epsg: made.epsg,
  ...(made.hasZ && { heights: true }),
  ...(made.shape ? { geometry: kinds[made.shape] } : { table: true }),
})
const bytesOf = (data: string) => Uint8Array.from(atob(data), (c) => c.charCodeAt(0))

/**
 * Puts the geodatabases a script archived into its ZIP files. In a run a geodatabase is only a name with one small file,
 * which this replaces with what `write` makes of its layers: `writeGeodatabase` of `/vector-files`, or alike. A ZIP
 * without one comes back as it was. An empty geodatabase has nothing to write and leaves an empty folder.
 */
export async function withGeodatabases<F extends { name: string; data: string }>(
  files: readonly F[],
  made: readonly Made[],
  write: (name: string, layers: OutputLayer[]) => Promise<Blob>,
): Promise<F[]> {
  const written = new Map<string, Promise<Blob>>()
  return Promise.all(
    files.map(async (file) => {
      if (!/\.zip$/i.test(file.name)) return file
      const { default: JSZip } = await import('jszip')
      const zip = await JSZip.loadAsync(bytesOf(file.data)).catch(() => null)
      let changed = false
      for (const entry of zip ? Object.values(zip.files) : []) {
        const [, folder = '', name] = /^(.*\/)?([^/]+)\.gdb\/gdb$/i.exec(entry.name) ?? []
        if (!name || (await entry.async('string')) !== marker) continue
        changed = true
        zip!.remove(entry.name)
        const layers = made.filter((d) => !d.raster && d.place?.toLowerCase() === name.toLowerCase() + '.gdb')
        const inside = entry.name.slice(0, -'gdb'.length)
        if (!layers.length) {
          zip!.folder(inside)
          continue
        }
        if (!written.has(name)) written.set(name, write(name, layers.map(layerOf)))
        const gdb = await JSZip.loadAsync(await (await written.get(name)!).arrayBuffer())
        for (const part of Object.values(gdb.files))
          if (!part.dir) zip!.file(folder + part.name, await part.async('uint8array'))
      }
      return changed ? { ...file, data: await zip!.generateAsync({ type: 'base64', compression: 'DEFLATE' }) } : file
    }),
  )
}
