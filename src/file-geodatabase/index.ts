/**
 * Reads Esri File Geodatabases (version 9 and later, 64-bit object ids included) without GDAL: a few
 * kilobytes of script instead of a 40 MB download. Written from the public description of the format
 * (https://github.com/rouault/dump_gdbtable/wiki/FGDB-Spec). DOM- and network-free; works in a worker.
 *
 * Coordinates are returned in the layer's own coordinate system, exactly as stored. True curves (arcs,
 * Bézier curves, ellipses) become short straight segments no farther from the curve than `deviation`.
 */
import type { Feature } from 'geojson'
import { codedDomain, domainsOf, type CodedDomain } from './domains.js'
import { type ByteSource, DamagedGeodatabase } from './bytes.js'
import { type Box, readShape } from './geometry.js'
import { type Field, type FieldType, Table, type TableGeometry } from './table.js'

export { blobSource, type ByteSource, DamagedGeodatabase } from './bytes.js'
export { UnsupportedShape } from './geometry.js'
export type { CodedDomain } from './domains.js'
export type { FieldType } from './table.js'

export class UnsupportedGeodatabase extends Error {
  override name = 'UnsupportedGeodatabase'
}

export type GeodatabaseField = {
  name: string
  alias: string
  type: FieldType
  /** The most characters a text field takes. */
  length?: number
  /** The values its domain allows, with the description of each; only a domain of coded values has them. */
  domain?: CodedDomain
}
export type GeodatabaseLayer = {
  name: string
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

type Listed = { name: string; number: number; definition: string | null }
const SPATIAL = '{70737809-852C-4A03-9E22-2CECEA5B9BFA}'
const PLAIN = '{CD06BC3B-789D-4C51-AAFA-A467912B8965}'
/** Raster datasets, mosaic datasets and raster catalogues. */
const RASTERS = [
  '{5ED667A3-9CA9-44A2-8029-D95BF23704B9}',
  '{F8413DCB-2248-4935-BFE9-315F397E5110}',
  '{35B601F7-45CE-4AFF-ADB7-7702D3839B12}',
]
const CODED = '{8C368B12-A12E-4C7E-9638-C9C64E69E98F}'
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

export class FileGeodatabase {
  private tables = new Map<string, Promise<Table>>()
  private listed: Promise<Listed[]> | null = null
  private rasters: string[] = []
  private domains = new Map<string, CodedDomain>()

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
        if (typeof name === 'string') numbers.set(name, id)
      }
    const items = numbers.get('GDB_Items')
    const listed: Listed[] = []
    if (items) {
      const table = await this.table(items)
      for await (const rows of table.rows())
        for (const { row } of rows) {
          const item = table.values(row, (f) => ['Type', 'Name', 'Definition'].includes(f.name))
          if (RASTERS.includes(String(item?.Type))) this.rasters.push(String(item!.Name))
          if (item?.Type === CODED) {
            const domain = codedDomain(String(item.Definition ?? ''))
            if (domain) this.domains.set(domain.name, domain)
          }
          if (item?.Type !== SPATIAL && item?.Type !== PLAIN) continue
          const number = numbers.get(String(item.Name))
          if (number) listed.push({ name: String(item.Name), number, definition: item.Definition as string | null })
        }
    }
    // Version 9 geodatabases, and any with a damaged list: every table that is not the system's own.
    if (!listed.length && !this.rasters.length)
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

  /** The rasters it holds, by name. Their cells are not read. */
  async rasterNames(): Promise<string[]> {
    await this.list()
    return [...this.rasters]
  }

  async layer(name: string): Promise<GeodatabaseLayer> {
    const { number, definition } = await this.find(name)
    const { fields, geometry, rowCount } = await this.table(number)
    const domains = domainsOf(definition ?? '')
    return {
      name,
      geometry: geometry?.kind ?? null,
      featureCount: rowCount,
      fields: fields
        .filter((f) => f.type !== 'objectid' && f.type !== 'geometry')
        .map(({ name, alias, type, length }) => {
          const domain = this.domains.get(domains.get(name) ?? '')
          return { name, alias, type, ...(length && { length }), ...(domain && { domain }) }
        }),
      wkid: geometry && wkidOf(definition, geometry.wkt),
      wkt: geometry?.wkt ?? null,
      hasZ: geometry?.hasZ ?? false,
      extent: geometry?.extent ?? null,
    }
  }

  async read(name: string, options: ReadLayerOptions = {}): Promise<LayerRead> {
    const { boxes, heights = false, most = Infinity, signal, onProgress } = options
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
        const properties = table.values(row, want, (bytes) => {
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
        })
        if (!properties || (boxes && !geometry && table.geometry)) continue
        if (out.features.length >= most) throw new RangeError(`${name} has more than ${most} features to read.`)
        out.features.push({ type: 'Feature', id, properties, geometry: geometry as unknown as Feature['geometry'] })
      }
      seen += rows.length
      onProgress?.(seen, table.rowCount)
    }
    return out
  }
}
