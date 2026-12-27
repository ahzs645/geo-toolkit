import type { Sources, ToolModel } from './code.js'
import { packJob, unpackOutcome } from './shapes.js'
import type { Ask, Told } from './worker.js'
import type { PointCloud } from '../point-clouds/cloud.js'
import type { PointFilter } from '../point-clouds/filter.js'

export type JobLayer = {
  name: string
  epsg: number
  table?: boolean
  /** What it would hold, for a layer that may be empty. */
  shape?: 'Point' | 'Polyline' | 'Polygon'
  /** Its shapes have heights, as the third number of each position. Without it they are left out. */
  hasZ?: boolean
  fields: { name: string; type: string; length?: number; alias?: string }[]
  /** The places of the selected features. A tool reads only these when it is given the layer. */
  selected?: number[]
  features: { id?: string | number; geometry: unknown; properties: unknown }[]
}
/** What `run.py` is given. Layers are copies: a run never holds the project's own. */
export type Job = {
  files: Sources
  /** Files the person chose, by the value of the parameter that takes them, in base64. */
  uploads?: Record<string, string>
  /** Files that lie beside one of those, in a folder, or beside the geodatabase: by the value of that parameter, then by name. */
  beside?: Record<string, Record<string, string>>
  /** The environment settings of the project, by the names of `systemSettings`. Those of a tool or a step go before them. */
  environments?: Record<string, string>
  /** What the geodatabase with the layers is called, if not project.gdb. */
  workspace?: string
  main?: string
  tool?: string
  /** Code that checks the parameters first, among `files`. */
  validation?: string
  /** The names of the parameters whose value the person entered, for that code. Without it, all that have a value. */
  altered?: string[]
  /** The names of those that the code itself filled in before, which stay what they are when it starts again. */
  laid?: string[]
  /**
   * Only runs the validation code, as ArcGIS does at every change of a form, with the names of the parameters that
   * changed since the last time. The tool itself does not run, and `form` of the outcome says what the code made of it.
   */
  check?: string[]
  /** The coordinate system the layers are worked with in. */
  epsg: number
  /** The same as well known text, for a system without an EPSG number. It goes before `epsg`. */
  wkt?: string
  layers: JobLayer[]
  /** Tables of a database, by SCHEMA.TABLE, read before the run. A script finds them through any connection file, not among the layers. */
  tables?: JobLayer[]
  /** GeoTIFFs in base64, each in its own coordinate system. `file` is what the file was called, and
   * `table` its attribute table, where that has more than Value and Count. */
  rasters?: {
    name: string
    file?: string
    data: string
    table?: { fields: JobLayer['fields']; rows: object[] }
  }[]
  /**
   * LAS datasets, by the coordinate system's number or its text. A tool takes the points that `filter` lets through, and
   * is given a copy of them all, so they may stay in use here.
   */
  clouds?: {
    name: string
    epsg?: number
    wkt?: string
    /** Metres in one unit of height. */
    zMetres?: number
    filter?: PointFilter
    points: PointCloud
  }[]
  /** Whether it may work on rasters: then the packages for that are fetched too. */
  grids?: boolean
  params: {
    name: string
    /** What the form calls it, for messages about it. */
    label?: string
    /** A run with validation code stops if this is empty after that, unless the code switched it off. */
    required?: boolean
    type: string
    direction: 'Input' | 'Output'
    multiple?: boolean
    /** What the form lets choose from. */
    choices?: string[]
    value: string | string[] | string[][] | null
  }[]
  /** A tool to run by its name in arcpy ("analysis.SpatialJoin") with `params`, instead of a script. See `toolJob`. */
  call?: { tool: string; settings?: Record<string, string> }
  /** Lines typed at a prompt. Their names stay for the next lines of the same worker, and a value alone is shown. */
  lines?: string
  /** The run is meant for the project itself: `changes` says what to do with its layers. */
  live?: boolean
  model?: Omit<ToolModel, 'variables'> & {
    variables: (ToolModel['variables'][number] & { given?: boolean; direction?: string })[]
  }
}
export type Message = [level: 0 | 1 | 2, text: string]
export type Made = {
  name: string
  /** Given to a feature class or table when it was made: what a layer of it is called. */
  alias?: string
  /** Point, Multipoint, Polyline, Polygon, Raster or LAS; none for a table. */
  shape: string | null
  epsg: 3005 | 4326
  crs: string
  /** The system the shapes were made in, unless that is BC Albers: `features` are then in longitude and latitude. That of any raster. */
  wkt?: string
  /** Its shapes have heights. */
  hasZ?: true
  edited: boolean
  /** The geodatabase or folder it lies in. */
  place?: string
  /** Not among what the tool says are its results. */
  working?: true
  /** An alias is left out where it is the name. */
  fields: { name: string; type: string; length: number; alias?: string }[]
  features: {
    type: 'Feature'
    id: number
    geometry: import('geojson').Geometry | null
    properties: Record<string, unknown>
  }[]
  raster?: {
    width: number
    height: number
    cellX: number
    cellY: number
    low: number | null
    high: number | null
    whole: boolean
    /** A GeoTIFF, in base64. */ data: string
  }
  /** A LAS dataset: its points, or the name of the layer of the job that has the same ones. */
  cloud?: { points?: PointCloud; like?: string; filter?: PointFilter }
}
/** What a live run changed in a layer it was given. Rows are counted from 0, in the order of the job. */
export type Change = {
  layer: string
  deleted?: true
  /** The classes and flags of a LAS dataset, of all its points. */
  cloud?: Pick<PointCloud, 'classes' | 'flags'>
  /** All fields, when these or any value changed. */
  fields?: Made['fields']
  /** All rows that are left, in order. `from` is the place it had; a new row has none. A shape that is the same is left out. */
  rows?: { from?: number; properties: Record<string, unknown>; geometry?: import('geojson').Geometry | null }[]
  /** Set when the layer's coordinate system was changed. */
  crs?: string
  epsg?: 3005 | 4326
  wkt?: string
  /** The places of the selected rows, or null where nothing is selected any more. */
  selected?: number[] | null
  /** The joins it now has. `made` is a table the run made for one, which is in no layer of the job. */
  joins?: { field: string; table: string; tableField: string; keep: boolean; many: boolean; made?: Made }[]
}
/** What the validation code of a tool makes of its form. */
export type CheckedForm = {
  /** In the order of the job's `params`. `value` is set where the code changed it, "" where it emptied the box. */
  parameters: {
    name: string
    enabled: boolean
    value?: string
    choices?: string[]
    /** 1 is a warning, 2 an error, with which the tool does not run. */
    message?: string
    level?: 1 | 2
  }[]
  /** Why the code stopped before its end. */
  wrong?: string
}
export type Outcome = {
  ok: boolean
  /** After a check only. */
  form?: CheckedForm
  messages: Message[]
  calls: string[]
  missing: string[]
  outputs: Made[]
  /** Results of a tool run by name that are not data, such as a count. */
  values?: string[]
  /** After a live run. */
  changes?: Change[]
  /** After a model: what its variables became, by their ids. Names of data, or values as text; several after an iterator. */
  variables?: Record<string, string[]>
  /** Files it wrote, in base64. */ files: { name: string; data: string; working?: true }[]
}
export type Watch = { step: (text: string) => void; message: (level: 0 | 1 | 2, text: string) => void }

export type RunnerOptions = {
  /** Starts the application's worker, which calls `serveTools` from `/arcpy/worker`. */
  worker: () => Worker
  /** What messages call the application, such as "Atlas". */
  app?: string
}
/** The stand-in for arcpy, by path. It is fetched the first time it is asked for. */
let loading: Promise<Record<string, string>> | undefined
export const pythonFiles = () =>
  (loading ??= import('./python-files.mjs').then(
    (module) => module.default,
    (error) => {
      loading = undefined
      throw error
    },
  ))
/** Runs jobs one after another in one worker, which is kept between runs: Python takes a few seconds to start. */
export function createToolRunner({ worker: open, app }: RunnerOptions) {
  let warm: Worker | null = null
  /** Stopping it ends the worker, whatever the script is doing. */
  async function run(job: Job, signal: AbortSignal, watch: Watch): Promise<Outcome> {
    const stopped = () => new DOMException('Stopped.', 'AbortError')
    const python = await pythonFiles()
    if (signal.aborted) throw stopped()
    const worker = warm ?? open()
    warm = null
    return new Promise((resolve, reject) => {
      const end = (settle: () => void, keep = false) => {
        signal.removeEventListener('abort', stop)
        worker.onmessage = worker.onerror = null
        if (keep && !warm) warm = worker
        else worker.terminate()
        settle()
      }
      const stop = () => end(() => reject(stopped()))
      signal.addEventListener('abort', stop)
      worker.onerror = (event) => end(() => reject(Error(event.message || 'Python stopped unexpectedly.')))
      worker.onmessage = ({ data }: MessageEvent<Told>) => {
        if (data.kind === 'message') watch.message(data.level, data.text)
        else if (data.kind === 'done') end(() => resolve(unpackOutcome(data.result, data.shapes, data.clouds)), true)
        else if (data.kind === 'failed') end(() => reject(Error(data.text)))
        else watch.step(data.text)
      }
      // The tools of a model can need packages too.
      const sources = [...Object.values(job.files), ...(job.model ? [JSON.stringify(job.model)] : [])]
      const ask: Ask = { python, app, sources, ...packJob(job), grids: !!job.grids }
      worker.postMessage(ask, [ask.shapes!.bytes.buffer, ask.shapes!.ends.buffer] as Transferable[])
    })
  }
  return {
    run,
    /** Ends the worker that waits for the next run. */
    close() {
      warm?.terminate()
      warm = null
    },
  }
}
