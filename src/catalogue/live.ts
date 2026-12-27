/**
 * Reads a layer of an ArcGIS service or a WFS as a map looks at it, and keeps nothing of it but what is in this page's memory.
 *
 * A small layer is read whole, once, with every corner. A larger one is read in the squares of the usual web map
 * grid that a view touches, with the corners that can be told apart at that zoom. What is drawn stays until what
 * replaces it is here: nothing goes because the map moved. DOM-free; the map's side only calls `look`.
 */
import type { Feature, Geometry } from 'geojson'
import { isAbort } from '../credentials/index.js'
import { ALBERS, type Box, type LayerEpsg } from './boxes.js'
import { loadLayer, measureLayer, type LayerAbout } from './layers.js'
import type { LayerSource, WfsVersion } from './records.js'
import type { RequestOptions } from './request.js'
import { thinned } from './thin.js'

/** What a map shows of the world, in degrees, at a zoom of 512-pixel tiles. */
export type LiveView = { box: Box; zoom: number }
export type LiveState = {
  features: Feature<Geometry>[]
  /** Rows without shapes, for a table. */
  rows: Record<string, unknown>[]
  /** These are all the layer's features, with every corner of their shapes: they can be measured and worked with. */
  whole: boolean
  /** How many the service counts. Null if it does not say. */
  count: number | null
  /** Something in view is on its way. */
  reading: boolean
  /** The view holds more than was read of it. */
  cut: boolean
  /** Why something in view is not here. It is tried again after a while. */
  problem?: Error
  /** When the service last answered, in milliseconds. */
  readAt?: number
  /** The query these are the answer to. It lags behind `ask` until the service has answered. */
  where?: string
  /** The only fields that all of these are sure to have, where not all were asked for. */
  fields?: readonly string[]
}
export type LiveOptions = Pick<RequestOptions, 'access' | 'timeoutMs'> & {
  /** The address of one layer or table, or of a WFS. */
  url: string
  /** The layer's name in a WFS, and the version of the standard to ask it in where that is not the newest. */
  typeName?: string
  version?: WfsVersion
  /** Its name among the collections of an OGC API. */
  collection?: string
  about: LayerAbout
  /** Points 0, lines 1, polygons 2; null for a table. */
  dimension: 0 | 1 | 2 | null
  /** The field that tells features apart. Without one a layer can't be read in parts. */
  key: string | null
  /** The system its features come in. */
  epsg: LayerEpsg
  where?: string
  /**
   * The fields that are of use now, as `need` says later: of a layer read in squares only these are read, with the one
   * that tells features apart. All when left out.
   */
  fields?: readonly string[]
  /** How many fields the layer has. */
  width?: number
  /** How many meet `where`, where that is known already. */
  count?: number | null
  /** Around all of it, in degrees. With it a WFS isn't asked for squares that must hold far too many features. */
  extent?: Box
  limits?: Partial<LiveLimits>
  /** Called some times a second at most while features arrive. */
  onChange(state: LiveState): void
}
export type LiveLimits = {
  /** A layer of points, or of lines and areas, with no more features than this is read whole. */
  wholePoints: number
  wholeShapes: number
  /** So is a table, up to this many rows. */
  wholeRows: number
  /** But not one whose shapes have more corners than this together. */
  wholeCorners: number
  /**
   * The most points, and the most lines or areas, that are read of one square of the grid. A square with more is read in
   * four parts, where that is all it takes.
   */
  squarePoints: number
  squareShapes: number
  /** But not more than have this many values in their fields together. */
  squareValues: number
  /** The lines or areas of a square with more corners than this lose those that can't be told apart. */
  squareCorners: number
  /** A square of a WFS is not even counted where it should hold this many times more than is read of one. */
  hopeless: number
  /** What is kept of squares that no map shows any more: their number, and that of all features. */
  squares: number
  features: number
}
export const LIVE_LIMITS: LiveLimits = { wholePoints: 5000, wholeShapes: 2000, wholeRows: 20_000, wholeCorners: 200_000, squarePoints: 12_000, squareShapes: 8000, squareValues: 1_200_000, squareCorners: 100_000, hopeless: 20, squares: 80, features: 60_000 } // prettier-ignore

/** The squares at which every corner is read: they serve every closer zoom too. */
const CLOSEST = 15
/** A square is this many levels larger than the usual tile of its zoom, so that a view takes a handful of requests. */
const LARGER = 1
/** A square with up to this many times more than is read of one is read in its four parts. */
const PARTED = 3.5
/** Rows in one answer, where the service gives as many. */
const PAGE = 2000
/** Between two changes that are told, while features arrive. */
const GATHER_MS = 120
const AGAIN_MS = 20_000
/** Requests of all live layers to one site at a time. */
const AT_ONCE = 6

type Turns = { free: number; waiting: (() => void)[] }
const sites = new Map<string, Turns>()
/** Waits for one of a site's turns; a request that is no longer wanted gives up its place. */
async function inTurn<T>(url: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const { origin } = new URL(url)
  if (!sites.has(origin)) sites.set(origin, { free: AT_ONCE, waiting: [] })
  const turns = sites.get(origin)!
  if (turns.free > 0) turns.free--
  else
    await new Promise<void>((resolve, reject) => {
      const go = () => (signal.removeEventListener('abort', stop), resolve())
      const stop = () => {
        turns.waiting = turns.waiting.filter((one) => one !== go)
        reject(signal.reason as Error)
      }
      turns.waiting.push(go)
      signal.addEventListener('abort', stop, { once: true })
    })
  try {
    signal.throwIfAborted()
    return await work()
  } finally {
    const next = turns.waiting.shift()
    if (next) next()
    else turns.free++
  }
}

type Square = { level: number; x: number; y: number }
const nameOf = ({ level, x, y }: Square) => `${level}/${x}/${y}`
const lngAt = (x: number, level: number) => (x / 2 ** level) * 360 - 180
const latAt = (y: number, level: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** level))) * 180) / Math.PI
const rowAt = (lat: number, level: number) => {
  const sin = Math.sin((Math.min(85.05, Math.max(-85.05, lat)) * Math.PI) / 180)
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** level
}
export const boxOfSquare = ({ level, x, y }: Square): Box => [lngAt(x, level), latAt(y + 1, level), lngAt(x + 1, level), latAt(y, level)] // prettier-ignore
/** The squares of the grid that a view touches, those nearest its middle first. */
export function squaresOf({ box: [west, south, east, north], zoom }: LiveView, epsg: LayerEpsg = 4326): Square[] {
  if (![west, south, east, north, zoom].every(Number.isFinite) || west > east || south > north) return []
  const level = Math.min(CLOSEST, Math.max(0, Math.floor(zoom) - LARGER))
  const n = 2 ** level
  const [x0, x1] = [((west + 180) / 360) * n, ((Math.min(east, west + 360) + 180) / 360) * n]
  const [y0, y1] = [rowAt(north, level), rowAt(south, level)]
  const found = new Map<string, Square & { away: number }>()
  for (let x = Math.floor(x0); x < Math.max(x1, Math.floor(x0) + 1); x++)
    for (let y = Math.floor(y0); y < Math.max(y1, Math.floor(y0) + 1); y++) {
      if (y < 0 || y >= n || found.size >= 100) continue
      const square = {
        level,
        x: ((x % n) + n) % n,
        y,
        away: Math.hypot(x + 0.5 - (x0 + x1) / 2, y + 0.5 - (y0 + y1) / 2),
      }
      if (epsg === 3005 && !within(boxOfSquare(square), ALBERS)) continue
      if (!found.has(nameOf(square))) found.set(nameOf(square), square)
    }
  return [...found.values()].sort((a, b) => a.away - b.away).map(({ level, x, y }) => ({ level, x, y }))
}
const within = (a: Box, b: Box): Box | undefined => {
  const both: Box = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
  return both[0] < both[2] && both[1] < both[3] ? both : undefined
}
/** Whether two squares, of any levels, have ground in common. */
function meet(a: Square, b: Square): boolean {
  if (a.level > b.level) return meet(b, a)
  const by = 2 ** (b.level - a.level)
  return Math.floor(b.x / by) === a.x && Math.floor(b.y / by) === a.y
}
const partsOf = ({ level, x, y }: Square): Square[] => [0, 1, 2, 3].map((i) => ({ level: level + 1, x: 2 * x + (i % 2), y: 2 * y + (i >> 1) })) // prettier-ignore
const cornersOf = (features: readonly Feature<Geometry>[]) => {
  const count = (c: unknown): number => (!Array.isArray(c) || typeof c[0] === 'number' ? 1 : c.reduce((n: number, one) => n + count(one), 0)) // prettier-ignore
  return features.reduce((n, { geometry }) => n + ('coordinates' in geometry ? count(geometry.coordinates) : 0), 0)
}
/** The width of a screen's dot at the closest zoom a square is used for, in the units of its system. */
const dotOf = (level: number, epsg: LayerEpsg) => (level >= CLOSEST ? undefined : (epsg === 4326 ? 360 : 22_000_000) / (512 * 2 ** (level + 1 + LARGER))) // prettier-ignore

type Held = Square & {
  features: Feature<Geometry>[]
  cut: boolean
  /** It has too many to read any of them: the first few thousand would be a strip or a corner that means nothing. Or only for a part of a square. */
  full?: boolean | 'part'
  /** It is read in its four parts instead. */
  parted?: true
  /** The fields that were asked for, where not all were, and whether corners were left out for its zoom. */
  fields?: readonly string[]
  thin?: boolean
  where?: string
  /** What it was asked at: `refresh` and another query make it out of date, but it is drawn until then. */
  at: number
  used: number
}

export type LiveLayer = {
  /** Says what one map shows, or with null that it no longer shows the layer. A table is looked at with any view. */
  look(who: string, view: LiveView | null): void
  /** Another query. What there is stays until the service has answered. */
  ask(where: string | undefined): void
  /** Other fields are of use now, or all. What there is stays until those that lack them have been read again. */
  need(fields: readonly string[] | undefined): void
  /** Reads again what the maps show. */
  refresh(): void
  state(): LiveState
  dispose(): void
}

export function createLiveLayer(options: LiveOptions): LiveLayer {
  const { url, typeName, version, collection, about, dimension, key, epsg, onChange, access, timeoutMs, extent } =
    options
  const limits = { ...LIVE_LIMITS, ...options.limits }
  const arcgis = typeName === undefined && collection === undefined
  // Others than ArcGIS send every corner whatever the zoom: reading what is here again would bring nothing new.
  const alike = dimension === 0 || !arcgis
  // Without a field that tells its features apart a layer can't be read in parts, so more of it is read whole.
  const mostWhole =
    dimension === null || (!arcgis && !key) ? limits.wholeRows : dimension ? limits.wholeShapes : limits.wholePoints
  const views = new Map<string, LiveView>()
  const held = new Map<string, Held>()
  const asked = new Map<string, AbortController>()
  const failed = new Map<string, { at: number; error: Error }>()
  let where = options.where?.trim() || undefined
  let fields = options.fields
  let count = options.count ?? null
  let counted = options.count !== undefined
  /** Read whole, in squares, or not known yet. */
  let way: 'whole' | 'squares' | undefined
  let all:
    | { features: Feature<Geometry>[]; rows: Record<string, unknown>[]; cut: boolean; at: number; where?: string }
    | undefined
  let drawn: Held[] = []
  let at = 1
  let clock = 0
  let readAt: number | undefined
  let telling: ReturnType<typeof setTimeout> | undefined
  let again: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  let now: LiveState = { features: [], rows: [], whole: false, count, reading: false, cut: false }
  /** Told apart by what they were made of, so that nothing is told twice. */
  let told = ''

  /** Whether what was read has the fields that are of use now, to the query of now. */
  const covers = (has?: readonly string[]) => !has || (!!fields && fields.every((field) => has.includes(field)))
  const fresh = (one: Held | undefined): one is Held => one?.at === at && covers(one.fields)
  /** The squares that the maps show. In place of one that is read in parts, its parts. */
  const wanted = (whole = false) => {
    const squares = new Map<string, Square>()
    for (const view of views.values())
      for (const square of squaresOf(view, epsg)) {
        const parted = !whole && held.get(nameOf(square))
        if (!parted || !parted.parted || parted.at !== at) squares.set(nameOf(square), square)
        else for (const part of partsOf(square)) if (within(boxOfSquare(part), view.box) && (epsg !== 3005 || within(boxOfSquare(part), ALBERS))) squares.set(nameOf(part), part) // prettier-ignore
      }
    return [...squares.values()]
  }
  /** What answers for a square: itself, or for shapes that are the same at every zoom a larger one with all of it. */
  function answer(square: Square): Held | undefined {
    const same = held.get(nameOf(square))
    if (fresh(same) || !alike) return same
    for (const one of held.values()) if (fresh(one) && !one.cut && !one.parted && !one.thin && one.level < square.level && meet(one, square)) return one // prettier-ignore
    return same
  }
  function work() {
    if (way !== 'squares' && all) return { ...all, fields: undefined, whole: !all.cut, of: `all ${all.at}` }
    const here = way === 'squares' ? wanted() : []
    const used = new Set<Held>()
    const open: Square[] = []
    for (const square of here) {
      const one = answer(square)
      if (one && !one.parted) used.add(Object.assign(one, { used: ++clock }))
      else open.push(square)
    }
    const cut = [...used].some((one) => one.cut)
    // What was drawn stays where its successor is not here yet, and around the view where it is no burden.
    if (here.length) for (const one of drawn) if (open.some((square) => meet(one, square))) used.add(one)
    // Under a square with too many to read, the parts of it that were read from closer by stay.
    const full = here.filter((square) => answer(square)?.full)
    if (full.length) for (const one of held.values()) if (one.at === at && full.some((square) => one.level > square.level && meet(one, square))) used.add(one) // prettier-ignore
    const levels = new Set(here.map((s) => s.level))
    for (const one of held.values()) if (levels.has(one.level) && one.at === at && !one.parted) used.add(one)
    if (here.length) drawn = [...used].sort((a, b) => b.level - a.level || b.at - a.at)
    const newest = drawn.reduce<Held | undefined>((a, b) => (a && a.at >= b.at ? a : b), undefined)
    const features = new Map<string | number, Feature<Geometry>>()
    for (const one of drawn) for (const f of one.features) if (!features.has(f.id!)) features.set(f.id!, f)
    const lacking = drawn.filter((one) => one.fields).map((one) => one.fields!)
    const sure = lacking.length ? lacking.reduce((a, b) => (a === b ? a : a.filter((field) => b.includes(field)))) : undefined // prettier-ignore
    return { features: [...features.values()], rows: [], whole: false, cut, where: newest?.where, fields: sure, of: drawn.map((o) => `${nameOf(o)}@${o.at}${o.fields ? '.' + o.fields.length : ''}`).join() } // prettier-ignore
  }
  function tell() {
    clearTimeout(telling)
    telling = undefined
    if (disposed) return
    const { of, features, rows, whole, cut, where: answered, fields: sure } = work()
    const what = {
      features,
      rows,
      whole,
      cut,
      ...(answered ? { where: answered } : {}),
      ...(sure ? { fields: sure } : {}),
    }
    const problem = [...failed.values()].at(-1)?.error
    const reading = asked.size > 0
    const key = JSON.stringify([of, cut, count, reading, problem?.message, readAt])
    if (key === told) return
    // The same features stay the same list, for whoever remembers what they worked out from it.
    const same = told && JSON.parse(told)[0] === of
    told = key
    now = { ...what, ...(same ? { features: now.features, rows: now.rows } : {}), count, reading, ...(problem ? { problem } : {}), ...(readAt ? { readAt } : {}) } // prettier-ignore
    onChange(now)
  }
  const soon = () => void (telling ??= setTimeout(tell, GATHER_MS))

  /** One request, by the name of what it is for. */
  function read(name: string, job: (signal: AbortSignal) => Promise<void>) {
    const stop = new AbortController()
    asked.set(name, stop)
    void inTurn(url, stop.signal, () => job(stop.signal))
      .then(
        () => {
          if (asked.get(name) !== stop) return
          failed.delete(name)
          readAt = Date.now()
        },
        (error: unknown) => {
          if (stop.signal.aborted || isAbort(error)) return
          failed.set(name, { at: Date.now(), error: error instanceof Error ? error : Error(String(error)) })
          again ??= setTimeout(() => ((again = undefined), failed.forEach((f) => (f.at = 0)), go()), AGAIN_MS)
        },
      )
      .finally(() => {
        if (asked.get(name) !== stop || disposed) return
        asked.delete(name)
        go()
        soon()
      })
  }
  const waits = (name: string) => asked.has(name) || Date.now() - (failed.get(name)?.at ?? -Infinity) < AGAIN_MS
  const same = { epsg, about, access, timeoutMs }
  const source: LayerSource =
    typeName !== undefined
      ? { kind: 'wfs', url, typeName, ...(version && { version }) }
      : collection !== undefined
        ? { kind: 'ogcapi', url, collection }
        : { kind: 'arcgis', url }
  /** The most to read of one square: fewer where each brings a long row. */
  const mostOf = () =>
    Math.min(dimension ? limits.squareShapes : limits.squarePoints, Math.ceil(limits.squareValues / Math.max(1, fields?.length ?? options.width ?? 1))) // prettier-ignore
  /** Whether a WFS must have far more in a square than is read of one, by how much of the layer's ground it covers. */
  function hopeless(square: Square) {
    if (arcgis || !extent || !count) return false
    const both = within(boxOfSquare(square), extent)
    const area = ([west, south, east, north]: Box) => (east - west) * (north - south)
    return !!both && (count * area(both)) / area(extent) > mostOf() * limits.hopeless
  }

  /** Asks for whatever the views need that is neither here nor on its way. */
  function go() {
    if (disposed || !views.size) return
    if (!counted) {
      if (!waits('count')) {
        const query = where
        read('count', async (signal) => {
          const measured = await measureLayer(source, { ...same, where: query, around: false, signal })
          if (query === where) [count, counted] = [measured.count, true]
        })
      }
      return soon()
    }
    if (way === undefined) way = !key || dimension === null || (count !== null && count <= mostWhole) ? 'whole' : 'squares' // prettier-ignore
    if (way === 'squares' && all) {
      drawn = [{ level: 0, x: 0, y: 0, features: all.features, cut: all.cut, at: all.at, where: all.where, used: 0 }]
      all = undefined
    }
    if (way === 'whole') {
      if (all?.at === at || waits('all')) return
      const mine = at
      read('all', async (signal) => {
        const answer = await loadLayer(source, { ...same, where, rows: dimension === null, maxFeatures: mostWhole, pageSize: PAGE, ...(arcgis ? { maxPoints: limits.wholeCorners } : {}), signal }) // prettier-ignore
        if (answer.truncated && key && dimension !== null) {
          // Too much to hold at full detail. It is read as it is looked at instead, and this shows until then.
          all = { features: answer.features.features, rows: [], cut: true, at: mine, where }
          way = 'squares'
          return
        }
        const features = answer.features.features
        all = { features, rows: answer.rows?.length ? answer.rows : dimension === null ? features.map((f) => f.properties ?? {}) : [], cut: answer.truncated, at: mine, where } // prettier-ignore
        drawn = []
        held.clear()
        count = answer.matched ?? count
      })
      return soon()
    }
    const wholes = new Set(wanted(true).map(nameOf))
    // One that had too many as a part of a larger one can be read in parts once it is looked at for itself.
    for (const name of wholes) if (held.get(name)?.full === 'part') held.delete(name)
    const need = wanted().filter((square) => !fresh(answer(square)))
    const names = new Set(need.map(nameOf))
    for (const [name, stop] of asked)
      if (!names.has(name)) {
        stop.abort()
        asked.delete(name)
      }
    for (const name of failed.keys()) if (!names.has(name)) failed.delete(name)
    for (const square of need) {
      const name = nameOf(square)
      if (waits(name)) continue
      if (hopeless(square)) {
        held.set(name, { ...square, features: [], cut: true, full: true, at, where, used: ++clock })
        continue
      }
      const mine = at
      const asks = fields
      const most = mostOf()
      const part = wholes.has(name) ? undefined : true
      read(name, async (signal) => {
        const box = epsg === 3005 ? within(boxOfSquare(square), ALBERS)! : boxOfSquare(square)
        // A count takes a moment, and thousands of whole shapes many seconds.
        if (!arcgis && (count === null || count > most)) {
          const here = await measureLayer(source, { ...same, where, box, boxEpsg: 4326, around: false, signal })
          if (here.count !== null && here.count > most) {
            // A part of a square is not parted again: the view would hold too many.
            if (!part && here.count <= most * PARTED && square.level < CLOSEST) {
              held.set(name, { ...square, features: [], cut: false, parted: true, at: mine, where, used: ++clock })
              return
            }
            held.set(name, { ...square, features: [], cut: true, full: part ? 'part' : true, at: mine, where, used: ++clock }) // prettier-ignore
            return
          }
        }
        const detail = dimension ? dotOf(square.level, epsg) : undefined
        const answer = await loadLayer(source, { ...same, where, box, boxEpsg: 4326, maxFeatures: most, firstOnly: true, pageSize: arcgis ? PAGE : most, ...(asks ? { fields: asks } : {}), ...(detail && arcgis ? { detail } : {}), signal }) // prettier-ignore
        const got = answer.features.features
        const thin = !arcgis && !!detail && cornersOf(got) > limits.squareCorners
        held.set(name, {
          ...square,
          features: thin ? got.map((f) => ({ ...f, geometry: thinned(f.geometry, detail / 2) })) : got,
          ...(thin ? { thin } : {}),
          ...(asks ? { fields: asks } : {}),
          cut: answer.truncated,
          at: mine,
          where,
          used: ++clock,
        })
        tidy()
      })
    }
    soon()
  }
  /** Lets go of squares that no map shows, those longest out of sight first. */
  function tidy() {
    const here = wanted()
    const open = here.filter((square) => !answer(square))
    const keep = new Set([
      ...here.flatMap((square) => answer(square) ?? []),
      ...drawn.filter((one) => open.some((square) => meet(one, square))),
    ])
    let features = [...held.values()].reduce((sum, one) => sum + one.features.length, 0)
    const parted = new Set(wanted(true).map(nameOf))
    for (const one of [...held.values()].sort((a, b) => a.used - b.used)) {
      if (held.size <= limits.squares && features <= limits.features) return
      if (keep.has(one) || (one.parted && parted.has(nameOf(one)))) continue
      held.delete(nameOf(one))
      features -= one.features.length
    }
  }
  function stale() {
    at++
    for (const stop of asked.values()) stop.abort()
    asked.clear()
    failed.clear()
    // What is out of sight need not be read again.
    const seen = new Set(wanted().map(nameOf))
    for (const [name, one] of held) if (!seen.has(name) && !drawn.includes(one)) held.delete(name)
  }
  return {
    look(who, view) {
      if (view) views.set(who, view)
      else if (!views.delete(who)) return
      if (!views.size) {
        for (const [name, stop] of asked)
          if (name !== 'all' && name !== 'count') {
            stop.abort()
            asked.delete(name)
          }
        return soon()
      }
      go()
      soon()
    },
    ask(next) {
      const asks = next?.trim() || undefined
      if (asks === where) return
      where = asks
      ;[counted, count] = [false, null]
      way = undefined
      stale()
      go()
    },
    need(next) {
      const before = fields
      fields = next
      if (before?.join() === next?.join()) return
      // One with too many for long rows may not have too many for short ones, nor the other way round.
      for (const [name, one] of held) if (one.full || one.parted) held.delete(name)
      go()
      soon()
    },
    refresh() {
      stale()
      counted = false
      go()
    },
    state: () => now,
    dispose() {
      disposed = true
      clearTimeout(telling)
      clearTimeout(again)
      for (const stop of asked.values()) stop.abort()
      asked.clear()
    },
  }
}
