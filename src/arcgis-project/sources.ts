import { flag, given, one, text, type Cim } from './cim.js'
import { crsOf, type ProjectCrs } from './places.js'
import { plainField } from './renderers.js'

/** Where a layer or table has its data. */
export type ProjectSource = {
  /**
   * `file`: in a folder or a geodatabase on disk. `service`: on the web. `database`: in an enterprise database.
   * `events`: points made from the coordinates in a table. `other`: `type` says what.
   */
  kind: 'file' | 'service' | 'database' | 'events' | 'other'
  /** Esri's name for the kind of workspace: `FileGDB`, `Shapefile`, `Raster`, `DelimitedTextFile`, `FeatureService`… */
  type: string
  /** The folder or geodatabase, with `/` between folders: from the project's own folder, or a whole path. */
  workspace: string
  dataset: string
  holds: 'features' | 'table' | 'raster' | 'other'
  featureDataset?: string
  url?: string
  /** For `events`. */
  events?: { table: ProjectSource; x: string; y: string; z?: string; crs?: ProjectCrs }
}
/** One table joined to a layer: `field` of the layer (or an earlier join) against `joinField` of the table. */
export type ProjectJoin = { table: ProjectSource; field: string; joinField: string; keepAll: boolean; many: boolean }

const isWhole = (path: string) => /^([a-z]:)?\//i.test(path)
/** A path from a folder, with its `.` and `..` worked out where that can be done. */
export function resolvePath(folder: string, path: string): string {
  const from = path.replace(/\\/g, '/')
  const parts = isWhole(from) ? from.split('/') : [...folder.split('/').filter(Boolean), ...from.split('/')]
  const out: string[] = []
  parts.forEach((part, i) => {
    if (part === '.' || (part === '' && i)) return
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop()
    else out.push(part)
  })
  return (from.startsWith('//') ? '/' : '') + out.join('/')
}
/** `DATABASE=..\data\roads.gdb;VERSION=…` as its parts, by name in capitals. */
function connection(value: unknown): Record<string, string> {
  const parts = (text(value) ?? '').matchAll(/(?:^|;)\s*([^=;]+)=("[^"]*"|[^;]*)/g)
  return Object.fromEntries([...parts].map(([, key, part]) => [key.trim().toUpperCase(), part.replace(/^"|"$/g, '')]))
}

const kindOf = (type: string): ProjectSource['kind'] =>
  /^(SDE|Sql|OLEDB|NoSQL|BigDataConnection)$/.test(type) ? 'database'
  : /^(FeatureService|WFS|StreamService|KnowledgeGraph|TrackingServer)$/.test(type) ? 'service'
  : /^(FileGDB|Shapefile|Raster|DelimitedTextFile|Excel|Access|SQLite|Cad|ArcInfo|Parquet|NetCDF|Tin|LASDataset|BIMFile)$/.test(type) ? 'file'
  : 'other' // prettier-ignore

export type Sources = { source?: ProjectSource; joins: ProjectJoin[] }
/** A data connection, taken apart into the layer's own data and what is joined to it. */
export function sourcesOf(cim: Cim | undefined, folder: string): Sources {
  if (!cim) return { joins: [] }
  if (cim.type === 'CIMRelQueryTableDataConnection') {
    const own = sourcesOf(one(cim.sourceTable), folder)
    const { source: table } = sourcesOf(one(cim.destinationTable), folder)
    // A join is kept as a relationship that begins at the joined table, unless it is marked as going forward.
    const [near, far] = flag(cim.joinForward) ? [cim.primaryKey, cim.foreignKey] : [cim.foreignKey, cim.primaryKey]
    const join = table && { table, field: plainField(text(near) ?? ''), joinField: plainField(text(far) ?? ''), keepAll: cim.joinType !== 'esriLeftInnerJoin', many: !flag(cim.oneToFirst) } // prettier-ignore
    return { source: own.source, joins: [...own.joins, ...(join ? [join] : [])] }
  }
  if (cim.type === 'CIMXYEventDataConnection') {
    const { source: table, joins } = sourcesOf(one(cim.xYEventTableDataConnection) ?? one(cim.xyEventTableDataConnection), folder) // prettier-ignore
    if (!table) return { joins }
    const events = given({ table, x: text(cim.xFieldName) ?? '', y: text(cim.yFieldName) ?? '', z: text(cim.zFieldName), crs: crsOf(one(cim.spatialReference)) }) // prettier-ignore
    return { source: { ...table, kind: 'events', holds: 'features', events }, joins }
  }
  const server = one(cim.serverConnection)
  const url = text(cim.url) ?? text(cim.uRL) ?? text(cim.uRI) ?? text(server?.url) ?? text(server?.uRL)
  const parts = connection(cim.workspaceConnectionString)
  const type =
    text(cim.workspaceFactory) ?? String(cim.type ?? 'unknown').replace(/^CIM|DataConnection$|Connection$/g, '')
  const kind =
    parts.URL || (url && !cim.workspaceConnectionString) || /Service/.test(cim.type ?? '') ? 'service' : kindOf(type)
  const dataset = text(cim.dataset) ?? text(cim.objectName) ?? ''
  const datasetType = text(cim.datasetType) ?? ''
  const where = parts.DATABASE ?? parts.URL ?? ''
  return {
    joins: [],
    source: given<ProjectSource>({
      kind,
      type,
      workspace: kind === 'file' ? resolvePath(folder, where) : where,
      dataset,
      holds: /Table/.test(datasetType) ? 'table' : /Raster|Mosaic/.test(datasetType) ? 'raster' : datasetType === 'esriDTFeatureClass' ? 'features' : 'other', // prettier-ignore
      featureDataset: text(cim.featureDataset),
      url: parts.URL ?? url,
    }),
  }
}

const stem = (name: string) => name.replace(/\.[^./]*$/, '')
const lower = (path: string) => path.toLowerCase()
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
/**
 * The files among `files` that hold a source's data: those at its path where they are there, else those of a
 * geodatabase or a file with the same name in whatever folder.
 */
export function filesOfSource<T extends { path: string }>(source: ProjectSource, files: readonly T[]): T[] {
  const { workspace, dataset, events } = source
  if (events) return filesOfSource(events.table, files)
  if (source.kind !== 'file') return []
  const place = lower(workspace)
  const isDatabase = /\.(gdb|mdb|accdb|gpkg|sqlite|geodatabase|xlsx?|dwg|dxf|dgn)$/.test(place)
  if (isDatabase) {
    const at = (wanted: string) => files.filter(({ path }) => ('/' + lower(path) + '/').includes('/' + wanted + '/'))
    const exact = files.filter(({ path }) => lower(path) === place || lower(path).startsWith(place + '/'))
    const named = exact.length ? exact : at(nameOf(place))
    // A geodatabase is a folder, which is often passed on zipped.
    const zipped = new Set([nameOf(place), stem(nameOf(place))].map((name) => name + '.zip'))
    return named.length ? named : files.filter(({ path }) => zipped.has(lower(nameOf(path))))
  }
  // A shapefile or a raster comes in several files with one name; a grid is a folder.
  const wanted = lower(dataset)
  const names = new Set([wanted, stem(wanted)])
  const belongs = ({ path }: T) => names.has(lower(nameOf(path))) || names.has(stem(lower(nameOf(path)))) || lower(nameOf(path)).startsWith(wanted + '.') // prettier-ignore
  const beside = files.filter(
    (file) => belongs(file) && lower(file.path).slice(0, -nameOf(file.path).length - 1) === place,
  )
  return beside.length ? beside : files.filter(belongs)
}

type Holder = { source?: ProjectSource; joins: ProjectJoin[]; layers?: readonly Holder[] }
/** Every source on disk that layers and tables read from, each once: what a person has to find when a project came alone. */
export function sourcesNeeded(rows: readonly Holder[]): ProjectSource[] {
  const found = new Map<string, ProjectSource>()
  const add = (source?: ProjectSource) => {
    if (source?.events) add(source.events.table)
    else if (source?.kind === 'file') found.set(lower(`${source.workspace}|${source.dataset}`), source)
  }
  const walk = (list: readonly Holder[]) => {
    for (const row of list) {
      add(row.source)
      for (const join of row.joins) add(join.table)
      walk(row.layers ?? [])
    }
  }
  walk(rows)
  return [...found.values()]
}
