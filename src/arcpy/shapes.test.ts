import type { Geometry } from 'geojson'
import { expect, it } from 'vitest'
import type { Job } from './engine.js'
import { packJob, unpackOutcome } from './shapes.js'

const shapes: (Geometry | null)[] = [
  { type: 'Point', coordinates: [1.1, -2.2] },
  null,
  { type: 'LineString', coordinates: [[0, 0], [1e7, 1 / 3]] },
  { type: 'Polygon', coordinates: [[[0, 0], [9, 0], [9, 9], [0, 0]], [[5, 2], [6, 2], [6, 3], [5, 2]]] },
  { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] },
  { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 5]]] },
  { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [6, 5], [6, 6], [5, 5]]]] },
  { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[0, 0], [1, 1]] }] },
  { type: 'Point', coordinates: [] },
] // prettier-ignore
const features = shapes.map((geometry, id) => ({ type: 'Feature' as const, id, geometry, properties: { id } }))
const job = (more: object) => ({ files: {}, epsg: 3005, params: [], layers: [], ...more }) as Job

it('gives every kind of shape back as it was, in its place', () => {
  const layer = { name: 'All', epsg: 3005, fields: [], features }
  const packed = packJob(job({ layers: [layer], tables: [layer] }))
  const told = JSON.parse(packed.job)
  expect(told.layers[0].features[2].geometry).toBe(1)
  expect(told.layers[0].features[1].geometry).toBeNull()
  const rows = told.tables[0].features
  const outcome = unpackOutcome(
    JSON.stringify({
      outputs: [told.layers[0]],
      changes: [
        { layer: 'A', rows: [{ from: 0 }, ...rows] },
        { layer: 'B', joins: [{ made: { features: rows } }] },
        { layer: 'C', deleted: true },
      ],
    }),
    packed.shapes,
  )
  expect(outcome.outputs[0].features).toEqual(features)
  expect(outcome.changes![0].rows).toEqual([{ from: 0 }, ...features])
  expect(outcome.changes![1].joins![0].made!.features).toEqual(features)
})

it('reads shapes with heights and measures', () => {
  const view = new DataView(new ArrayBuffer(5 + 32))
  view.setUint8(0, 1)
  view.setUint32(1, 3001, true)
  ;[7, 8, 9, 10].forEach((n, i) => view.setFloat64(5 + i * 8, n, true))
  const outcome = unpackOutcome('{"outputs":[{"features":[{"geometry":0}]}]}', {
    ends: Float64Array.of(37),
    bytes: new Uint8Array(view.buffer),
  })
  expect(outcome.outputs[0].features[0].geometry).toEqual({ type: 'Point', coordinates: [7, 8, 9] })
})

it('takes a large layer', () => {
  const ring = Array.from({ length: 50_000 }, (_, i) => [Math.cos(i / 7958), Math.sin(i / 7958)])
  const big = [{ id: 1, properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }]
  const { job: text, shapes } = packJob(job({ layers: [{ name: 'Big', epsg: 4326, fields: [], features: big }] }))
  expect(text.length).toBeLessThan(300)
  expect(shapes.bytes.length).toBe(13 + 50_000 * 16)
  const back = unpackOutcome(JSON.stringify({ outputs: [JSON.parse(text).layers[0]] }), shapes)
  expect(back.outputs[0].features).toEqual(big)
})
