import { isSevenZip, unpackSevenZip, type SevenZipOptions } from '../archives/seven-zip.js'
import { unzipEntry, zipEntries } from '../zip-entries.js'
import { decode, given, many, one, parseCim, text, type Cim } from './cim.js'
import { layoutOf, type ProjectLayout } from './layouts.js'
import { addressOf, layersOf, mapOf, tablesOf, type Lookup, type ProjectLayer, type ProjectMap, type ProjectTable } from './layers.js' // prettier-ignore
import { viewOf, type ProjectView } from './places.js'

/** A file and where it lies. The same as `PickedFile` of `/ui/picked-files`. */
export type PlacedFile = { file: Blob; path: string }
export type ArcgisProject = {
  /** What kind of file it was: a project, or one map, layer or layout. */
  kind: 'project' | 'map' | 'layer' | 'layout'
  name: string
  /** Where the document lies in its package. Paths of sources start from the same place. */
  path: string
  /** The version of ArcGIS Pro that wrote it, as far as the file says. */
  version?: string
  maps: ProjectMap[]
  /** The map whose window was open in front, as far as the file says. */
  activeMap?: string
  layouts: ProjectLayout[]
  /** What a layer file holds. A project has its layers in its maps. */
  layers: ProjectLayer[]
  tables: ProjectTable[]
  /** The project's geoprocessing environments by name, such as `cellSize`, as ArcGIS Pro keeps them. Data is there by its path. */
  environments?: Record<string, string>
  /** What else is in the project: toolboxes that hold tools, notebooks, tasks… */
  items: { kind: 'toolbox' | 'notebook' | 'task' | 'other'; name: string }[]
  /** Documents that could not be read. */
  damaged: string[]
  /** The other files of a package, its data among them. Empty for a file that came alone. */
  files: PlacedFile[]
}
export type ReadOptions = Pick<SevenZipOptions, 'limits' | 'onProgress' | 'signal'>

const documents = /\.(aprx|mapx|lyrx|pagx)$/i
const packages = /\.(ppkx|aptx|mpkx|lpkx)$/i
/** Whether a file is one of those read here, by its name. */
export const isArcgisFile = (name: string) => documents.test(name) || packages.test(name)
const stem = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '')
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

async function isZip(file: Blob) {
  const [a, b, c, d] = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  return a === 0x50 && b === 0x4b && c === 3 && d === 4
}
/** The names of the tools in a toolbox. Those of the older kind, `.tbx`, cannot be listed. */
async function toolsIn(file: Blob): Promise<string[]> {
  const names = (await zipEntries(file).catch(() => [])).map((entry) => entry.name)
  return names.flatMap((name) => /([^/]+)\.tool\/tool\.content$/.exec(name)?.[1] ?? [])
}

/** The documents of an .aprx, by their address. Addresses differ from the entries' names in case, and in an extension. */
async function projectDocuments(file: Blob, options: ReadOptions, damaged: string[]) {
  const entries = (await zipEntries(file)).filter(
    ({ name, size }) => /\.(json|xml)$/i.test(name) && !/^(metadata|thumbnails)\//i.test(name) && size > 0,
  )
  const found = new Map<string, Cim>()
  const largest = 200 << 20
  let left = 2 * largest
  for (const [i, entry] of entries.entries()) {
    options.signal?.throwIfAborted()
    if (entry.size > largest || (left -= entry.size) < 0) throw new Error(`${entry.name} is too large to open.`)
    try {
      found.set(entry.name.toLowerCase(), parseCim(await (await unzipEntry(file, entry)).text()))
    } catch {
      damaged.push(entry.name)
    }
    options.onProgress?.(i + 1, entries.length)
  }
  return found
}
const finder =
  (found: Map<string, Cim>): Lookup =>
  (address) => {
    const path = addressOf(address).toLowerCase()
    return found.get(path) ?? found.get(path.replace(/\.xml$/, '.json')) ?? found.get(path.replace(/\.json$/, '.xml'))
  }

/** They are in the settings of one of the project's modules, as XML within the document. */
function environmentsIn(project: Cim) {
  const xml = many(project.moduleSettings).flatMap((one) => text(one.settingsXML) ?? []).find((one) => one.includes('<environments>')) // prettier-ignore
  const part = xml && /<environments>([\s\S]*?)<\/environments>/.exec(xml)?.[1]
  if (!part) return undefined
  const all = [...part.matchAll(/<env name="(\w+)">([^<]*)<\/env>/g)].map(([, name, value]) => [name, decode(value).trim()]) // prettier-ignore
  return all.length ? (Object.fromEntries(all) as Record<string, string>) : undefined
}

type Parts = Pick<
  ArcgisProject,
  'environments' | 'maps' | 'layouts' | 'layers' | 'tables' | 'items' | 'version' | 'activeMap' | 'damaged'
>
async function readProject(file: Blob, folder: string, options: ReadOptions): Promise<Parts> {
  const damaged: string[] = []
  const found = await projectDocuments(file, options, damaged)
  const find = finder(found)
  const project = find('GISProject.json')
  if (!project) throw new Error('This file holds no ArcGIS Pro project.')
  const all = [...found].filter(([, cim]) => cim.type === 'CIMMap' || cim.type === 'CIMLayout')
  // Maps and layouts in the order of the project's own list; whatever it does not name comes last.
  const listed = many(project.projectItems).flatMap((item) => text(item.catalogPath)?.replace(/^CIMPATH=/i, '').toLowerCase() ?? []) // prettier-ignore
  const place = (path: string) => (listed.indexOf(path) + listed.length + 1) % (listed.length + 1)
  all.sort(([a], [b]) => place(a) - place(b))
  const views = many(project.views).filter((view) => view.type === 'CIMMapView')
  const seen = new Map<string, ProjectView | undefined>()
  for (const view of views) {
    const path = addressOf(text(view.viewableObjectPath) ?? '').toLowerCase()
    if (!seen.has(path)) seen.set(path, viewOf(one(view.camera)))
  }
  const maps = all.filter(([, cim]) => cim.type === 'CIMMap').map(([path, cim]) => mapOf(addressOf(text(cim.uRI) ?? path), cim, find, folder, seen.get(path))) // prettier-ignore
  const open = [...seen.keys()].map((path) => maps.find((map) => map.id.toLowerCase() === path))
  const items = many(project.projectItems).flatMap((item): ArcgisProject['items'] => {
    const kind = ({ Notebook: 'notebook', Task: 'task', Tasks: 'task' } as const)[text(item.itemType) ?? '']
    return kind ? [{ kind, name: text(item.name) ?? kind }] : []
  })
  const about = find('DocumentInfo.xml') ?? {}
  return given<Parts>({
    maps,
    layouts: all.filter(([, cim]) => cim.type === 'CIMLayout').map(([path, cim]) => layoutOf(addressOf(text(cim.uRI) ?? path), cim)), // prettier-ignore
    layers: [],
    tables: [],
    items,
    environments: environmentsIn(project),
    version: text(about.version) ?? text(about.documentVersion),
    activeMap: open.find((map) => map?.kind === 'map' || map?.kind === 'scene')?.id,
    damaged,
  })
}

/** A .mapx, .lyrx or .pagx: one document with all it refers to beside it. */
function readDocument(cim: Cim, folder: string): Parts & { kind: ArcgisProject['kind'] } {
  const definitions = ['mapDefinitions', 'layerDefinitions', 'tableDefinitions', 'elevationSurfaceLayerDefinitions']
  const found = new Map<string, Cim>()
  for (const part of definitions)
    for (const definition of many(cim[part])) found.set(addressOf(text(definition.uRI) ?? '').toLowerCase(), definition)
  const find = finder(found)
  const map = one(cim.mapDefinition)
  const layout = one(cim.layoutDefinition)
  const maps = [...(map ? [map] : []), ...many(cim.mapDefinitions)]
  const kind = layout ? 'layout' : maps.length ? 'map' : 'layer'
  return {
    kind,
    maps: maps.map((one) => mapOf(addressOf(text(one.uRI) ?? ''), one, find, folder)),
    layouts: layout ? [layoutOf(addressOf(text(layout.uRI) ?? ''), layout)] : [],
    layers: kind === 'layer' ? layersOf(cim.layers ?? cim.layerDefinitions, find, folder) : [],
    tables: kind === 'layer' ? tablesOf(cim.tables ?? cim.tableDefinitions, find, folder) : [],
    items: [],
    damaged: [],
    ...given({ version: text(cim.version) }),
  }
}

/**
 * A package holds its document once for each version of ArcGIS Pro, in `p20`, `p30`… The newest is the one to open. A
 * layer file under `userdata` was put in as a file, not as what the package is.
 */
function mainDocument(files: readonly PlacedFile[]) {
  const kinds = ['aprx', 'mapx', 'pagx', 'lyrx']
  const rank = ({ path }: PlacedFile) => {
    const version = /(?:^|\/)p(\d+)\//i.exec(path)?.[1]
    const kind = kinds.indexOf(path.slice(path.lastIndexOf('.') + 1).toLowerCase())
    return [/(^|\/)userdata\//i.test(path) ? 1 : 0, kind, -(version ? Number(version) : 0), path.split('/').length]
  }
  return files
    .filter(({ path }) => documents.test(path))
    .map((file) => ({ file, rank: rank(file) }))
    .sort((a, b) => a.rank.map((n, i) => n - b.rank[i]).find((n) => n) ?? 0)[0]?.file
}

/**
 * Reads a project (.aprx), map (.mapx), layer (.lyrx) or layout file (.pagx) of ArcGIS Pro, or a package of one (.ppkx,
 * .mpkx, .lpkx), as a plain description. It goes by what the file holds, not by its extension. Nothing is loaded from
 * the web, and the data itself is not read: `filesOfSource` finds a layer's files.
 */
export async function readArcgisProject(name: string, file: Blob, options: ReadOptions = {}): Promise<ArcgisProject> {
  const packed = await isSevenZip(file)
  const zipped = !packed && (await isZip(file))
  const entries = zipped ? await zipEntries(file) : []
  const alone = entries.some((entry) => /^GISProject\.(json|xml)$/i.test(entry.name))
  let files: PlacedFile[] = []
  let main: PlacedFile = { path: name.slice(name.lastIndexOf('/') + 1), file }
  if (packed || (zipped && !alone)) {
    if (packed) {
      files = (await unpackSevenZip(file, options)).map((entry) => ({ path: entry.name, file: entry.file }))
    } else
      for (const entry of entries)
        if (!entry.name.endsWith('/'))
          files.push({ path: entry.name.replace(/\\/g, '/'), file: await unzipEntry(file, entry) })
    const found = mainDocument(files)
    if (!found) {
      if (files.some(({ path }) => /\.(mxd|lyr|sxd|3dd)$/i.test(path)))
        throw new Error('This package was made by ArcMap. Open it in ArcGIS Pro and share it from there.')
      throw new Error('This package holds no project, map or layer of ArcGIS Pro.')
    }
    files = files.filter((other) => other !== found && !/(^|\/)esriinfo\//i.test(other.path))
    main = found
  }
  const folder = folderOf(main.path)
  const isProject = alone || (main.file !== file && (await isZip(main.file)))
  const parts = isProject
    ? { kind: 'project' as const, ...(await readProject(main.file, folder, options)) }
    : readDocument(await main.file.text().then(parseCim).catch(() => Promise.reject(new Error(`${main.path} is not a file of ArcGIS Pro.`))), folder) // prettier-ignore
  const items = [...parts.items]
  for (const { path, file: other } of files) {
    // A package holds the toolboxes of every version it was made for.
    if (/\.ipynb$/i.test(path)) items.push({ kind: 'notebook', name: stem(path) })
    else if (/\.atbx$/i.test(path) && (folderOf(path) === folder || !/(^|\/)p\d+\//i.test(path)))
      if ((await toolsIn(other)).length) items.push({ kind: 'toolbox', name: stem(path) })
  }
  const known = new Set<string>()
  return {
    ...parts,
    items: items.filter(({ kind, name: item }) => !known.has(kind + item) && known.add(kind + item)),
    name: stem(main.path) || stem(name),
    path: main.path,
    files,
  }
}
