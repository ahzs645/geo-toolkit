/**
 * Reads Esri File Geodatabases (version 9 and later, 64-bit object ids included) without GDAL: a few
 * kilobytes of script instead of a 40 MB download. Written from the public description of the format
 * (https://github.com/rouault/dump_gdbtable/wiki/FGDB-Spec). DOM- and network-free; works in a worker.
 *
 * Coordinates are returned in the layer's own coordinate system, exactly as stored. True curves (arcs,
 * Bézier curves, ellipses) become short straight segments no farther from the curve than `deviation`.
 */
import type { Feature } from 'geojson'
import { type ItemMetadata, readItemMetadata } from './metadata.js'
import { type AnnotationDesign, type AnnotationElement, annotationIn, readElement } from './annotation.js'
import { type AttributeRule, designOf, type EditorTracking, type Subtypes } from './design.js'
import { type CodedDomain, domainIn, type GeodatabaseDomain, type RangeDomain } from './domains.js'
import { type ByteSource, DamagedGeodatabase } from './bytes.js'
import { type Box, readShape } from './geometry.js'
import { rasterValueTable, type RasterValueTable } from '../grids/rasterValues.js'
import { type RasterBands, type RasterLayout, type RasterRead, readBands, readCells, UnsupportedRaster } from './raster.js' // prettier-ignore
import { type Field, type FieldType, Table, type TableGeometry } from './table.js'

export { type AnnotationDesign, type AnnotationElement, type AnnotationSymbol } from './annotation.js'
export { blobSource, type ByteSource, DamagedGeodatabase } from './bytes.js'
export { UnsupportedShape } from './geometry.js'
export { type ItemMetadata, readItemMetadata } from './metadata.js'
export type { AttributeRule, EditorTracking, Subtype, SubtypeField, Subtypes } from './design.js'
export type { CodedDomain, GeodatabaseDomain, RangeDomain } from './domains.js'
export type { FieldType } from './table.js'
export { UnsupportedRaster } from './raster.js'
export type { RasterCells, RasterCompression, RasterLayout, RasterPixel, RasterRead } from './raster.js'

export class UnsupportedGeodatabase extends Error {
  override name = 'UnsupportedGeodatabase'
}

export type GeodatabaseField = {
  name: string
  alias: string
  type: FieldType
  /** The most characters a text field takes. */
  length?: number
  /** The values its domain allows, with the description of each, where the domain is one of coded values. */
  domain?: CodedDomain
  /** The least and the most its domain allows, where the domain is a range. */
  range?: RangeDomain
  /** What a new feature gets. A subtype can have its own. */
  default?: string | number
  /** It may not be left empty. */
  required?: boolean
}
export type GeodatabaseLayer = {
  name: string
  /** What the layer is shown as, where that is not its name. */
  alias?: string
  /** Null for a table without shapes. */
  geometry: TableGeometry['kind'] | null
  featureCount: number
  fields: GeodatabaseField[]
  /** EPSG or Esri code of the coordinate system, where the geodatabase names one. */
  wkid: number | null
  /** Esri's description of the coordinate system. */
  wkt: string | null
  hasZ: boolean
  /** The layer's stored extent, which can be larger than its features. */
  extent: Box | null
  /** The kinds its features are sorted into, each with defaults and domains of its own. */
  subtypes?: Subtypes
  tracking?: EditorTracking
  rules?: AttributeRule[]
  /** Its item description, where it has one. */
  metadata?: ItemMetadata
  /** For annotation: the scale its texts are sized for, and their symbols. */
  annotation?: AnnotationDesign
}
export type ReadLayerOptions = {
  /** Attributes to return; all but binary ones when left out. */
  fields?: string[]
  /** Only features whose extent touches one of these boxes, in the layer's own coordinates. */
  boxes?: Box[]
  /** Heights as third coordinates, where there are any. */
  heights?: boolean
  /** The farthest a straight segment may be from a true curve, in map units; the layer's tolerance by default. */
  deviation?: number
  /**
   * Gives the `Element` of each annotation as the JSON of an `AnnotationElement`, in place of its bytes. It is left out
   * where it can't be read.
   */
  annotation?: boolean
  /** Stop with an error past this many features. */
  most?: number
  signal?: AbortSignal
  onProgress?: (rows: number, total: number) => void
}
export type LayerRead = {
  features: Feature[]
  /** Features whose true curves were turned into segments. */
  curved: number
  /** 3D surfaces returned as their faces seen from above. */
  surfaces: number
  /** Features returned without a shape because theirs could not be read, with the reason. */
  unreadable: Array<{ id: number; reason: string }>
}

export type GeodatabaseRaster = RasterLayout & {
  name: string
  /** EPSG or Esri code of the coordinate system, where the geodatabase names one. */
  wkid: number | null
  /** Esri's description of the coordinate system. */
  wkt: string | null
  /** Its attribute table: what each value is called, how many cells have it, and its colour if the table has one. */
  values: RasterValueTable | null
  /** Why its attribute table is left out, where it has one that can't be read. */
  valuesUnread?: string
}
export type ReadRasterOptions = {
  /** Counted from 1. All of them when left out. */
  bands?: number[]
  /** 0 is every cell; 1 the first pyramid level, half as wide, and so on up to the raster's `pyramids`. */
  level?: number
  signal?: AbortSignal
  onProgress?: (blocks: number, total: number) => void
}

type Listed = { name: string; number: number; definition: string | null; documentation?: string | null }
const SPATIAL = '{70737809-852C-4A03-9E22-2CECEA5B9BFA}'
const PLAIN = '{CD06BC3B-789D-4C51-AAFA-A467912B8965}'
/** Null for one that is read here, or what it is called. */
const RASTERS: Record<string, string | null> = {
  '{5ED667A3-9CA9-44A2-8029-D95BF23704B9}': null,
  '{F8413DCB-2248-4935-BFE9-315F397E5110}': 'a mosaic dataset',
  '{35B601F7-45CE-4AFF-ADB7-7702D3839B12}': 'a raster catalogue',
}
const DOMAINS = ['{8C368B12-A12E-4C7E-9638-C9C64E69E98F}', '{C29DA988-8C3E-45F7-8B5C-18E51EE7BEB4}']
const fileName = (number: number) => `a${number.toString(16).padStart(8, '0')}`

// Esri's own codes for systems that EPSG numbers too.
const SAME: Record<number, number> = { 102100: 3857, 102113: 3857, 102190: 3005 }
const NAMED: Record<string, number> = {
  NAD_1983_BC_Environment_Albers: 3005,
  GCS_WGS_1984: 4326,
  GCS_North_American_1983: 4269,
  WGS_1984_Web_Mercator_Auxiliary_Sphere: 3857,
}

/** The layer's own description decides; the geodatabase's list of items can hold an older code. */
function wkidOf(definition: string | null, wkt: string | null): number | null {
  const name = wkt && /^\w+\["([^"]+)"/.exec(wkt)?.[1]
  if (name && NAMED[name]) return NAMED[name]
  const reference = definition && /<SpatialReference[\s\S]*?<\/SpatialReference>/.exec(definition)?.[0]
  const code =
    (reference && (/<LatestWKID>(\d+)</.exec(reference) ?? /<WKID>(\d+)</.exec(reference))) ||
    (wkt && /AUTHORITY\["(?:EPSG|ESRI)",\s*"?(\d+)"?\]\s*\]\s*$/i.exec(wkt))
  return code ? (SAME[Number(code[1])] ?? (Number(code[1]) || null)) : null
}

/** The coordinate system in the description of an item, spelled out. */
function systemIn(definition: string | null): string | null {
  const found = definition && /<SpatialReference\b[\s\S]*?<WKT>([^<]+)<\/WKT>/.exec(definition)?.[1]
  return found ? found.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim() : null // prettier-ignore
}

/** UTM zones, which Esri's descriptions name without a code. */
function zoneOf(wkt: string | null): number | null {
  const found = wkt && /^PROJCS\["(NAD_1983|WGS_1984)_UTM_Zone_(\d+)([NS])"/.exec(wkt)
  if (!found) return null
  const zone = Number(found[2])
  return found[1] === 'WGS_1984' ? (found[3] === 'N' ? 32600 : 32700) + zone : found[3] === 'N' && zone <= 23 ? 26900 + zone : null // prettier-ignore
}

/** A field's domain, under the name that says which kind it is. */
function domainOf(domain?: GeodatabaseDomain): Pick<GeodatabaseField, 'domain' | 'range'> {
  if (!domain) return {}
  const { name } = domain
  return 'codes' in domain
    ? { domain: { name, codes: domain.codes } }
    : { range: { name, min: domain.min, max: domain.max } }
}

export class FileGeodatabase {
  private tables = new Map<string, Promise<Table>>()
  private listed: Promise<Listed[]> | null = null
  /** By name: null, or why one is not read. */
  private rasters = new Map<string, string | null>()
  /** What the list of items says of each raster. */
  private definitions = new Map<string, string>()
  /** The number of every table by its name in small letters, the system's own included. */
  private numbers = new Map<string, number>()
  private bands = new Map<string, Promise<RasterBands>>()
  private known = new Map<string, GeodatabaseDomain>()

  /** `files` are the geodatabase folder's files by name, without the folder. */
  constructor(private files: Map<string, ByteSource | (() => Promise<ByteSource>)>) {
    this.files = new Map([...files].map(([name, file]) => [name.toLowerCase(), file]))
  }

  private async file(name: string): Promise<ByteSource> {
    const found = this.files.get(name)
    if (!found) throw new DamagedGeodatabase(`This geodatabase has no ${name}. Choose every file in its folder.`)
    return typeof found === 'function' ? found() : found
  }

  private table(number: number): Promise<Table> {
    const name = fileName(number)
    let table = this.tables.get(name)
    if (!table) {
      const compressed = [...this.files.keys()].some((file) => file.startsWith(name) && /\.(cdf|sdc)$/.test(file))
      if (compressed && !(this.files.has(name + '.gdbtable') && this.files.has(name + '.gdbtablx')))
        table = Promise.reject(
          new UnsupportedGeodatabase('This layer is compressed. Uncompress the geodatabase in ArcGIS Pro first.'),
        )
      else
        table = Promise.all([this.file(name + '.gdbtable'), this.file(name + '.gdbtablx')]).then(([data, index]) =>
          Table.open(data, index),
        )
      this.tables.set(name, table)
    }
    return table
  }

  /** The tables and feature classes a person sees, from the geodatabase's own lists. */
  private list(): Promise<Listed[]> {
    this.listed ??= this.readList()
    return this.listed
  }
  private async readList(): Promise<Listed[]> {
    const numbers = new Map<string, number>()
    for await (const rows of (await this.table(1)).rows())
      for (const { id, row } of rows) {
        const name = (await this.table(1)).values(row, (f) => f.name === 'Name')?.Name
        if (typeof name !== 'string') continue
        numbers.set(name, id)
        this.numbers.set(name.toLowerCase(), id)
      }
    const items = numbers.get('GDB_Items')
    const listed: Listed[] = []
    if (items) {
      const table = await this.table(items)
      for await (const rows of table.rows())
        for (const { row } of rows) {
          const item = table.values(row, (f) => ['Type', 'Name', 'Definition', 'Documentation'].includes(f.name))
          const kind = RASTERS[String(item?.Type)]
          if (kind !== undefined) {
            this.rasters.set(String(item!.Name), kind)
            this.definitions.set(String(item!.Name), String(item!.Definition ?? ''))
          }
          if (DOMAINS.includes(String(item?.Type))) {
            const domain = domainIn(String(item!.Definition ?? ''))
            if (domain) this.known.set(domain.name, domain)
          }
          // The geodatabase’s own tables, such as those of rule errors, are not listed, as in ArcGIS Pro.
          if ((item?.Type !== SPATIAL && item?.Type !== PLAIN) || /^GDB_/i.test(String(item.Name))) continue
          const number = numbers.get(String(item.Name))
          if (number) listed.push({ name: String(item.Name), number, definition: item.Definition as string | null, documentation: item.Documentation as string | null }) // prettier-ignore
        }
    }
    // Version 9 geodatabases, and any with a damaged list: every table that is not the system's own.
    if (!listed.length && !this.rasters.size)
      for (const [name, number] of numbers) if (!/^GDB_/i.test(name)) listed.push({ name, number, definition: null })
    // A deleted table can stay on the list after its files are gone.
    const tables = [...this.files.keys()].filter((name) => /\.(gdbtable|cdf|sdc)$/.test(name))
    return listed.filter(({ number }) => tables.some((name) => name.startsWith(fileName(number) + '.')))
  }

  private async find(name: string): Promise<Listed> {
    const found = (await this.list()).find((l) => l.name === name)
    if (!found) throw new Error(`This geodatabase has no layer named ${name}.`)
    return found
  }

  async layerNames(): Promise<string[]> {
    return (await this.list()).map((l) => l.name)
  }

  /** Every domain of the geodatabase, used by a field or not. */
  async domains(): Promise<GeodatabaseDomain[]> {
    await this.list()
    return [...this.known.values()]
  }

  /** The rasters it holds, by name, with the mosaics and raster catalogues that `raster` refuses. */
  async rasterNames(): Promise<string[]> {
    await this.list()
    return [...this.rasters.keys()]
  }

  private async rasterTable(name: string, prefix: string): Promise<Table> {
    await this.list()
    const kind = this.rasters.get(name)
    if (kind === undefined) throw new Error(`This geodatabase has no raster named ${name}.`)
    if (kind) throw new UnsupportedRaster(`${name} is ${kind}, which cannot be read here. Raster datasets can.`)
    const number = this.numbers.get((prefix + name).toLowerCase())
    if (!number || !this.files.has(fileName(number) + '.gdbtable'))
      throw new DamagedGeodatabase(`The files of the raster ${name} are not all here. Choose every file in the geodatabase’s folder.`) // prettier-ignore
    return this.table(number)
  }
  private rasterBands(name: string): Promise<RasterBands> {
    let bands = this.bands.get(name)
    if (!bands) {
      bands = this.rasterTable(name, 'fras_bnd_').then((table) => readBands(table, name))
      this.bands.set(name, bands)
    }
    return bands
  }

  /** What a raster dataset is, without its cells. `UnsupportedRaster` says why one can't be read. */
  async raster(name: string): Promise<GeodatabaseRaster> {
    const { layout } = await this.rasterBands(name)
    // Its cells are in tables of their own, and can be read where this one can't.
    const table = await this.rasterTable(name, '').catch(() => null)
    const definition = this.definitions.get(name) ?? null
    const wkt = table?.fields.find((f) => f.type === 'raster')?.wkt || systemIn(definition)
    return { name, ...layout, wkid: wkidOf(definition, wkt) ?? zoneOf(wkt), wkt, ...(await this.rasterValues(name)) }
  }
  private async rasterValues(name: string): Promise<Pick<GeodatabaseRaster, 'values' | 'valuesUnread'>> {
    const number = this.numbers.get(`vat_${name}`.toLowerCase())
    // The list can still name one that was deleted.
    if (!number || ![...this.files.keys()].some((file) => file.startsWith(fileName(number) + '.')))
      return { values: null }
    const table = await this.table(number).catch((problem: Error) => problem)
    if (table instanceof Error)
      return {
        values: null,
        ...(table instanceof UnsupportedGeodatabase ? { valuesUnread: table.message.replace('layer', 'table') } : {}),
      }
    const columns = table.fields.filter((f) => ['int16', 'int32', 'int64', 'float32', 'float64', 'string'].includes(f.type)) // prettier-ignore
    const rows: (string | number | null)[][] = []
    for await (const batch of table.rows())
      for (const { row } of batch) {
        const values = table.values(row, (f) => columns.includes(f)) ?? {}
        rows.push(columns.map((f) => (values[f.name] as string | number | null | undefined) ?? null))
      }
    const names = columns.map((f) => f.name)
    return { values: rasterValueTable(names, rows) }
  }

  /** The cells of a raster dataset, row by row from the top. */
  async readRaster(name: string, options: ReadRasterOptions = {}): Promise<RasterRead> {
    const { bands, level = 0, signal, onProgress } = options
    const known = await this.rasterBands(name)
    if (!Number.isInteger(level) || level < 0 || level > known.layout.pyramids)
      throw new RangeError(`${name} has ${known.layout.pyramids} pyramid levels, and no level ${level}.`)
    return readCells(await this.rasterTable(name, 'fras_blk_'), known, name, { chosen: bands, level, signal, onProgress }) // prettier-ignore
  }

  async layer(name: string): Promise<GeodatabaseLayer> {
    const { number, definition, documentation } = await this.find(name)
    const { fields, geometry, rowCount } = await this.table(number)
    const design = designOf(definition ?? '')
    const { alias: shown, subtypes, tracking, rules } = design
    const metadata = documentation ? readItemMetadata(documentation) : null
    const annotation = annotationIn(definition ?? '')
    return {
      name,
      ...(shown && shown !== name && { alias: shown }),
      geometry: geometry?.kind ?? null,
      featureCount: rowCount,
      fields: fields
        .filter((f) => f.type !== 'objectid' && f.type !== 'geometry')
        .map(({ name, alias, type, length }) => {
          const { domain: named, ...rest } = design.fields.get(name) ?? {}
          const domain = this.known.get(named ?? '')
          return { name, alias, type, ...(length && { length }), ...domainOf(domain), ...rest }
        }),
      wkid: geometry && wkidOf(definition, geometry.wkt),
      wkt: geometry?.wkt ?? null,
      hasZ: geometry?.hasZ ?? false,
      extent: geometry?.extent ?? null,
      ...(subtypes && { subtypes }),
      ...(tracking && { tracking }),
      ...(rules.length && { rules }),
      ...(metadata && { metadata }),
      ...(annotation && { annotation }),
    }
  }

  async read(name: string, options: ReadLayerOptions = {}): Promise<LayerRead> {
    const { boxes, heights = false, annotation = false, most = Infinity, signal, onProgress } = options
    const table = await this.table((await this.find(name)).number)
    const unknown = options.fields?.find((f) => !table.fields.some((field) => field.name === f))
    if (unknown) throw new Error(`${name} has no field named ${unknown}.`)
    const chosen = options.fields && new Set(options.fields)
    const want = (f: Field) => (chosen ? chosen.has(f.name) : f.type !== 'binary' && f.type !== 'raster')
    const grid = table.geometry?.grid
    const deviation = options.deviation ?? Math.max(grid?.tolerance ?? 0, 2 / (grid?.scale ?? 1))
    if (!(deviation > 0)) throw new Error('The deviation from true curves must be positive.')
    const out: LayerRead = { features: [], curved: 0, surfaces: 0, unreadable: [] }
    let seen = 0
    for await (const rows of table.rows(signal)) {
      for (const { id, row } of rows) {
        let geometry: Feature['geometry'] | null = null
        let element: AnnotationElement | null = null
        const keep = (bytes: Uint8Array, { name }: Field) => {
          if (name.toLowerCase() === 'element') element = readElement(bytes)
        }
        const properties = table.values(
          row,
          want,
          (bytes) => {
            const start = bytes.at
            try {
              // Several boxes: the first one the shape touches keeps it.
              for (const each of boxes ?? [undefined]) {
                bytes.at = start
                const shape = readShape(bytes, { grid: grid!, heights, deviation, box: each })
                if (shape === 'outside') continue
                geometry = shape.geometry
                if (shape.curved) out.curved++
                if (shape.surface) out.surfaces++
                return !boxes || geometry !== null
              }
              return false
            } catch (error) {
              out.unreadable.push({ id, reason: error instanceof Error ? error.message : String(error) })
              return true
            }
          },
          annotation ? keep : undefined,
        )
        if (!properties || (boxes && !geometry && table.geometry)) continue
        if (element) properties.Element = JSON.stringify(element)
        if (out.features.length >= most) throw new RangeError(`${name} has more than ${most} features to read.`)
        out.features.push({ type: 'Feature', id, properties, geometry: geometry as unknown as Feature['geometry'] })
      }
      seen += rows.length
      onProgress?.(seen, table.rowCount)
    }
    return out
  }
}
