/**
 * Everything an application does with QGIS plugins, in one object: the list of plugins, starting and stopping them, and
 * keeping them in step with the application's own layers and selection. Python and the QGIS layer are fetched when the
 * first plugin starts. `react.tsx` shows it; any other interface can read `getState` and `subscribe`.
 */
import type { Feature, FeatureCollection } from 'geojson'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { keptPlugins } from './kept-plugins.js'
import type { PluginFacts } from './plugin-zip.js'
import type { PyodideLike } from './python-proxy.js'
import type { LayerRows, OfferedLayer, OfferedRaster, ProjectLayer, Qgis, QgisHost } from './runtime.js'

/** The version of Pyodide this was tested with, on its own public server. */
export const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/'

export type QgisPlugin = { facts: PluginFacts; status: 'stopped' | 'starting' | 'running' }
export type QgisPluginsState = {
  plugins: QgisPlugin[]
  /** What is being waited for, in words. */
  busy: string
  problem: { message: string; details: string } | null
  /** Layers that plugins made, top first. They stay until they are removed, as in QGIS. */
  made: ProjectLayer[]
  /** False in a browser where Python cannot pause, so plugins' dialogs cannot wait for an answer. */
  dialogs: boolean
}

type FeatureId = string | number
type Shared = {
  /** What plugins call it. */
  name: string
  /** Tells it from the others; `name` when left out. */
  id?: string
  visible?: boolean
  /** Changes when the content does, and the layer is then given anew. Default: the rows of a layer that isn't a function. */
  version?: unknown
}
/**
 * One of the application's layers. The application goes on drawing it, unless the layer says `drawn: true`. Give a
 * function, with a `version`, to describe the layer only once a plugin runs.
 */
export type SharedLayer = Shared &
  (
    | {
        layer: SharedRows | (() => SharedRows)
        /** The ids of the selected features, as in the rows; a feature without one goes by its place, from 1. */
        selected?: readonly FeatureId[]
      }
    | { raster: OfferedRaster | (() => OfferedRaster) }
  )
export type SharedRows = Omit<OfferedLayer, 'save'> & {
  /** Takes the rows when a plugin saves its edits. Return the layer's new `version`, unless it is these rows. */
  save?(rows: FeatureCollection): unknown
}

export interface QgisPluginsHost {
  map(): MapLibreMap | null
  /** A plugin selected features in one of the application's layers. */
  selected?(layer: string, ids: FeatureId[]): void
  /** A plugin put something where the person may not be looking: a panel in a dock, or buttons in the toolbar. */
  opened?(place: 'panels' | 'tools'): void
}
export interface QgisPluginsOptions {
  /** Begins the names of what is kept in this browser: the plugins and their settings. */
  name: string
  /** Where Pyodide's files are. Default: `PYODIDE_URL`, so nothing has to be installed or served. */
  pyodideUrl?: string
  /** Loads Pyodide another way, such as from the application's own bundle. */
  loadPyodide?(): Promise<PyodideLike>
  /** Anything else of `QgisHost`: files, coordinate systems, services, icons. */
  host?: Omit<QgisHost, 'map' | 'places' | 'settings' | 'layers' | 'error'>
}

const placeNames = ['windows', 'bars', 'messages', 'status', 'right', 'bottom'] as const
/** `windows` covers the page by itself; an interface puts the others where it wants them. */
export type QgisPlaceName = (typeof placeNames)[number]

type Known = {
  id: string
  version: unknown
  visible: boolean
  selected: string
  /** QGIS numbers features; an application may name them otherwise. */
  numbers: Map<string, number>
  names: Map<number, FeatureId>
}
const keyOf = (ids: number[]) => [...ids].sort((a, b) => a - b).join()
const once = <T extends object>(value: T | (() => T)): T => (typeof value === 'function' ? (value as () => T)() : value)
const versionOf = (next: SharedLayer) =>
  next.version ?? ('raster' in next ? next.raster : typeof next.layer === 'function' ? undefined : next.layer.geojson)

export function createQgisPlugins({ name, pyodideUrl = PYODIDE_URL, loadPyodide, host = {} }: QgisPluginsOptions) {
  const zips = new Map<string, Blob>()
  const kept = keptPlugins(`${name}.qgis`)
  let state: QgisPluginsState = { plugins: [], busy: '', problem: null, made: [], dialogs: true }
  const listeners = new Set<() => void>()
  const set = (change: Partial<QgisPluginsState>) => {
    state = { ...state, ...change }
    listeners.forEach((listener) => listener())
  }
  const mark = (id: string, status: QgisPlugin['status']) =>
    set({ plugins: state.plugins.map((p) => (p.facts.id === id ? { ...p, status } : p)) })
  const showProblem = (error: unknown, details = '') =>
    set({ problem: { message: error instanceof Error ? error.message : String(error), details } })

  // Where plugins put their windows and tools. They outlive whatever part of the interface shows them.
  const places = Object.fromEntries(
    placeNames.map((place) => {
      const el = document.createElement('div')
      el.className = `qgis-place qgis-${place}`
      return [place, el]
    }),
  ) as Record<QgisPlaceName, HTMLDivElement>

  let page: QgisPluginsHost | null = null
  const waiting = new Set<() => void>()
  let qgis: Promise<Qgis> | null = null
  let added = new Set<string>()
  let known = new Map<string, Known>()
  let selecting = 0

  const settingsKey = `${name}.qgis.settings`
  const storage = {
    read() {
      try {
        return localStorage.getItem(settingsKey) ?? undefined
      } catch {
        return undefined
      }
    },
    write(json: string) {
      try {
        localStorage.setItem(settingsKey, json)
      } catch {
        // Storage is optional.
      }
    },
  }
  async function python(): Promise<PyodideLike> {
    if (loadPyodide) return loadPyodide()
    const url = new URL(pyodideUrl, document.baseURI).href
    const { loadPyodide: load } = (await import(/* @vite-ignore */ /* webpackIgnore: true */ url + 'pyodide.mjs')) as { loadPyodide(options: { indexURL: string }): Promise<PyodideLike> } // prettier-ignore
    return load({ indexURL: url })
  }
  /** The application's map. A plugin may be added while it is still loading. */
  async function mapReady(): Promise<MapLibreMap> {
    if (!page?.map()) {
      set({ busy: 'Waiting for the map…' })
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer)
          waiting.delete(done)
          resolve()
        }
        const timer = setTimeout(done, 30_000)
        waiting.add(done)
      })
    }
    const map = page?.map()
    if (!map) throw new Error('The map has not loaded, so the plugin was not started.')
    return map
  }
  async function begin(): Promise<Qgis> {
    const map = await mapReady()
    set({ busy: 'Getting Python ready. The first time this fetches up to 15 MB…' })
    const [{ startQgis }, { canWait }, pyodide] = await Promise.all([import('./runtime.js'), import('./python-proxy.js'), python()]) // prettier-ignore
    set({ dialogs: canWait() })
    document.body.append(places.windows)
    const { windows, bars, messages, status, right, bottom } = places
    return startQgis({
      pyodide,
      host: {
        ...host,
        map,
        places: { windows, bars, messages, status, docks: { left: right, right, top: bottom, bottom } },
        settings: { initial: storage.read(), save: storage.write },
        error: (message, traceback) => showProblem('The plugin ran into an error: ' + message, traceback),
        layers(layers) {
          set({ made: layers.filter((l) => !l.offered) })
          if (selecting) return
          for (const [key, layer] of known) {
            const selected = layers.find((l) => l.id === layer.id)?.selected
            if (!selected || keyOf(selected) === layer.selected) continue
            layer.selected = keyOf(selected)
            page?.selected?.(key, selected.map((n) => layer.names.get(n) ?? n)) // prettier-ignore
          }
        },
      },
    })
  }

  // The application's layers, given to plugins one change at a time.
  let offers: readonly SharedLayer[] = []
  let active: string | null = null
  let told: string | null = null
  let queue: Promise<unknown> = Promise.resolve()
  const share = () => (queue = queue.then(sync).catch((error) => console.error(error)))

  /** Numbers the rows for QGIS, and gives a plugin's edits back under the application's own ids. */
  function numbered(layer: Known, rows: SharedRows): OfferedLayer {
    const { geojson, save, ...rest } = rows
    const { numbers, names } = layer
    let given = geojson
    if (typeof geojson !== 'function') {
      const own = geojson.features.map((f, i) => f.id ?? i + 1)
      const whole = own.every((id) => /^\d{1,15}$/.test(String(id))) && new Set(own.map(String)).size === own.length
      own.forEach((id, i) => {
        const n = whole ? Number(id) : i + 1
        numbers.set(String(id), n)
        names.set(n, id)
      })
      given = { ...geojson, features: geojson.features.map((f, i) => ({ ...f, id: whole ? Number(own[i]) : i + 1 })) }
    }
    const named = (f: Feature): Feature => {
      const n = Number(f.id)
      if (!names.has(n)) {
        let id = n
        while (numbers.has(String(id))) id++
        names.set(n, id)
        numbers.set(String(id), n)
      }
      return { ...f, id: names.get(n) }
    }
    return {
      drawn: false,
      ...rest,
      geojson: given,
      ...(save && {
        save(edited: FeatureCollection) {
          const back = { ...edited, features: edited.features.map(named) }
          // What the plugin holds is the new version already.
          layer.version = save(back) ?? back
        },
      }),
    }
  }
  async function sync() {
    const running = await qgis
    if (!running) return
    const keys = new Map(offers.map((o) => [o.id ?? o.name, o]))
    for (const [key, layer] of [...known]) {
      const next = keys.get(key)
      if (next && versionOf(next) === layer.version) continue
      known.delete(key)
      await running.removeLayer(layer.id)
    }
    // From the bottom up: each new layer goes on top.
    for (const [key, next] of [...keys].reverse()) {
      const visible = next.visible ?? true
      let layer = known.get(key)
      if (!layer) {
        layer = { id: '', version: versionOf(next), visible, selected: '', numbers: new Map(), names: new Map() }
        layer.id = 'raster' in next ? await running.addRaster(next.name, { drawn: false, ...once(next.raster) }, visible) : await running.addLayer(next.name, numbered(layer, once(next.layer)), visible) // prettier-ignore
        known.set(key, layer)
      }
      if (layer.visible !== visible) {
        layer.visible = visible
        await running.showLayer(layer.id, visible)
      }
      if ('raster' in next) continue
      const { numbers } = layer
      const selected = (next.selected ?? []).flatMap((id) => numbers.get(String(id)) ?? (numbers.size ? [] : Number(id))) // prettier-ignore
      if (layer.selected === keyOf(selected)) continue
      layer.selected = keyOf(selected)
      selecting++
      try {
        await running.select(layer.id, selected)
        // What the page hears of this comes once Python is idle.
        await new Promise((done) => setTimeout(done, 60))
      } finally {
        selecting--
      }
    }
    const front = active === null ? undefined : known.get(active)?.id
    if (front && front !== told) await activate((told = front))
  }
  /** The layer plugins find chosen in the layer list. */
  async function activate(id: string) {
    const running = await qgis
    await running?.run(`from qgis import utils as _u\nfrom qgis.core import QgsProject as _p\n_a = _p.instance().mapLayer(${JSON.stringify(id)})\nif _a: _u.iface.setActiveLayer(_a)`) // prettier-ignore
  }

  async function stopAll() {
    const old = qgis
    qgis = null
    added = new Set()
    known = new Map()
    told = null
    queue = Promise.resolve()
    set({ made: [], busy: '', plugins: state.plugins.map((p) => ({ ...p, status: 'stopped' })) })
    await (await old?.catch(() => null))?.close()
    if (!qgis) Object.values(places).forEach((el) => el.replaceChildren())
  }
  async function stop(id: string) {
    await (await qgis)?.stopPlugin(id)
    mark(id, 'stopped')
  }

  return {
    places,
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    /** Connects the application's map and lists the plugins kept from earlier visits. Returns how to disconnect: plugins stop then. */
    connect(to: QgisPluginsHost) {
      page = to
      if (to.map()) waiting.forEach((done) => done())
      void kept.all().then(async (rows) => {
        const { readPluginZip } = await import('./plugin-zip.js')
        for (const { id, zip } of rows) {
          const read = await readPluginZip(zip).catch(() => null)
          if (!read || state.plugins.some((p) => p.facts.id === id)) continue
          zips.set(id, zip)
          set({ plugins: [...state.plugins, { facts: read.facts, status: 'stopped' }] })
        }
      })
      const watch = new MutationObserver((changes) => {
        // A dock a plugin opens has to be seen: the panel it goes in may be closed or behind another.
        if (changes.some(({ target, addedNodes, attributeName }) => attributeName === 'hidden' ? !(target as HTMLElement).hidden : addedNodes.length > 0)) page?.opened?.('panels') // prettier-ignore
      })
      watch.observe(places.right, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
      return () => {
        watch.disconnect()
        if (page === to) page = null
        void stopAll()
      }
    },
    /** The application's layers, top first, and the key of the chosen one. Call it whenever any of that changed. */
    share(layers: readonly SharedLayer[], chosen: string | null = null) {
      offers = layers
      active = chosen
      if (qgis) void share()
    },
    /** Reads a plugin's zip, lists it and keeps it in this browser. It doesn't start by itself. */
    async add(zip: Blob): Promise<PluginFacts> {
      const { readPluginZip } = await import('./plugin-zip.js')
      const { facts } = await readPluginZip(zip)
      if (state.plugins.some((p) => p.facts.id === facts.id && p.status !== 'stopped')) await stop(facts.id)
      zips.set(facts.id, zip)
      added.delete(facts.id)
      void kept.keep(facts.id, zip)
      set({ plugins: [...state.plugins.filter((p) => p.facts.id !== facts.id), { facts, status: 'stopped' }] })
      return facts
    },
    async start(id: string) {
      const zip = zips.get(id)
      const plugin = state.plugins.find((p) => p.facts.id === id)
      if (!zip || !plugin || plugin.status !== 'stopped') return
      set({ problem: null })
      mark(id, 'starting')
      try {
        qgis ??= begin()
        const mine = qgis
        mine.catch(() => qgis === mine && (qgis = null))
        const running = await mine
        set({ busy: 'Sharing the project’s layers…' })
        await share()
        set({ busy: `Starting ${plugin.facts.name}…` })
        if (!added.has(id)) {
          await running.addPlugin(zip)
          added.add(id)
        }
        const started = await running.startPlugin(id)
        mark(id, started ? 'running' : 'stopped')
        if (started) page?.opened?.('tools')
        else if (!state.problem) showProblem(`${plugin.facts.name} did not start.`)
      } catch (error) {
        mark(id, 'stopped')
        showProblem(error)
      } finally {
        set({ busy: '' })
      }
    },
    stop,
    stopAll,
    /** Stops a plugin and forgets it. */
    async remove(id: string) {
      if (state.plugins.find((p) => p.facts.id === id)?.status === 'running') await stop(id)
      zips.delete(id)
      void kept.forget(id)
      set({ plugins: state.plugins.filter((p) => p.facts.id !== id) })
    },
    showProblem,
    closeProblem: () => set({ problem: null }),
    activate,
    /** Shows or hides a layer that a plugin made. */
    showMade: async (id: string, visible: boolean) => (await qgis)?.showLayer(id, visible),
    removeMade: async (id: string) => (await qgis)?.removeLayer(id),
    /** What a layer that a plugin made holds now, in its own coordinates or those of `crs`, such as `EPSG:4326`. */
    readMade: async (id: string, crs?: string): Promise<LayerRows | null> => (await (await qgis)?.readLayer(id, crs)) ?? null, // prettier-ignore
  }
}
export type QgisPlugins = ReturnType<typeof createQgisPlugins>
