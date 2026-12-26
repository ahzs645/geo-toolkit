/**
 * What `vector-files` asks of a dataset, answered by this package's own File Geodatabase reader. `null` means
 * this one is for GDAL: a datum shift, a 3D surface, or something in the file the reader does not know.
 */
import type { Feature, FeatureCollection, Position } from 'geojson'
import { writeGeoTiff } from '../grids/writeGeoTiff.js'
import type { DetectedDataset, LayerInfo, ReadOptions } from '../vector-files.js'
import { unzipEntry, zipEntries } from '../zip-entries.js'
import type { AnnotationElement } from './annotation.js'
import { nameOf, type Project, projectBox, projection, touches } from './project.js'
import { blobSource, type ByteSource, type FieldType, FileGeodatabase, type GeodatabaseRaster, type RasterRead, type ReadRasterOptions, UnsupportedGeodatabase } from './index.js' // prettier-ignore

const opened = new WeakMap<DetectedDataset, Promise<FileGeodatabase>>()

async function open(dataset: DetectedDataset): Promise<FileGeodatabase> {
  const files = new Map<string, ByteSource | (() => Promise<ByteSource>)>()
  const inFolder = (path: string, root: string) =>
    path.startsWith(root + '/') && !path.slice(root.length + 1).includes('/') ? path.slice(root.length + 1) : null
  if (dataset.innerPath) {
    const zip = dataset.files[0].file
    for (const entry of await zipEntries(zip)) {
      const name = inFolder(entry.name, dataset.innerPath)
      if (name) files.set(name, async () => blobSource(await unzipEntry(zip, entry)))
    }
  } else
    for (const { path, file } of dataset.files) {
      const name = inFolder(path, dataset.relativePath)
      if (name) files.set(name, blobSource(file))
    }
  return new FileGeodatabase(files)
}
function geodatabase(dataset: DetectedDataset): Promise<FileGeodatabase> {
  let found = opened.get(dataset)
  if (!found) opened.set(dataset, (found = open(dataset)))
  return found
}

/** What a person can act on is said; anything else is left for GDAL to try, and to report on if it fails too. */
async function orGdal<T>(work: () => Promise<T | null>): Promise<T | null> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof UnsupportedGeodatabase) throw error
    return null
  }
}

// The names GDAL gives them, which is what a caller of `vector-files` sees whichever reader answers.
const TYPES: Partial<Record<FieldType, string>> = { int16: 'Integer', int32: 'Integer', int64: 'Integer64', float32: 'Real', float64: 'Real', datetime: 'DateTime', datetimeoffset: 'DateTime', date: 'Date', time: 'Time', binary: 'Binary', raster: 'Binary' } // prettier-ignore
const SHAPES = { point: 'Point', multipoint: 'MultiPoint', line: 'MultiLineString', polygon: 'MultiPolygon', multipatch: 'MultiPolygon', mixed: 'Geometry' } // prettier-ignore

export function listGeodatabase(dataset: DetectedDataset): Promise<LayerInfo[] | null> {
  return orGdal(async () => {
    const source = await geodatabase(dataset)
    const names = await source.layerNames()
    // An empty list is more likely something this reader missed than an empty geodatabase.
    if (!names.length) return (await source.rasterNames()).length ? [] : null
    const domains = await source.domains()
    const unread = await unreadIn(source, names)
    if (unread.length === names.length) throw new UnsupportedGeodatabase(unread[0].why)
    return Promise.all(
      names
        .filter((name) => !unread.some((layer) => layer.name === name))
        .map(async (name) => {
          const layer = await source.layer(name)
          const { alias, subtypes, tracking, rules, annotation } = layer
          return {
            name,
            ...(alias && { alias }),
            featureCount: layer.featureCount,
            geometryType: layer.geometry && SHAPES[layer.geometry],
            ...(layer.hasZ && { hasZ: true }),
            fields: layer.fields.map(({ alias, type, ...field }) => ({
              ...field,
              type: TYPES[type] ?? 'String',
              stored: type,
              ...(alias !== field.name && { alias }),
            })),
            crs: layer.geometry && nameOf(layer.wkid, layer.wkt),
            epsg: layer.wkid,
            wkt: layer.wkt,
            ...(layer.extent && { extent: layer.extent }),
            ...(subtypes && { subtypes }),
            ...(tracking && { tracking }),
            ...(rules && { rules }),
            ...(annotation && { annotation }),
            ...(domains.length && { domains }),
          }
        }),
    )
  })
}

/** Layers that neither this reader nor GDAL can open, such as compressed ones, beside others that can be. */
export type UnreadLayer = { name: string; why: string }
async function unreadIn(source: FileGeodatabase, names: string[]): Promise<UnreadLayer[]> {
  const found: UnreadLayer[] = []
  for (const name of names)
    await source.layer(name).catch((error: unknown) => {
      if (error instanceof UnsupportedGeodatabase) found.push({ name, why: error.message })
    })
  return found
}
export const unreadLayers = async (dataset: DetectedDataset): Promise<UnreadLayer[]> =>
  (await orGdal(async () => {
    const source = await geodatabase(dataset)
    return unreadIn(source, await source.layerNames())
  })) ?? []

export const listGeodatabaseRasters = (dataset: DetectedDataset): Promise<string[] | null> =>
  orGdal(async () => (await geodatabase(dataset)).rasterNames())

// GDAL is not asked for these: what can't be read is said.
export const describeRaster = async (dataset: DetectedDataset, name: string): Promise<GeodatabaseRaster> =>
  (await geodatabase(dataset)).raster(name)
export const readRaster = async (
  dataset: DetectedDataset,
  name: string,
  options?: ReadRasterOptions,
): Promise<RasterRead> =>
  // prettier-ignore
  (await geodatabase(dataset)).readRaster(name, options)

/** A whole raster as a GeoTIFF, which every other raster tool reads. Its attribute table's colours go with it. */
export async function rasterGeoTiff(dataset: DetectedDataset, name: string, options?: ReadRasterOptions) {
  const raster = await describeRaster(dataset, name)
  const { width, height, bands } = await readRaster(dataset, name, options)
  const scale = 2 ** (options?.level ?? 0)
  const { left, top, cellX, cellY, wkid, wkt, values } = raster
  const colored = values?.rows.filter((row) => row.color) ?? []
  const tiff = await writeGeoTiff({
    width, height, bands, left, top, cellX: cellX * scale, cellY: cellY * scale, epsg: wkid, wkt,
    ...(colored.length && { colors: Object.fromEntries(colored.map(({ value, color }) => [value, color!])) }),
  }) // prettier-ignore
  return { raster, tiff }
}

/** Moves every vertex in place and rounds it. */
function place(coordinates: unknown[], project: Project | null, unit: number) {
  if (typeof coordinates[0] !== 'number') {
    for (const inner of coordinates) place(inner as unknown[], project, unit)
    return
  }
  const at = coordinates as Position
  const [x, y] = project ? project(at[0], at[1]) : at
  at[0] = Math.round(x * unit) / unit
  at[1] = Math.round(y * unit) / unit
  if (at.length > 2) at[2] = Math.round(at[2] * unit) / unit
}

/** Every vertex, in order. */
function vertices(coordinates: unknown[], into: Position[]) {
  if (typeof coordinates[0] === 'number') into.push(coordinates as Position)
  else for (const inner of coordinates) vertices(inner as unknown[], into)
}
/** Moves vertices in place between systems this package does not turn into each other. False when it could not. */
export type Shift = (from: { wkid: number | null; wkt: string | null }, vertices: Position[]) => Promise<boolean>

/**
 * `shift` is used where the two systems need a datum shift, for whole layers: a layer sorted here and shifted by
 * GDAL is read in seconds where GDAL alone takes minutes over a polygon of many parts.
 */
export function readGeodatabase(
  dataset: DetectedDataset,
  name: string,
  target: number,
  precision: number,
  options: ReadOptions,
  shift?: Shift,
): Promise<FeatureCollection | null> {
  return orGdal(async () => {
    const source = await geodatabase(dataset)
    const layer = await source.layer(name)
    if (layer.geometry === 'multipatch' || layer.geometry === 'mixed') return null
    const from = options.assumeEpsg ?? layer.wkid
    const [there, back] = layer.geometry
      ? [from && projection(from, target), from && projection(target, from)]
      : [null, null]
    if (layer.geometry && (!there || !back)) {
      if (!shift || options.boxes || !(from || layer.wkt)) return null
    }
    const wanted = new Set(options.fields.map((f) => f.toLowerCase()))
    const read = await source.read(name, {
      ...(wanted.size && { fields: layer.fields.map((f) => f.name).filter((f) => wanted.has(f.toLowerCase())) }),
      ...(options.heights && { heights: true }),
      ...(layer.annotation && { annotation: true }),
      ...(options.boxes && back && { boxes: options.boxes.map((box) => projectBox(box, back)) }),
    })
    if (read.unreadable.length) return null
    const project = from === target ? null : there || null
    const elements = new Map<Feature, AnnotationElement>()
    for (const feature of layer.annotation ? read.features : []) {
      const element = feature.properties?.Element
      if (typeof element === 'string' && element.includes('"path"')) elements.set(feature, JSON.parse(element))
    }
    if (layer.geometry && !there) {
      const all: Position[] = []
      for (const { geometry } of read.features)
        if (geometry) vertices((geometry as GeoJSON.MultiPolygon).coordinates, all)
      for (const { path } of elements.values()) vertices(path!, all)
      if (!(await shift!({ wkid: from ?? null, wkt: options.assumeEpsg ? null : layer.wkt }, all))) return null
    }
    for (const [feature, element] of elements) {
      place(element.path!, project, 10 ** precision)
      feature.properties!.Element = JSON.stringify(element)
    }
    const features: Feature[] = []
    for (const feature of read.features) {
      if (feature.geometry) {
        place((feature.geometry as GeoJSON.MultiPolygon).coordinates, project, 10 ** precision)
        if (options.boxes && !options.boxes.some((box) => touches(feature.geometry, box))) continue
      }
      features.push(feature)
    }
    return { type: 'FeatureCollection', features }
  })
}
