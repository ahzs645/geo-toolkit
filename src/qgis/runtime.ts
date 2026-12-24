/**
 * QGIS plugins in the browser, unmodified. A plugin's calls to QGIS and Qt are answered by the Python in `python/`,
 * and what that needs from the outside (a map, windows, files, projections, geometry, data) comes from one bridge
 * built here out of this package's own tools and what the application hands in.
 *
 * Plugins run in the page with the page's rights. Only start ones the person chose and you would trust with the page.
 */
import proj4 from 'proj4'
import type { Map as MapLibreMap } from 'maplibre-gl'
import type { FeatureCollection } from 'geojson'
import { openGeoTiff, type Raster, type RasterBand } from './geotiff.js'
import { geometry } from './geometry.js'
import { createMapHost, type MapHostOptions, type QgisLayerNews, type QgisLayerOrder } from './map-host.js'
import { drawSymbol } from './marks.js'
import { createPage, type PageOptions, type QgisPlaces } from './page.js'
import { readPluginZip, type PluginFacts } from './plugin-zip.js'
import { call, canWait, type PyCall, type PyodideLike } from './python-proxy.js'

export type { PluginFacts, PyodideLike, QgisPlaces, Raster, RasterBand }

/** A vector layer the application offers. */
export type OfferedLayer = {
  /** The rows, in the coordinates of `crs` (default: longitude and latitude). */
  geojson: FeatureCollection | (() => FeatureCollection | Promise<FeatureCollection>)
  crs?: string
  /** `Point`, `MultiPolygon`, ... Worked out from the rows when left out. */
  geometry?: string
  /** `integer`, `double`, `string`, `boolean`, `date`, `datetime`. Worked out from the rows when left out. */
  fields?: { name: string; type?: string; alias?: string; length?: number; precision?: number }[]
  /** Called with the rows when a plugin saves its edits. Without it the layer's changes stay with the plugin. */
  save?(geojson: FeatureCollection): void
  /** `false`: the application draws it, so it isn't drawn here a second time. */
  drawn?: boolean
}
export type OfferedRaster = Omit<Raster, 'read' | 'crs' | 'bands' | 'placed'> & {
  crs?: string | null
  placed?: boolean
  bands: Partial<RasterBand>[]
  drawn?: boolean
  read(band: number, x: number, y: number, w: number, h: number): ArrayLike<number> | Promise<ArrayLike<number>>
}

/** A layer of the QGIS project, whoever put it there. */
export type ProjectLayer = {
  id: string
  name: string
  /** `vector`, `raster`, ... */
  kind: string
  visible: boolean
  /** The ids of its selected features. */
  selected: number[]
  /** True for the application's own, from `addLayer`, `addRaster`, `openLayer` or `openRaster`. */
  offered: boolean
}
/** A layer's rows as they are now, edits that aren't saved yet included. */
export type LayerRows = {
  name: string
  /** `EPSG:3005`, or empty where the layer has none. */
  crs: string
  geometry: string
  fields: { name: string; type: string }[]
  /** In the coordinates of `crs`; each `id` is the feature's. */
  geojson: FeatureCollection
}

export interface QgisHost {
  places: QgisPlaces
  map?: MapLibreMap
  mapOptions?: Omit<MapHostOptions, 'map' | 'readRaster'>
  /**
   * Finds the layer behind an address a plugin opens: a file it was given, a service, a table. `files` holds the
   * file's bytes when Python has it. Null when it isn't yours; the plugin then sees an invalid layer.
   */
  openLayer?(
    uri: string,
    provider: string,
    files: Map<string, Uint8Array>,
  ): OfferedLayer | null | Promise<OfferedLayer | null>
  /** The same for rasters. GeoTIFFs a plugin has as a file are read here already. */
  openRaster?(uri: string, provider: string): OfferedRaster | null | Promise<OfferedRaster | null>
  /** Defines a coordinate system that isn't among the ones built in, as a proj string or WKT. */
  crs?(code: string): { name: string; definition: string; bounds?: [number, number, number, number] } | null
  /** Network requests from plugins. Default: `fetch`, without cookies. */
  fetch?: typeof fetch
  /** Asks the person for files. Default: the browser's own file window. */
  pickFiles?(title: string, extensions: string[], several: boolean): Promise<File[]>
  /**
   * Python packages to fetch from PyPI when a plugin imports them: the import's name and the package's. Added to the ones
   * QGIS's installers come with (OWSLib, Plotly and a few more). `false`: fetch none.
   */
  packages?: Record<string, string> | false
  /** A file a plugin wrote where the person asked for it. Default: a download. */
  saved?(name: string, content: Blob): void
  /** Keeps plugins' settings between visits. `initial` is what an earlier `save` was given. */
  settings?: { initial?: string; save?(json: string): void }
  /** A plugin's error, with its Python traceback. */
  error?(message: string, traceback: string): void
  log?(message: string, tag: string, level: string): void
  openUrl?: PageOptions['openUrl']
  /** A picture for one of QGIS's theme icons, by its file name. QGIS's own icons aren't included: they are GPL. */
  themeIcon?(name: string): string | null
  /** The project's layers, top first, each time they, their visibility or their selection changed. */
  layers?(layers: ProjectLayer[]): void
  showTable?(layerId: string, filter: string): void
  showProperties?(layerId: string): void
  showLog?(): void
}

const HOME = '/qgis'
const PLUGINS = '/plugins'
/** Packages QGIS's own installers come with that Pyodide doesn't: what plugins import, and its name on PyPI. */
const DESKTOP_PACKAGES: Record<string, string> = { owslib: 'OWSLib', plotly: 'plotly', httplib2: 'httplib2', openpyxl: 'openpyxl', xlwt: 'xlwt', exifread: 'ExifRead', chardet: 'chardet', oauthlib: 'oauthlib', defusedxml: 'defusedxml', geopy: 'geopy' } // prettier-ignore
const FILES = '/files'
const LOADED = 'from qgis import _host, utils; import sys'
const PROJECT = "__import__('qgis.core').core.QgsProject.instance()"

function describe(key: string, layer: OfferedLayer, rows: FeatureCollection | null) {
  const kinds = new Set((rows?.features ?? []).flatMap((f) => (f.geometry ? [f.geometry.type] : [])))
  const single = [...kinds][0]?.replace('Multi', '')
  const guess = !kinds.size ? 'NoGeometry' : [...kinds].every((k) => k.replace('Multi', '') === single) ? (kinds.size > 1 ? `Multi${single}` : [...kinds][0]) : 'GeometryCollection' // prettier-ignore
  const of = (name: string) => {
    let type = ''
    for (const f of rows?.features ?? []) {
      const v = (f.properties ?? {})[name] as unknown
      if (v === null || v === undefined) continue
      const t = typeof v === 'boolean' ? 'boolean' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer64' : 'double') : 'string' // prettier-ignore
      if (!type || (type === 'integer64' && t === 'double')) type = t
      else if (type !== t && !(type === 'double' && t === 'integer64')) return 'string'
    }
    return type || 'string'
  }
  const names = layer.fields ?? [...new Set((rows?.features ?? []).flatMap((f) => Object.keys(f.properties ?? {})))].map((name) => ({ name }) as NonNullable<OfferedLayer['fields']>[number]) // prettier-ignore
  return {
    key,
    crs: layer.crs ?? 'EPSG:4326',
    geometry: layer.geometry ?? guess,
    fields: names.map((f) => ({ length: 0, precision: 0, alias: '', ...f, type: f.type ?? of(f.name) })),
    count: rows?.features.length ?? null,
    extent: null,
  }
}

const pickWithBrowser = (document: Document) => (_title: string, extensions: string[], several: boolean) =>
  new Promise<File[]>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    // A shapefile is several files, so more than one can always be chosen for it.
    const parts = extensions.includes('shp') ? ['shx', 'dbf', 'prj', 'cpg'] : []
    input.multiple = several || parts.length > 0
    input.accept = extensions.concat(parts).map((e) => `.${e}`).join(',') // prettier-ignore
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])))
    input.addEventListener('cancel', () => resolve([]))
    input.click()
  })

export async function startQgis(options: {
  pyodide: PyodideLike
  host: QgisHost
  python?: Record<string, string>
  document?: Document
}) {
  // prettier-ignore
  const { pyodide, host } = options
  const document = options.document ?? globalThis.document
  const view = document.defaultView!
  /** Writes files the person chose or dropped where Python can open them. */
  const keepFiles = async (chosen: File[]) => {
    const paths: string[] = []
    for (const f of chosen) {
      const path = `${FILES}/${f.name.replace(/[/\\]/g, '_')}`
      pyodide.FS.writeFile(path, new Uint8Array(await f.arrayBuffer()))
      paths.push(path)
    }
    return paths
  }
  const files = options.python ?? (await import('./python-files.mjs')).default
  for (const [path, text] of Object.entries(files)) {
    const full = `${HOME}/${path}`
    pyodide.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')))
    pyodide.FS.writeFile(full, text)
  }
  for (const folder of [PLUGINS, FILES]) pyodide.FS.mkdirTree(folder)

  const { page, close: closePage } = createPage({ places: host.places, document, openUrl: host.openUrl })
  const layers = new Map<string, { layer: OfferedLayer; rows: FeatureCollection | null }>()
  const rasters = new Map<string, OfferedRaster>()
  let last = 0
  const rowsOf = async (l: OfferedLayer) => (typeof l.geojson === 'function' ? await l.geojson() : l.geojson)
  const readRaster = (key: string, band: number, x: number, y: number, w: number, h: number) => rasters.get(key)!.read(band, x, y, w, h) // prettier-ignore
  const map = host.map ? createMapHost({ map: host.map, readRaster, ...host.mapOptions }) : null

  // Projections, each pair prepared once.
  const converters = new Map<string, proj4.Converter>()
  const project = (from: string, to: string, flat: Float64Array) => {
    const name = `${from}|${to}`
    let c = converters.get(name)
    if (!c) converters.set(name, (c = proj4(from, to)))
    const out = new Float64Array(flat.length)
    for (let i = 0; i < flat.length; i += 2) {
      let at: number[] = [NaN, NaN]
      try {
        at = c.forward([flat[i], flat[i + 1]])
      } catch {
        // Python reports the point that can't be converted.
      }
      out[i] = at[0]
      out[i + 1] = at[1]
    }
    return out
  }

  // Files plugins write where the person asked: handed over once they have stopped changing.
  const expected = new Set<string>()
  const given = new Map<string, number>()
  const ready = new Map<string, Uint8Array>()
  let watching = 0
  let handing = 0
  const stamp = (path: string) => {
    const s = pyodide.FS.stat(path) as unknown as { mtime: Date | number; size: number }
    return Number(s.mtime) + s.size
  }
  const offer = (path: string, bytes: Uint8Array) => {
    ready.set(path, bytes)
    view.clearTimeout(handing)
    handing = view.setTimeout(() => void handOver(), 400)
  }
  async function handOver() {
    const all = [...ready]
    ready.clear()
    const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
    const give = host.saved ?? ((n: string, content: Blob) => {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(content)
      a.download = n
      a.click()
      view.setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
    }) // prettier-ignore
    if (all.length < 3) for (const [p, bytes] of all) give(name(p), new Blob([bytes as Uint8Array<ArrayBuffer>]))
    else {
      const { default: JSZip } = await import('jszip')
      const zip = new JSZip()
      for (const [p, bytes] of all) zip.file(name(p), bytes)
      give(`${name(all[0][0]).replace(/\.[^.]*$/, '')}.zip`, await zip.generateAsync({ type: 'blob' }))
    }
  }
  const seen = new Map<string, number>()
  const look = () => {
    for (const path of expected) {
      if (!pyodide.FS.analyzePath(path).exists) continue
      const folder = pyodide.FS.isDir(pyodide.FS.stat(path).mode)
      for (const p of folder
        ? pyodide.FS.readdir(path)
            .filter((n) => !/^\.\.?$/.test(n))
            .map((n) => `${path}/${n}`)
        : [path]) {
        // prettier-ignore
        if (pyodide.FS.isDir(pyodide.FS.stat(p).mode)) continue
        const now = stamp(p)
        if (seen.get(p) === now && given.get(p) !== now) {
          given.set(p, now)
          offer(p, pyodide.FS.readFile(p))
        }
        seen.set(p, now)
      }
    }
  }

  const known = new Map<string, ProjectLayer>()
  function told(text: string) {
    const news = JSON.parse(text) as { layers: QgisLayerNews[]; order: QgisLayerOrder }
    map?.layers(news)
    for (const n of news.layers) {
      if (n.removed) known.delete(n.id)
      else known.set(n.id, { visible: false, kind: '', name: '', ...known.get(n.id), id: n.id, offered: layers.has(n.source ?? '') || rasters.has(n.source ?? ''), ...(n.name === undefined ? {} : { name: n.name }), ...(n.kind ? { kind: n.kind } : {}), selected: (n.selected ?? []) as number[] }) // prettier-ignore
    }
    host.layers?.(news.order.flatMap(({ id, visible }) => {
      const layer = known.get(id)
      return layer ? [{ ...layer, visible }] : []
    })) // prettier-ignore
  }

  const bridge = {
    ...page,
    // The map
    ...(map ? { openMap: map.openMap } : {}),
    layers: told,
    drawnByPage: (source: string) => (layers.get(source)?.layer ?? rasters.get(source))?.drawn === false,
    paintSymbol(ctx: CanvasRenderingContext2D, text: string) {
      const { steps, kind, parts } = JSON.parse(text)
      drawSymbol(ctx, steps, kind, parts)
    },
    // Data
    geometry,
    project,
    crs: (code: string) => {
      const known = host.crs?.(code)
      return known ? JSON.stringify(known) : null
    },
    // What the application has offered already is answered at once, so it works where Python can't wait.
    openLayer(uri: string, provider: string, bytes: Map<string, Uint8Array>) {
      const own = layers.get(uri)
      if (own && (own.rows || (own.layer.fields && own.layer.geometry))) return JSON.stringify(describe(uri, own.layer, own.rows)) // prettier-ignore
      return (async () => {
        const key = own ? uri : `layer-${++last}`
        const found = own?.layer ?? (await host.openLayer?.(uri, provider, bytes))
        if (!found) return null
        const rows = found.fields && found.geometry ? null : await rowsOf(found)
        layers.set(key, { layer: found, rows })
        return JSON.stringify(describe(key, found, rows))
      })()
    },
    readLayer(key: string) {
      const { layer, rows } = layers.get(key)!
      return rows ? JSON.stringify(rows) : rowsOf(layer).then((all) => JSON.stringify(all))
    },
    saveLayer(source: string, _provider: string, json: string) {
      const l = layers.get(source)
      if (!l) return
      const rows = JSON.parse(json) as FeatureCollection
      l.rows = rows
      l.layer.save?.(rows)
    },
    openRaster(uri: string, provider: string, bytes: Uint8Array | null) {
      const about = (key: string, { width, height, extent, crs, placed, bands }: OfferedRaster) =>
        JSON.stringify({ key, width, height, extent, crs, placed: placed ?? true, bands: bands.map((b) => ({ type: 'float32', nodata: null, scale: 1, offset: 0, ...b, ...(Number.isNaN(b.nodata) ? { nodata: 'nan' } : {}) })) }) // prettier-ignore
      const own = rasters.get(uri)
      if (own) return about(uri, own)
      return (async () => {
        const found = (await host.openRaster?.(uri, provider)) ?? (bytes ? await openGeoTiff(bytes).catch((e: Error) => (bridge.log(`${uri}: ${e.message}`, 'Raster', 'Warning'), null)) : null) // prettier-ignore
        if (!found) return null
        const key = `raster-${++last}`
        rasters.set(key, found)
        return about(key, found)
      })()
    },
    readRaster,
    // Files
    keepFiles,
    async openFiles(title: string, extensions: string, several: boolean) {
      const wanted = extensions.split(',').filter((e) => e && e !== '*')
      const chosen = await (host.pickFiles ?? pickWithBrowser(document))(title, wanted, several)
      const paths = await keepFiles(chosen)
      const main = paths.filter(
        (p) => !wanted.length || wanted.some((e) => p.toLowerCase().endsWith(`.${e.toLowerCase()}`)),
      )
      return main.length ? main : paths
    },
    expectFile(path: string) {
      expected.add(path)
      if (pyodide.FS.analyzePath(path).exists && !pyodide.FS.isDir(pyodide.FS.stat(path).mode))
        given.set(path, stamp(path))
      if (!watching) watching = view.setInterval(look, 700)
    },
    wroteFile(path: string, bytes: Uint8Array) {
      if (![...expected].some((e) => path === e || path.startsWith(`${e}/`) || path.replace(/\.[^./]*$/, '') === e.replace(/\.[^./]*$/, ''))) return // prettier-ignore
      given.set(path, stamp(path))
      offer(path, bytes)
    },
    async fetch(verb: string, url: string, headers: string, body: Uint8Array | null, timeout: number) {
      const stop = new AbortController()
      const timer = timeout > 0 ? view.setTimeout(() => stop.abort(), timeout) : 0
      try {
        const got = await (host.fetch ?? view.fetch.bind(view))(url, {
          method: verb,
          headers: JSON.parse(headers || '{}') as Record<string, string>,
          credentials: 'omit',
          signal: stop.signal,
          ...(body && !/^(GET|HEAD)$/i.test(verb) ? { body: body as Uint8Array<ArrayBuffer> } : {}),
        })
        return [
          got.status,
          JSON.stringify(Object.fromEntries(got.headers)),
          new Uint8Array(await got.arrayBuffer()),
          null,
        ]
      } catch (e) {
        const why = stop.signal.aborted ? 'The request took too long' : `${(e as Error).message} (the address may be wrong, or its server may not allow requests from web pages)` // prettier-ignore
        return [0, '{}', null, why]
      } finally {
        view.clearTimeout(timer)
      }
    },
    saveSettings: (json: string) => host.settings?.save?.(json),
    // Telling
    error(message: string, traceback: string) {
      if (host.error) host.error(message, traceback)
      else console.error(traceback)
    },
    log: (message: string, tag: string, level: string) => host.log?.(message, tag, level),
    themeIcon: (name: string) => host.themeIcon?.(name) ?? null,
    ...(host.showTable ? { showTable: host.showTable.bind(host) } : {}),
    ...(host.showProperties ? { showProperties: host.showProperties.bind(host) } : {}),
    ...(host.showLog ? { showLog: host.showLog.bind(host) } : {}),
  }

  pyodide.runPython(`import sys\nfor p in ('${HOME}', '${PLUGINS}'):\n    if p not in sys.path: sys.path.insert(0, p)`)
  const inner = pyodide.pyimport('qgis._host') as { bridge: unknown; missing: { toJs(o?: object): unknown } }
  inner.bridge = bridge
  if (host.settings?.initial)
    (pyodide.pyimport('qgis.PyQt.QtCore') as { _restore_settings?(json: string): void })._restore_settings?.(host.settings.initial) // prettier-ignore
  const utils = pyodide.pyimport('qgis.utils') as Record<string, PyCall & { append(v: string): void }>
  utils.plugin_paths.append(PLUGINS)
  await pyodide.runPythonAsync(`${LOADED}\nutils.initInterface()`)
  const plugins = new Map<string, PluginFacts & { running: boolean }>()

  const fetchPackages = async (sources: string[]) => {
    if (host.packages === false) return
    const known = { ...DESKTOP_PACKAGES, ...host.packages }
    const wanted = Object.keys(known).filter((name) => {
      const uses = new RegExp(`^\\s*(?:import|from)\\s+${name}\\b`, 'm')
      return sources.some((code) => uses.test(code))
    })
    for (const name of wanted) {
      await pyodide.loadPackage?.(['micropip'])
      await pyodide.runPythonAsync(`import importlib.util\nif importlib.util.find_spec(${JSON.stringify(name)}) is None:\n    import micropip\n    await micropip.install(${JSON.stringify(known[name])})`).catch((e) => bridge.log(String(e), 'Python packages', 'Warning')) // prettier-ignore
    }
  }

  /** Runs Python with the QGIS modules ready, on a stack that can wait. */
  const run = (code: string) => pyodide.runPythonAsync(code)
  const quoted = (text: string) => JSON.stringify(text)
  const show = async (python: string, name: string, on: boolean) =>
    String(await run(`from qgis.core import QgsProject, QgsVectorLayer, QgsRasterLayer\n_l = ${python}\nif not _l.isValid(): raise ValueError(${quoted(`${name} could not be opened`)})\nQgsProject.instance().addMapLayer(_l)\nif not ${on ? 'True' : 'False'}: QgsProject.instance().layerTreeRoot().findLayer(_l).setItemVisibilityChecked(False)\n_l.id()`)) // prettier-ignore

  return {
    pyodide,
    map,
    bridge,
    plugins,
    run,
    /** Puts a plugin's files in place. `start` runs it. */
    async addPlugin(zip: Blob) {
      const { facts, files: inside } = await readPluginZip(zip)
      if (plugins.get(facts.id)?.running) await this.stopPlugin(facts.id)
      for (const [path, bytes] of inside) {
        const full = `${PLUGINS}/${facts.id}/${path}`
        pyodide.FS.mkdirTree(full.slice(0, full.lastIndexOf('/')))
        pyodide.FS.writeFile(full, bytes)
      }
      // Python packages it imports that Pyodide has (NumPy, SciPy and so on) are fetched now.
      const text = [...inside].filter(([p]) => p.endsWith('.py') && !/(^|\/)tests?\//.test(p)).map(([, b]) => new TextDecoder().decode(b)) // prettier-ignore
      for (const code of text) await pyodide.loadPackagesFromImports?.(code).catch(() => undefined)
      await fetchPackages(text)
      await run(`${LOADED}\nimport importlib; importlib.invalidate_caches(); utils.updateAvailablePlugins()`)
      plugins.set(facts.id, { ...facts, running: false })
      return facts
    },
    async startPlugin(id: string) {
      const fine = await call(utils.startPlugin, id)
      const p = plugins.get(id)
      if (p) p.running = Boolean(fine)
      return Boolean(fine)
    },
    async stopPlugin(id: string) {
      await call(utils.unloadPlugin, id)
      const p = plugins.get(id)
      if (p) p.running = false
    },
    /** Adds a layer to the QGIS project; plugins see it and the map draws it. Returns the layer's id. */
    async addLayer(name: string, layer: OfferedLayer, visible = true) {
      const key = `offered-${++last}`
      layers.set(key, { layer, rows: layer.fields && layer.geometry && typeof layer.geojson === 'function' ? null : await rowsOf(layer) }) // prettier-ignore
      return show(`QgsVectorLayer(${quoted(key)}, ${quoted(name)}, 'page')`, name, visible)
    },
    async addRaster(name: string, raster: OfferedRaster | Uint8Array, visible = true) {
      const key = `offered-${++last}`
      rasters.set(key, raster instanceof Uint8Array ? await openGeoTiff(raster) : raster)
      return show(`QgsRasterLayer(${quoted(key)}, ${quoted(name)}, 'page')`, name, visible)
    },
    async removeLayer(id: string) {
      await run(`${PROJECT}.removeMapLayer(${quoted(id)})`)
    },
    async showLayer(id: string, visible: boolean) {
      await run(`_n = ${PROJECT}.layerTreeRoot().findLayer(${quoted(id)})\nif _n: _n.setItemVisibilityChecked(${visible ? 'True' : 'False'})`) // prettier-ignore
    },
    /** Selects features of a vector layer, as if picked in QGIS; many plugins work on what is selected. */
    async select(id: string, features: number[]) {
      await run(`_l = ${PROJECT}.mapLayer(${quoted(id)})\nif _l: _l.selectByIds(${JSON.stringify(features)})`)
    },
    /** What a vector layer holds now, such as one a plugin made, in its own coordinates or those of `crs`. Null when it is gone or isn't a vector layer. */
    async readLayer(id: string, crs = '') {
      const text = await run(`import json\nfrom qgis.core import QgsCoordinateReferenceSystem, QgsWkbTypes, QgsVectorLayer\n_c = ${quoted(crs)}\n_l = ${PROJECT}.mapLayer(${quoted(id)})\njson.dumps({'name': _l.name(), 'crs': _c or _l.crs().authid(), 'geometry': QgsWkbTypes.displayString(_l.wkbType()), 'fields': [{'name': f.name(), 'type': f.typeName()} for f in _l.fields()], 'geojson': json.loads(_l._as_json(QgsCoordinateReferenceSystem(_c) if _c else None))}) if isinstance(_l, QgsVectorLayer) else ''`) // prettier-ignore
      return text ? (JSON.parse(String(text)) as LayerRows) : null
    },
    /** The QGIS calls plugins asked for that aren't here, and how often. */
    missing: () => JSON.parse(String(pyodide.runPython(`import json\nfrom qgis import _host\njson.dumps(_host.missing)`))) as Record<string, number>, // prettier-ignore
    /** False where the browser can't hold a Python call: plugins that open a dialog and wait for it won't run. */
    canWait: canWait(),
    async close() {
      for (const p of plugins.values()) if (p.running) await this.stopPlugin(p.id).catch(() => undefined)
      view.clearInterval(watching)
      map?.close()
      closePage()
      inner.bridge = null
    },
  }
}
export type Qgis = Awaited<ReturnType<typeof startQgis>>
