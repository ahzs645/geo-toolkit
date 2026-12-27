import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boxOfSquare, createLiveLayer, squaresOf, type LiveOptions, type LiveState } from './index.js'

// A made-up service with points or squares on a grid; only the shapes of its answers follow the real ones.
type Made = { id: number; x: number; y: number; kind: string }
const grid = (n: number, step = 0.1): Made[] => Array.from({ length: n * n }, (_, i) => ({ id: i + 1, x: -125 + (i % n) * step, y: 50 + Math.floor(i / n) * step, kind: i % 2 ? 'odd' : 'even' })) // prettier-ignore
function service(rows: Made[], { area = false, most = 1000 } = {}) {
  const asked: URLSearchParams[] = []
  const made = { rows, asked, fail: false, hold: undefined as Promise<void> | undefined, busy: 0, busiest: 0 }
  const fetch = async (address: string, init?: RequestInit) => {
    const { searchParams: q } = new URL(address)
    asked.push(q)
    made.busiest = Math.max(made.busiest, ++made.busy)
    try {
      await made.hold
      init?.signal?.throwIfAborted()
      if (made.fail) return new Response(JSON.stringify({ error: { code: 500, message: 'Out of order' } }))
      const box = q.get('geometry')?.split(',').map(Number)
      const kind = /kind = '(\w+)'/.exec(q.get('where') ?? '')?.[1]
      const met = made.rows.filter(
        (r) =>
          (!kind || r.kind === kind) && (!box || (r.x >= box[0] && r.x <= box[2] && r.y >= box[1] && r.y <= box[3])),
      )
      if (q.get('returnCountOnly')) return new Response(JSON.stringify({ count: met.length }))
      const from = Number(q.get('resultOffset') ?? 0)
      const page = met.slice(from, from + Math.min(most, Number(q.get('resultRecordCount') ?? most)))
      const s = 0.02
      return new Response(JSON.stringify({
        spatialReference: { wkid: 4326 },
        exceededTransferLimit: from + page.length < met.length,
        features: page.map(({ x, y, id, kind }) => ({ attributes: { OBJECTID: id, kind }, geometry: area ? { rings: [[[x, y], [x, y + s], [x + s, y + s], [x + s, y], [x, y]]] } : { x, y } })),
      })) // prettier-ignore
    } finally {
      made.busy--
    }
  }
  const about = { type: 'Feature Layer', capabilities: 'Query', objectIdField: 'OBJECTID', maxRecordCount: most, supportsPagination: true, fields: [{ name: 'OBJECTID', type: 'esriFieldTypeOID' }] } // prettier-ignore
  const states: LiveState[] = []
  const layer = (options: Partial<LiveOptions> = {}) =>
    createLiveLayer({ url: 'https://gis.example.org/arcgis/rest/services/Made/FeatureServer/0', about, dimension: area ? 2 : 0, key: 'OBJECTID', epsg: 4326, access: { fetch }, onChange: (s) => states.push(s), ...options }) // prettier-ignore
  const queries = () => asked.filter((q) => !q.get('returnCountOnly'))
  return { made, layer, states, queries }
}
const view = (west: number, south: number, wide: number, zoom: number) => ({ box: [west, south, west + wide, south + wide] as [number, number, number, number], zoom }) // prettier-ignore
const ids = (s: LiveState) => s.features.map((f) => Number(f.id)).sort((a, b) => a - b)
const settle = () => vi.advanceTimersByTimeAsync(400)

describe('live layers', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('knows the squares a view touches, over the 180th meridian too', () => {
    expect(squaresOf(view(-125, 50, 0.01, 7.9))).toHaveLength(1)
    expect(squaresOf({ box: [170, -10, 190, 10], zoom: 4 }).map((s) => s.x)).toEqual(expect.arrayContaining([7, 0]))
    expect(squaresOf(view(-125, 50, 0.001, 21))[0].level).toBe(15)
    expect(squaresOf({ box: [-180, -80, 180, 80], zoom: 0 })).toEqual([{ level: 0, x: 0, y: 0 }])
    // Where BC Albers has no place for it.
    expect(squaresOf(view(10, 50, 1, 8), 3005)).toEqual([])
    const [square] = squaresOf(view(-125, 50, 0.01, 9))
    const [west, south, east, north] = boxOfSquare(square)
    expect(west <= -125 && east > -125 && south <= 50 && north > 50).toBe(true)
  })
  it('reads a small layer whole, once, with every corner', async () => {
    const { layer, queries } = service(grid(10), { area: true })
    const live = layer()
    live.look('map', view(-125, 50, 0.3, 9))
    await settle()
    expect(live.state()).toMatchObject({ whole: true, count: 100, cut: false, reading: false })
    expect(live.state().features).toHaveLength(100)
    expect(queries().every((q) => !q.get('geometry') && !q.get('maxAllowableOffset'))).toBe(true)
    const before = queries().length
    live.look('map', view(-120, 55, 0.3, 9))
    await settle()
    expect(queries()).toHaveLength(before)
  })
  it('reads a large one where it is looked at, and asks nothing twice', async () => {
    const { layer, queries, states } = service(grid(60), { area: true })
    const live = layer()
    live.look('map', view(-124, 51, 0.5, 9))
    await settle()
    const first = ids(live.state())
    expect(live.state()).toMatchObject({ whole: false, count: 3600, reading: false })
    expect(first.length).toBeGreaterThan(20)
    expect(first.length).toBeLessThan(1000)
    expect(new Set(first).size).toBe(first.length)
    expect(queries().every((q) => q.get('geometry') && Number(q.get('maxAllowableOffset')) > 0)).toBe(true)
    const before = queries().length
    // Inside the same squares, and back again.
    live.look('map', view(-123.99, 51.01, 0.48, 9.5))
    await settle()
    expect(queries()).toHaveLength(before)
    live.look('map', view(-122, 53, 0.5, 9))
    await settle()
    const after = queries().length
    expect(after).toBeGreaterThan(before)
    live.look('map', view(-124, 51, 0.5, 9))
    await settle()
    expect(queries()).toHaveLength(after)
    expect(states.at(-1)!.features.length).toBeGreaterThan(first.length)
  })
  it('keeps what is drawn until what replaces it is here', async () => {
    const { made, layer, states } = service(grid(60), { area: true })
    const live = layer()
    live.look('map', view(-124, 51, 0.5, 9))
    await settle()
    const first = ids(live.state())
    const from = states.length
    let go = () => {}
    made.hold = new Promise((resolve) => (go = resolve))
    live.look('map', view(-123.9, 51.1, 0.2, 11))
    await settle()
    expect(live.state().reading).toBe(true)
    expect(ids(live.state())).toEqual(first)
    go()
    await settle()
    expect(live.state().reading).toBe(false)
    const inView = made.rows
      .filter((r) => r.x >= -123.9 && r.x <= -123.7 && r.y >= 51.1 && r.y <= 51.3)
      .map((r) => r.id)
    for (const state of states.slice(from)) for (const id of inView) expect(ids(state)).toContain(id)
    expect(live.state().features.length).toBeLessThan(first.length)
  })
  it('answers for points from a larger square that has them all', async () => {
    const { layer, queries } = service(grid(80))
    const live = layer()
    live.look('map', view(-124, 51, 0.5, 9))
    await settle()
    const before = queries().length
    live.look('map', view(-123.9, 51.1, 0.05, 13))
    await settle()
    expect(queries()).toHaveLength(before)
    expect(live.state().reading).toBe(false)
  })
  it('says when a view holds more than is read of it', async () => {
    const { layer } = service(grid(80, 0.01))
    const live = layer({ limits: { squarePoints: 500, squareShapes: 500 } })
    live.look('map', view(-125, 50, 0.8, 7))
    await settle()
    expect(live.state()).toMatchObject({ cut: true, whole: false, count: 6400 })
    live.look('map', view(-124.9, 50.1, 0.02, 13))
    await settle()
    expect(live.state().cut).toBe(false)
  })
  it('goes on in squares where the shapes of a small layer are too much together', async () => {
    const { layer, states } = service(grid(30), { area: true })
    const live = layer({ limits: { wholeCorners: 1000 } })
    live.look('map', view(-125, 50, 0.5, 9))
    await settle()
    expect(live.state()).toMatchObject({ whole: false, count: 900, reading: false, cut: false })
    const some = states.findIndex((s) => s.features.length > 0)
    expect(states.slice(some).every((s) => s.features.length > 0)).toBe(true)
  })
  it('asks another query, and keeps the old answer until the new one is here', async () => {
    const { layer, states, made } = service(grid(60), { area: true })
    const live = layer()
    live.look('map', view(-124, 51, 0.5, 9))
    await settle()
    const from = states.length
    live.ask("kind = 'odd'")
    await settle()
    expect(states.slice(from).every((s) => s.features.length > 0)).toBe(true)
    // It is small enough now to be read whole.
    expect(live.state()).toMatchObject({ whole: true, count: 1800, where: "kind = 'odd'" })
    expect(live.state().features.every((f) => f.properties!.kind === 'odd')).toBe(true)
    made.rows = made.rows.slice(0, 10)
    live.refresh()
    await settle()
    expect(live.state().features).toHaveLength(5)
  })
  it('says what went wrong, keeps what it has, and tries again', async () => {
    const { made, layer } = service(grid(60), { area: true })
    const live = layer()
    live.look('map', view(-124, 51, 0.5, 9))
    await settle()
    const first = live.state().features.length
    made.fail = true
    live.look('map', view(-122, 53, 0.5, 9))
    await settle()
    expect(live.state().problem?.message).toMatch(/Out of order/)
    expect(live.state().features).toHaveLength(first)
    made.fail = false
    await vi.advanceTimersByTimeAsync(21_000)
    expect(live.state().problem).toBeUndefined()
    expect(live.state().features.length).toBeGreaterThan(first)
  })
  it('stops what no map wants any more, and asks a site only so much at once', async () => {
    const { made, layer } = service(grid(60), { area: true })
    const lives = [layer(), layer(), layer()]
    for (const live of lives) live.look('map', view(-124.9, 50.1, 5, 9))
    await settle()
    expect(made.busiest).toBeLessThanOrEqual(6)
    let go = () => {}
    made.hold = new Promise((resolve) => (go = resolve))
    lives[0].look('map', view(-121, 54, 0.5, 11))
    await settle()
    expect(lives[0].state().reading).toBe(true)
    lives[0].look('map', null)
    await settle()
    expect(lives[0].state().reading).toBe(false)
    go()
    const asked = made.asked.length
    lives[0].look('map', null)
    await settle()
    expect(made.asked).toHaveLength(asked)
  })
  it('lets go of squares that were left long ago', async () => {
    const { layer, queries } = service(grid(60), { area: true })
    const live = layer({ limits: { squares: 6 } })
    for (const west of [-125, -124, -123, -122, -121]) {
      live.look('map', view(west, 51, 0.5, 9))
      await settle()
    }
    live.look('map', view(-119.5, 55, 0.5, 11))
    await settle()
    const before = queries().length
    live.look('map', view(-125, 51, 0.5, 9))
    await settle()
    expect(queries().length).toBeGreaterThan(before)
  })
  it('reads the rows of a table', async () => {
    const { layer } = service(grid(10))
    const live = layer({
      dimension: null,
      about: { type: 'Table', capabilities: 'Query', objectIdField: 'OBJECTID', fields: [] },
    })
    live.look('table', view(0, 0, 1, 1))
    await settle()
    expect(live.state().whole).toBe(true)
    expect(live.state().rows).toHaveLength(100)
  })
})
