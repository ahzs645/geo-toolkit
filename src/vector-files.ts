/**
 * GIS files in the browser: File Geodatabase folders, shapefiles, GeoPackages, GeoJSON, KML and zips of any of
 * them, and a File Geodatabase ArcGIS Pro can open back out.
 *
 * File Geodatabases are read by this package's own reader (`file-geodatabase`), and GDAL is only downloaded for
 * the few it leaves to GDAL, for the other formats and for writing. GDAL is large and its files are served by the application, so the application hands in the function that
 * loads it (`createVectorFiles(load)`); the interface is what gdal3.js offers. It mounts its inputs with
 * WORKERFS, which reads the browser's File objects lazily, so a 100 MB .gdb is not copied into memory.
 * Each mount replaces the last, so every input is mounted together and re-mounted when the set changes
 * (or after an export used the mount for its own files).
 */
import type {
  AnnotationDesign,
  AttributeRule,
  ItemMetadata,
  CodedDomain,
  EditorTracking,
  FieldType,
  GeodatabaseDomain,
  RangeDomain,
  Subtypes,
} from './file-geodatabase/index.js'
import { hasHeights } from './editing/heights.js'
import { lineFiles, moveToLines } from './file-geodatabase/lines.js'
import {
  describeRaster,
  listGeodatabase,
  listGeodatabaseRasters,
  unreadLayers,
  rasterGeoTiff,
  readGeodatabase,
  type Shift,
  type UnreadLayer,
} from './file-geodatabase/layers.js'
import type { PickedFile } from './ui/picked-files.js'
import { zipEntryNames } from './zip-entries.js'

const BC_ALBERS = 3005

/** `[west, south, east, north]` in the coordinates a layer is read in. */
export type LayerBox = [number, number, number, number]

/** The part of gdal3.js used here. */
export type GdalDataset = { path: string }
export interface GdalApi<D extends GdalDataset = GdalDataset> {
  open(
    files: string | string[] | File | FileList,
    openOptions?: string[],
    vfsHandlers?: string[],
  ): Promise<{ datasets: D[]; errors: unknown[] }>
  close(dataset: D): Promise<unknown>
  ogrinfo(dataset: D, options?: string[]): Promise<object>
  ogr2ogr(dataset: D, options?: string[], outputName?: string): Promise<{ local: string; real: string }>
  getFileBytes(path: string | { local: string; real: string }): Promise<Uint8Array>
  getOutputFiles(): Promise<Array<{ path: string; size: number }>>
}

/** A file with its path relative to the picked folder, as `ui/picked-files` gives it. */
export type SourceFile = PickedFile

export type DetectedDataset = {
  id: string
  label: string
  kind: 'gdb' | 'shapefile' | 'file' | 'zip'
  /** Path relative to the mount root, without the leading `/input/`. */
  relativePath: string
  /** For a zip: the dataset inside it, e.g. `PG_Avast.gdb`. */
  innerPath?: string
  files: SourceFile[]
}

/** `type` is GDAL's name for it. A File Geodatabase also gives what follows. */
export type LayerField = {
  name: string
  type: string
  /** What the field is shown as, where that is not its name. */
  alias?: string
  /** The most characters a text field takes. */
  length?: number
  /** The geodatabase's own type, which tells a short integer from a long one and a date from a date and time. */
  stored?: FieldType
  /** The values its domain allows, with their descriptions. */
  domain?: CodedDomain
  /** The least and the most its domain allows, where the domain is a range. */
  range?: RangeDomain
  /** What a new feature gets. A subtype can have its own. */
  default?: string | number
  /** It may not be left empty. */
  required?: boolean
}

/** Points 0, lines 1, polygons 2, single and multi alike. */
export type LayerKind = { dimension: 0 | 1 | 2; featureCount: number }

export type LayerInfo = {
  name: string
  featureCount: number
  geometryType: string | null
  /**
   * Its shapes can have heights. `readLayer` leaves them out unless it is asked for them. A layer that mixes kinds of
   * shapes, as GeoJSON can, does not say: the shapes read with `heights` tell.
   */
  hasZ?: boolean
  /**
   * What a layer without one declared type really holds, most features first: GeoJSON and KML may mix points, lines
   * and polygons. With one entry it is an ordinary layer; with more, read each kind on its own (`ReadOptions.dimension`).
   */
  kinds?: LayerKind[]
  fields: LayerField[]
  crs: string | null
  epsg: number | null
  /** The full description of the coordinate system, which `coordinateSystem` from `/coordinate-systems` takes. */
  wkt: string | null
  /** The extent the file gives for the layer, in the layer's own coordinates. It can be larger than its features. */
  extent?: LayerBox
  /** A File Geodatabase also gives these: what the layer is shown as, its design, and all of the geodatabase's domains. */
  alias?: string
  subtypes?: Subtypes
  tracking?: EditorTracking
  rules?: AttributeRule[]
  metadata?: ItemMetadata
  domains?: GeodatabaseDomain[]
  /** For geodatabase annotation. Its features come with an `Element` that holds the JSON of an `AnnotationElement`. */
  annotation?: AnnotationDesign
}

const SHAPEFILE_PARTS = new Set(['shp', 'shx', 'dbf', 'prj', 'cpg', 'qix'])
const SINGLE_FILE = new Set(['geojson', 'json', 'gpkg', 'kml', 'fgb', 'gml', 'sqlite'])

/** GDAL's names for the shapes of each dimension, and the type all of one kind fit. */
const shapes = [
  { names: ['POINT', 'MULTIPOINT'], multi: 'MultiPoint' },
  { names: ['LINESTRING', 'MULTILINESTRING'], multi: 'MultiLineString' },
  { names: ['POLYGON', 'MULTIPOLYGON'], multi: 'MultiPolygon' },
] as const
const only = (dimension: 0 | 1 | 2) => [
  '-where',
  `OGR_GEOMETRY IN (${shapes[dimension].names.map((name) => `'${name}'`).join(', ')})`,
]

const extension = (path: string) => path.split('.').pop()?.toLowerCase() ?? ''
const basename = (path: string) => path.split('/').pop() ?? path

/**
 * Files from a picker, a folder picker or a drop, with their relative paths.
 * Anything that is not part of a readable dataset is left out — a folder of
 * AVAST deliverables also carries Power BI and Excel files GDAL would try to
 * parse.
 */
export function detectDatasets(files: SourceFile[], idPrefix: string): DetectedDataset[] {
  const datasets: DetectedDataset[] = []
  const gdbFiles = new Map<string, SourceFile[]>()
  const loose: SourceFile[] = []
  for (const entry of files) {
    const parts = entry.path.split('/')
    const gdbIndex = parts.findIndex((part) => part.toLowerCase().endsWith('.gdb'))
    if (gdbIndex >= 0 && gdbIndex < parts.length - 1) {
      const root = parts.slice(0, gdbIndex + 1).join('/')
      gdbFiles.set(root, [...(gdbFiles.get(root) ?? []), entry])
    } else loose.push(entry)
  }
  for (const [root, members] of gdbFiles) {
    datasets.push({
      id: `${idPrefix}-${datasets.length}`,
      label: basename(root),
      kind: 'gdb',
      relativePath: root,
      files: members,
    })
  }
  for (const entry of loose) {
    const ext = extension(entry.path)
    if (ext === 'shp') {
      const stem = entry.path.slice(0, -4)
      const parts = loose.filter(
        (other) =>
          other.path.slice(0, other.path.lastIndexOf('.')) === stem && SHAPEFILE_PARTS.has(extension(other.path)),
      )
      datasets.push({
        id: `${idPrefix}-${datasets.length}`,
        label: basename(entry.path),
        kind: 'shapefile',
        relativePath: entry.path,
        files: parts,
      })
    } else if (SINGLE_FILE.has(ext)) {
      datasets.push({
        id: `${idPrefix}-${datasets.length}`,
        label: basename(entry.path),
        kind: 'file',
        relativePath: entry.path,
        files: [entry],
      })
    } else if (ext === 'zip') {
      datasets.push({
        id: `${idPrefix}-${datasets.length}`,
        label: basename(entry.path),
        kind: 'zip',
        relativePath: entry.path,
        files: [entry],
      })
    }
  }
  return datasets
}

/**
 * Looks inside zips for the datasets they hold (a zipped .gdb folder, or one or more shapefiles) so GDAL can
 * open each through /vsizip/. Only the zip's directory is read, not its contents. A zip whose contents cannot
 * be listed is left for GDAL to try as a whole.
 */
export async function expandZips(datasets: DetectedDataset[]): Promise<DetectedDataset[]> {
  const out: DetectedDataset[] = []
  for (const dataset of datasets) {
    if (dataset.kind !== 'zip') {
      out.push(dataset)
      continue
    }
    const names = await zipEntryNames(dataset.files[0].file).catch(() => [])
    const inner = new Set<string>()
    for (const name of names) {
      if (name.startsWith('__MACOSX/')) continue
      const parts = name.split('/')
      const gdb = parts.findIndex((part) => part.toLowerCase().endsWith('.gdb'))
      if (gdb >= 0 && gdb < parts.length - 1) inner.add(parts.slice(0, gdb + 1).join('/'))
      else if (/\.(shp|geojson|gpkg|kml|fgb)$/i.test(name)) inner.add(name)
    }
    if (!inner.size) out.push(dataset)
    ;[...inner].forEach((innerPath, index) =>
      out.push({
        ...dataset,
        id: `${dataset.id}z${index}`,
        label: basename(innerPath),
        innerPath,
        kind: innerPath.toLowerCase().endsWith('.gdb') ? 'gdb' : 'zip',
      }),
    )
  }
  return out
}

type OgrInfo = {
  layers: Array<{
    name: string
    featureCount: number
    fields: Array<{ name: string; type: string }>
    geometryFields: Array<{
      type: string
      extent?: number[]
      coordinateSystem?: { wkt?: string; projjson?: { id?: { code?: number }; name?: string } }
    }>
  }>
}

export type ReadOptions = {
  /** Attributes to read; every attribute when empty. */
  fields: string[]
  /** Only features touching one of these boxes, in the target's coordinates. */
  boxes?: LayerBox[]
  /** Only the points (0), lines (1) or polygons (2) of a layer that mixes them. See `LayerInfo.kinds`. */
  dimension?: 0 | 1 | 2
  /** The coordinate system to take the layer to be in when its file does not say. */
  assumeEpsg?: number
  /** The coordinate system to return; BC Albers (3005) by default. */
  targetEpsg?: number
  /** Decimal places kept. */
  precision?: number
  /** Keep the heights of shapes that have them, as the third number of each position. */
  heights?: boolean
}

export type OutputLayer = {
  name: string
  /** Features in `epsg`'s coordinates; geometry null for attribute-only tables. */
  features: GeoJSON.Feature[]
  table?: boolean
  /** Numeric fields written as integers; every other numeric field is a double. */
  integers?: string[]
  /** The features' coordinate system; BC Albers (3005) by default. */
  epsg?: number
  /** What the feature class holds; areas by default. */
  geometry?: 'MULTIPOLYGON' | 'MULTILINESTRING' | 'MULTIPOINT'
  /** Whether the feature class can hold heights. Without it, it can when a position has one. A position without gets 0. */
  heights?: boolean
}

/**
 * GeoJSON carries no schema: GDAL types a column of whole numbers as Integer
 * and an all-null column as String. Columns no feature fills are left out
 * (LiDAR fields on a run without LiDAR), and every double is written with a
 * decimal point so `278` reads as a Real, not an Integer.
 */
export function layerGeoJson(layer: OutputLayer): string {
  const keys = [...new Set(layer.features.flatMap((feature) => Object.keys(feature.properties ?? {})))]
  const filled = keys.filter((key) =>
    layer.features.some((feature) => feature.properties?.[key] !== null && feature.properties?.[key] !== undefined),
  )
  const doubles = new Set(
    filled.filter(
      (key) =>
        !layer.integers?.includes(key) &&
        layer.features.every((feature) => {
          const value = feature.properties?.[key]
          return value === null || value === undefined || typeof value === 'number'
        }),
    ),
  )
  const MARK = '__real__'
  const features = layer.features.map((feature) => ({
    ...feature,
    properties: Object.fromEntries(
      filled.map((key) => {
        const value = feature.properties?.[key] ?? null
        return [
          key,
          doubles.has(key) && typeof value === 'number' && Number.isInteger(value) ? `${MARK}${value}` : value,
        ]
      }),
    ),
  }))
  return JSON.stringify({
    type: 'FeatureCollection',
    crs: { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${layer.epsg ?? BC_ALBERS}` } },
    features,
  }).replace(new RegExp(`"${MARK}(-?\\d+)"`, 'g'), '$1.0')
}

const high = (layer: OutputLayer) => layer.heights ?? layer.features.some(({ geometry }) => hasHeights(geometry))

/** Reading and writing through the GDAL that `loadGdal` loads. One set shares one queue and one mount. */
export function createVectorFiles<D extends GdalDataset, G extends GdalApi<D>>(loadGdal: () => Promise<G>) {
  let loading: Promise<G> | null = null
  /** GDAL, loaded once; a failed download is tried again on the next call. */
  function load(): Promise<G> {
    loading ??= loadGdal().catch((error) => {
      loading = null
      throw error
    })
    return loading
  }

  /**
   * One GDAL operation at a time. A mount closes every open dataset, so two
   * inputs being read at once would otherwise pull the files out from under
   * each other.
   */
  let queue: Promise<unknown> = Promise.resolve()
  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }

  /** Borrow the shared GDAL worker exclusively and invalidate its cached mount before replacing inputs. */
  function withGdal<T>(work: (gdal: G) => Promise<T>): Promise<T> {
    return exclusive(async () => {
      const gdal = await load()
      await closeAll(gdal)
      mountedKey = ''
      mountedSets = []
      // The caller closes the dataset handles it opens before resolving.
      return work(gdal)
    })
  }

  let mountedKey = ''
  let mountedSets: DetectedDataset[] = []
  const openDatasets = new Map<string, D>()

  async function closeAll(gdal: G) {
    for (const dataset of openDatasets.values()) {
      try {
        await gdal.close(dataset)
      } catch {
        // A dataset whose mount is already gone cannot be closed twice.
      }
    }
    openDatasets.clear()
  }

  const mountName = (dataset: DetectedDataset, path: string) => `${dataset.id}/${path}`

  /** Mounts every dataset in one WORKERFS mount, replacing whatever was mounted. */
  async function ensureMounted(gdal: G, datasets: DetectedDataset[]) {
    const key = datasets.map((dataset) => `${dataset.id}:${dataset.files.length}`).join('|')
    if (key === mountedKey && datasets.every((dataset) => mountedSets.includes(dataset))) return
    await closeAll(gdal)
    const files = datasets.flatMap((dataset) =>
      dataset.files.map(
        (entry) => new File([entry.file], mountName(dataset, entry.path), { lastModified: entry.file.lastModified }),
      ),
    )
    // gdal3.js opens the first file of each name group while mounting; the
    // datasets are opened properly by path below, so those handles are dropped.
    const result = await gdal.open(files as unknown as FileList).catch(() => ({ datasets: [] as D[] }))
    for (const dataset of result.datasets) await gdal.close(dataset).catch(() => undefined)
    mountedKey = key
    mountedSets = datasets
  }

  async function datasetHandle(gdal: G, all: DetectedDataset[], dataset: DetectedDataset): Promise<D> {
    await ensureMounted(gdal, all)
    const existing = openDatasets.get(dataset.id)
    if (existing) return existing
    const zipped = extension(dataset.relativePath) === 'zip'
    const path = `/input/${mountName(dataset, dataset.relativePath)}${dataset.innerPath ? `/${dataset.innerPath}` : ''}`
    const opened = await gdal.open(path, [], zipped ? ['vsizip'] : [])
    const handle = opened.datasets[0]
    if (!handle)
      throw new Error(
        `GDAL could not open ${dataset.label}${opened.errors.length ? `: ${JSON.stringify(opened.errors[0])}` : ''}`,
      )
    openDatasets.set(dataset.id, handle)
    return handle
  }

  async function listLayers(all: DetectedDataset[], dataset: DetectedDataset): Promise<LayerInfo[]> {
    const own = dataset.kind === 'gdb' ? await listGeodatabase(dataset) : null
    return own ?? exclusive(() => listLayersNow(all, dataset))
  }

  /** The rasters in a File Geodatabase, which are not among its layers. `describeRaster` says whether one can be read. */
  async function listRasters(dataset: DetectedDataset): Promise<string[]> {
    return (dataset.kind === 'gdb' && (await listGeodatabaseRasters(dataset))) || []
  }

  /** What `listLayers` leaves out of a dataset because nothing here can open it, and why. */
  async function listUnread(dataset: DetectedDataset): Promise<UnreadLayer[]> {
    return dataset.kind === 'gdb' ? unreadLayers(dataset) : []
  }

  async function listLayersNow(all: DetectedDataset[], dataset: DetectedDataset): Promise<LayerInfo[]> {
    const gdal = await load()
    const handle = await datasetHandle(gdal, all, dataset)
    const info = (await gdal.ogrinfo(handle, ['-so', '-al'])) as OgrInfo
    const kinds = new Map<string, LayerKind[]>()
    for (const layer of info.layers) {
      // GDAL gives no type to a layer that mixes them, a polygon beside a multipolygon included.
      if (!/^(3D )?(unknown|geometry\b)/i.test(layer.geometryFields[0]?.type ?? '')) continue
      const found: LayerKind[] = []
      for (const dimension of [0, 1, 2] as const) {
        const part = (await gdal.ogrinfo(handle, ['-so', ...only(dimension), layer.name])) as OgrInfo
        const featureCount = part.layers[0]?.featureCount ?? 0
        if (featureCount) found.push({ dimension, featureCount })
      }
      kinds.set(
        layer.name,
        found.sort((a, b) => b.featureCount - a.featureCount),
      )
    }
    return info.layers.map((layer) => {
      const geometry = layer.geometryFields[0]
      const crs = geometry?.coordinateSystem
      const held = kinds.get(layer.name)
      return {
        name: layer.name,
        featureCount: layer.featureCount,
        geometryType: held?.length === 1 ? shapes[held[0].dimension].multi : (geometry?.type ?? null),
        ...(/^3D |ZM?$/.test(geometry?.type ?? '') ? { hasZ: true } : {}),
        ...(held?.length ? { kinds: held } : {}),
        fields: layer.fields.map((field) => ({ name: field.name, type: field.type })),
        crs: crs?.projjson?.name ?? (crs?.wkt ? 'Custom CRS' : null),
        epsg: crs?.projjson?.id?.code ?? null,
        wkt: crs?.wkt ?? null,
        ...(geometry?.extent?.length === 4 && layer.featureCount ? { extent: geometry.extent as LayerBox } : {}),
      }
    })
  }

  let outputCounter = 0

  async function readGeoJson(
    gdal: G,
    options: string[],
    handle: D,
    precision: number,
  ): Promise<GeoJSON.FeatureCollection> {
    outputCounter += 1
    const output = await gdal.ogr2ogr(
      handle,
      ['-f', 'GeoJSON', '-lco', 'RFC7946=NO', '-lco', `COORDINATE_PRECISION=${precision}`, ...options],
      `read${outputCounter}`,
    )
    const bytes = await gdal.getFileBytes(output)
    // A date column of a dBASE table that was left empty holds zeros. GDAL writes them out as if they were a day.
    const plain = (_: string, value: unknown) =>
      typeof value === 'string' && /^0000[-/]00[-/]00(T00:00:00Z?)?$/.test(value) ? null : value
    const text = new TextDecoder().decode(bytes)
    return JSON.parse(text, /"0000[-/]00[-/]00/.test(text) ? plain : undefined) as GeoJSON.FeatureCollection
  }

  /**
   * A layer as GeoJSON in BC Albers (or `targetEpsg`) with only the named attributes, all of them when none is
   * named. With `boxes`, only features touching one of them are read, through the layer's spatial index: a
   * layer for a whole region never has to be loaded.
   */
  async function readLayer(
    all: DetectedDataset[],
    dataset: DetectedDataset,
    layer: string,
    options: ReadOptions,
  ): Promise<GeoJSON.FeatureCollection> {
    const target = options.targetEpsg ?? BC_ALBERS
    // Millimetres, or about a tenth of one in degrees.
    const precision = options.precision ?? (target === 4326 ? 9 : 3)
    const own =
      dataset.kind === 'gdb' ? await readGeodatabase(dataset, layer, target, precision, options, shiftTo(target)) : null
    return own ?? exclusive(() => readLayerNow(all, dataset, layer, target, precision, options))
  }

  /** Has GDAL move vertices to another system, as lines of many: they come back as many and in order, or not at all. */
  const shiftTo =
    (target: number): Shift =>
    ({ wkid, wkt }, vertices) =>
      withGdal(async (gdal) => {
        // GDAL's own reader goes by the number too; those from 32768 on are Esri's.
        const from = wkid ? `${wkid < 32768 ? 'EPSG' : 'ESRI'}:${wkid}` : wkt!
        const { datasets } = await gdal.open(lineFiles(vertices) as unknown as FileList)
        try {
          if (!datasets.length) return false
          outputCounter += 1
          const options = ['-f', 'ESRI Shapefile', '-s_srs', from, '-t_srs', `EPSG:${target}`]
          await gdal.ogr2ogr(datasets[0], options, `shift${outputCounter}`)
          const out = (await gdal.getOutputFiles()).find(({ path }) =>
            new RegExp(`/shift${outputCounter}(\\.|/).*shp$`).test(path),
          )
          return !!out && moveToLines(vertices, await gdal.getFileBytes(out.path))
        } finally {
          for (const dataset of datasets) await gdal.close(dataset).catch(() => undefined)
        }
      })

  async function readLayerNow(
    all: DetectedDataset[],
    dataset: DetectedDataset,
    layer: string,
    target: number,
    precision: number,
    options: ReadOptions,
  ): Promise<GeoJSON.FeatureCollection> {
    const gdal = await load()
    const handle = await datasetHandle(gdal, all, dataset)
    const base = [
      '-preserve_fid',
      ...(options.heights ? [] : ['-dim', 'XY']),
      '-t_srs',
      `EPSG:${target}`,
      '-nlt',
      options.dimension === undefined ? 'PROMOTE_TO_MULTI' : shapes[options.dimension].multi.toUpperCase(),
      ...(options.dimension === undefined ? [] : only(options.dimension)),
      ...(options.assumeEpsg ? ['-s_srs', `EPSG:${options.assumeEpsg}`] : []),
      ...(options.fields.length ? ['-select', options.fields.join(',')] : []),
    ]
    if (!options.boxes) return readGeoJson(gdal, [...base, layer], handle, precision)
    const seen = new Set<string | number>()
    const features: GeoJSON.Feature[] = []
    for (const box of options.boxes) {
      const part = await readGeoJson(
        gdal,
        [...base, '-spat', ...box.map(String), '-spat_srs', `EPSG:${target}`, layer],
        handle,
        precision,
      )
      for (const feature of part.features) {
        const id = feature.id ?? JSON.stringify(feature.properties)
        if (seen.has(id)) continue
        seen.add(id)
        features.push(feature)
      }
    }
    return { type: 'FeatureCollection', features }
  }

  /**
   * Writes the layers into one File Geodatabase and returns it zipped as
   * `<gdbName>.gdb/…`, ready to unzip and add to ArcGIS Pro or QGIS.
   */
  function writeGeodatabase(
    gdbName: string,
    layers: OutputLayer[],
    onProgress?: (message: string) => void,
  ): Promise<Blob> {
    return exclusive(() => writeGeodatabaseNow(gdbName, layers, onProgress))
  }

  async function writeGeodatabaseNow(
    gdbName: string,
    layers: OutputLayer[],
    onProgress?: (message: string) => void,
  ): Promise<Blob> {
    const gdal = await load()
    await closeAll(gdal)
    // The export borrows the mount; inputs are re-mounted on the next read.
    mountedKey = ''
    const files = layers.map(
      (layer, index) =>
        new File([layerGeoJson(layer)], `out${index}_${layer.name}.geojson`, { type: 'application/geo+json' }),
    )
    const opened = await gdal.open(files as unknown as FileList)
    outputCounter += 1
    const target = `gdb${outputCounter}`
    try {
      for (const [index, layer] of layers.entries()) {
        onProgress?.(`Writing ${layer.name}`)
        const source = opened.datasets.find((dataset) => dataset.path.startsWith(`out${index}_`))
        const tall = !layer.table && high(layer)
        if (!source) throw new Error(`GDAL could not read the ${layer.name} layer back`)
        await gdal.ogr2ogr(
          source,
          [
            '-f',
            'OpenFileGDB',
            ...(index > 0 ? ['-update'] : []),
            '-nln',
            layer.name,
            '-a_srs',
            `EPSG:${layer.epsg ?? BC_ALBERS}`,
            '-nlt',
            layer.table ? 'NONE' : (layer.geometry ?? 'MULTIPOLYGON') + (tall ? 'Z' : ''),
            ...(tall ? ['-dim', 'XYZ'] : []),
            ...(layer.table ? [] : ['-lco', 'GEOMETRY_NAME=SHAPE']),
          ],
          target,
        )
      }
    } finally {
      for (const dataset of opened.datasets) await gdal.close(dataset).catch(() => undefined)
    }
    const { default: JSZip } = await import('jszip')
    const zip = new JSZip()
    const prefix = `/output/${target}.gdb/`
    for (const file of await gdal.getOutputFiles()) {
      if (!file.path.startsWith(prefix)) continue
      zip.file(`${gdbName}.gdb/${file.path.slice(prefix.length)}`, await gdal.getFileBytes(file.path))
    }
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  }

  return {
    loadGdal: load,
    withGdal,
    listLayers,
    listRasters,
    listUnread,
    describeRaster,
    rasterGeoTiff,
    readLayer,
    writeGeodatabase,
  }
}
