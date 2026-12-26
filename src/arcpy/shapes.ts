import type { Geometry, Position } from 'geojson'
import { hasHeights } from '../editing/heights.js'
import { columnNames, type PointColumns } from '../point-clouds/cloud.js'
import type { Job, Outcome } from './engine.js'

/**
 * Shapes on their way to Python and back, as well-known binary one after the other: as text, a layer with a few
 * million corners takes longer to write and read than most tools take to run. In the JSON beside them each shape is
 * its number.
 */
export type Packed = { /** Where each ends. An empty one is no shape. */ ends: Float64Array; bytes: Uint8Array }

const KINDS = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection']
const single = { MultiPoint: 'Point', MultiLineString: 'LineString', MultiPolygon: 'Polygon' } as const

class Writer {
  view = new DataView(new ArrayBuffer(1 << 16))
  at = 0
  room(more: number) {
    if (this.at + more <= this.view.byteLength) return
    const next = new Uint8Array(Math.max(this.view.byteLength * 2, this.at + more))
    next.set(new Uint8Array(this.view.buffer, 0, this.at))
    this.view = new DataView(next.buffer)
  }
  count(n: number) {
    this.room(4)
    this.view.setUint32(this.at, n, true)
    this.at += 4
  }
  /** Whether the shape that is written has heights. A position of it without one gets 0. */
  high = false
  positions(all: Position[]) {
    this.room(all.length * (this.high ? 24 : 16))
    for (const p of all) {
      this.view.setFloat64(this.at, p[0], true)
      this.view.setFloat64(this.at + 8, p[1], true)
      this.at += 16
      if (!this.high) continue
      this.view.setFloat64(this.at, p[2] ?? (Number.isNaN(p[0]) ? NaN : 0), true)
      this.at += 8
    }
  }
  whole(g: Geometry) {
    this.high = hasHeights(g)
    this.shape(g)
  }
  shape(g: Geometry) {
    this.room(5)
    this.view.setUint8(this.at, 1)
    this.view.setUint32(this.at + 1, KINDS.indexOf(g.type) + 1 + (this.high ? 1000 : 0), true)
    this.at += 5
    switch (g.type) {
      case 'Point':
        return this.positions([g.coordinates.length ? g.coordinates : [NaN, NaN]])
      case 'LineString':
        this.count(g.coordinates.length)
        return this.positions(g.coordinates)
      case 'Polygon':
        this.count(g.coordinates.length)
        for (const ring of g.coordinates) {
          this.count(ring.length)
          this.positions(ring)
        }
        return
      case 'GeometryCollection':
        this.count(g.geometries.length)
        return g.geometries.forEach((one) => this.shape(one))
      default: {
        const type = single[g.type]
        this.count(g.coordinates.length)
        for (const coordinates of g.coordinates) this.shape({ type, coordinates } as Geometry)
      }
    }
  }
}

/** The job with a number for each shape of its layers and each of its LAS datasets, and the shapes and the points. */
export function packJob(job: Job): { job: string; shapes: Packed; clouds?: PointColumns[] } {
  const out = new Writer()
  const ends: number[] = []
  const numbered = (layers: Job['layers']) =>
    layers.map((layer) => ({
      ...layer,
      features: layer.features.map((f) => {
        if (!f.geometry) return f
        out.whole(f.geometry as Geometry)
        return { ...f, geometry: ends.push(out.at) - 1 }
      }),
    }))
  const text = JSON.stringify({
    ...job,
    layers: numbered(job.layers),
    ...(job.tables && { tables: numbered(job.tables) }),
    ...(job.clouds && {
      clouds: job.clouds.map(({ points, ...cloud }, columns) => {
        const about = Object.entries(points).filter(([name]) => !(columnNames as readonly string[]).includes(name))
        return { ...cloud, points: { ...Object.fromEntries(about), columns } }
      }),
    }),
  })
  const clouds = job.clouds?.map(({ points }) =>
    Object.fromEntries(columnNames.flatMap((name) => (points[name] ? [[name, points[name]]] : []))),
  ) as PointColumns[] | undefined
  const shapes = { ends: Float64Array.from(ends), bytes: new Uint8Array(out.view.buffer, 0, out.at) }
  return { job: text, shapes, ...(clouds && { clouds }) }
}

function reader({ ends, bytes }: Packed) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 0
  const count = () => view.getUint32((at += 4) - 4, true)
  /** Dimensions past the first two are the thousands of the kind: 1000 has heights, 2000 measures, 3000 both. */
  const position = (size: number): Position => {
    const p: Position = [view.getFloat64(at, true), view.getFloat64(at + 8, true)]
    // An overlay can leave a corner without one.
    if (size > 2) p.push(view.getFloat64(at + 16, true) || 0)
    at += size * 8
    return p
  }
  const list = <T>(read: () => T) => {
    const n = count()
    const all = new Array<T>(n)
    for (let i = 0; i < n; i++) all[i] = read()
    return all
  }
  const shape = (): Geometry => {
    at += 1
    const code = count()
    const size = [2, 3, 3, 4][Math.floor(code / 1000)]
    const type = KINDS[(code % 1000) - 1]
    const line = () => list(() => position(size))
    if (type === 'Point') {
      const p = position(size)
      return { type, coordinates: Number.isNaN(p[0]) ? [] : p }
    }
    if (type === 'LineString') return { type, coordinates: line() }
    if (type === 'Polygon') return { type, coordinates: list(line) }
    if (type === 'GeometryCollection') return { type, geometries: list(shape) }
    return { type, coordinates: list(() => (shape() as { coordinates: unknown }).coordinates) } as Geometry
  }
  return (n: number): Geometry => {
    at = n ? ends[n - 1] : 0
    return shape()
  }
}

/** The outcome with its shapes and points in their places. */
export function unpackOutcome(text: string, shapes?: Packed, clouds: Partial<PointColumns>[] = []): Outcome {
  const outcome = JSON.parse(text) as Outcome
  for (const { cloud } of outcome.outputs)
    if (cloud?.points) Object.assign(cloud.points, clouds[(cloud.points as unknown as { columns: number }).columns])
  for (const change of outcome.changes ?? [])
    if (change.cloud !== undefined) change.cloud = clouds[change.cloud as unknown as number] as typeof change.cloud
  if (!shapes) return outcome
  const read = reader(shapes)
  const fill = (rows: { geometry?: unknown }[]) => {
    for (const row of rows) if (typeof row.geometry === 'number') row.geometry = read(row.geometry)
  }
  for (const made of outcome.outputs) fill(made.features)
  for (const change of outcome.changes ?? []) {
    fill(change.rows ?? [])
    for (const { made } of change.joins ?? []) if (made) fill(made.features)
  }
  return outcome
}
