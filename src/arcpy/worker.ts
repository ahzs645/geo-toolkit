/** What runs in the application's worker: scripts work away from the page, so it stays usable and a run can be stopped. */
import { wheelsFor } from './packages.js'
import type { PointColumns } from '../point-clouds/cloud.js'
import type { Packed } from './shapes.js'

export type Ask = {
  python: Record<string, string>
  /** What messages call the application. */
  app?: string
  sources: string[]
  job: string
  /** The shapes of its layers; in the job each is its number. */
  shapes?: Packed
  /** The points of its LAS datasets; in the job each is its place in this list. */
  clouds?: PointColumns[]
  /** Whether it needs what works on rasters. */
  grids: boolean
}
export type Told =
  | { kind: 'step' | 'progress'; text: string }
  | { kind: 'message'; level: 0 | 1 | 2; text: string }
  | { kind: 'done'; result: string; shapes?: Packed; clouds?: Partial<PointColumns>[] }
  | { kind: 'failed'; text: string }
type Quiet = { messageCallback: () => void }
/** The part of Pyodide this uses. */
export type ToolPyodide = {
  FS: { mkdirTree(path: string): void; writeFile(path: string, text: string): void }
  loadPackage(names: string[], options: Quiet): Promise<unknown>
  loadPackagesFromImports(source: string, options: Quiet): Promise<unknown>
  runPython(source: string): unknown
  pyimport(name: string): {
    start(
      job: string,
      tell: (level: number, text: string) => void,
      shapes?: [Float64Array, Uint8Array],
      clouds?: PointColumns[],
    ): string
    /** Where each shape of the outcome ends, and their bytes, after a job whose shapes came beside it. */
    packed(): { toJs(): [Uint8Array, Uint8Array]; destroy(): void }
    /** The columns of the outcome's LAS datasets. */
    clouds(): { toJs(options: { dict_converter: typeof Object.fromEntries }): Partial<PointColumns>[]; destroy(): void }
    destroy(): void
  }
}
export type ServeOptions = {
  /** Loads Pyodide 314 or later, with its packages. Called once, at the first run. */
  pyodide: () => Promise<unknown>
  /**
   * Where the packages of `/arcpy/vite` are served, ending in "/". Without it a script that imports openpyxl or
   * XlsxWriter stops at the import.
   */
  wheels?: string
}
/** Writes the stand-in where Python finds it, and returns its runner's place. */
export function installTools(py: ToolPyodide, python: Record<string, string>, app?: string) {
  const files = app ? { ...python, 'arcpy/app.py': 'APP = ' + JSON.stringify(app) + '\n' } : python
  for (const [path, text] of Object.entries(files)) {
    const at = '/arcpy-tools/' + path
    py.FS.mkdirTree(at.slice(0, at.lastIndexOf('/')))
    py.FS.writeFile(at, text)
  }
  py.FS.mkdirTree('/work')
  py.runPython("import os, sys\nsys.path.insert(0, '/arcpy-tools')\nos.chdir('/work')\nimport run")
}
/** The shapes of the outcome of the last job, which `start` was given shapes with. */
export function shapesOf(run: ReturnType<ToolPyodide['pyimport']>): Packed {
  const packed = run.packed()
  const [ends, bytes] = packed.toJs()
  packed.destroy()
  return { ends: new Float64Array(ends.slice().buffer), bytes }
}
/** The columns of the LAS datasets in the outcome of the last job. */
export function cloudsOf(run: ReturnType<ToolPyodide['pyimport']>): Partial<PointColumns>[] {
  const all = run.clouds()
  const out = all.toJs({ dict_converter: Object.fromEntries })
  all.destroy()
  return out
}
/** Answers the runner of `createToolRunner`. Call it once, as the worker starts. */
export function serveTools({ pyodide, wheels }: ServeOptions) {
  const scope = self as unknown as {
    onmessage: ((event: MessageEvent<Ask>) => void) | null
    postMessage(told: Told, transfer?: Transferable[]): void
  }
  const tell = (told: Told) => scope.postMessage(told)
  const quiet = { messageCallback: () => {} }
  const fetched = new Set<string>()
  let starting: Promise<ToolPyodide> | undefined
  async function start({ python, app }: Ask) {
    tell({ kind: 'step', text: 'Starting Python…' })
    const py = (await pyodide()) as ToolPyodide
    tell({ kind: 'step', text: 'Fetching the geometry library…' })
    await py.loadPackage(['shapely', 'pyproj'], quiet)
    installTools(py, python, app)
    return py
  }
  async function answer(ask: Ask) {
    const py = await (starting ??= start(ask))
    if (ask.grids && !fetched.has('rasterio')) {
      tell({ kind: 'step', text: 'Fetching the libraries for rasters…' })
      await py.loadPackage(['scipy', 'rasterio'], quiet)
      fetched.add('rasterio')
    }
    // Packages such as pandas come only when the script imports them.
    for (const source of ask.sources) {
      await py.loadPackagesFromImports(source, quiet)
      const { files, more } = wheelsFor(source)
      const missing = [...more, ...(wheels ? files.map((file) => wheels + file) : [])].filter((n) => !fetched.has(n))
      if (missing.length) await py.loadPackage(missing, quiet)
      missing.forEach((name) => fetched.add(name))
    }
    tell({ kind: 'step', text: 'Running…' })
    const run = py.pyimport('run')
    const heard = (level: number, text: string) =>
      tell(level < 0 ? { kind: 'progress', text } : { kind: 'message', level: level as 0 | 1 | 2, text })
    if (!ask.shapes) {
      const result = run.start(ask.job, heard)
      run.destroy()
      return tell({ kind: 'done', result })
    }
    const result = run.start(ask.job, heard, [ask.shapes.ends, ask.shapes.bytes], ask.clouds ?? [])
    const shapes = shapesOf(run)
    const clouds = cloudsOf(run)
    run.destroy()
    const buffers = clouds.flatMap((columns) => Object.values(columns).map((column) => column.buffer))
    scope.postMessage({ kind: 'done', result, shapes, clouds }, [
      shapes.ends.buffer,
      shapes.bytes.buffer,
      ...new Set(buffers),
    ])
  }
  scope.onmessage = ({ data }) =>
    void answer(data).catch((error) =>
      tell({ kind: 'failed', text: error instanceof Error ? error.message : String(error) }),
    )
}
