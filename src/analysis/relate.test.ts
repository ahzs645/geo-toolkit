import { expect, it } from 'vitest'
import type { Geometry, Position } from 'geojson'
import { relate, type Relationship, type RelateShape } from './relate.js'

const box = (x: number, y: number, w: number, h = w): Geometry => ({
  type: 'Polygon',
  coordinates: [
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
      [x, y],
    ],
  ],
})
const point = (...at: Position): Geometry => ({ type: 'Point', coordinates: at })
const line = (...at: Position[]): Geometry => ({ type: 'LineString', coordinates: at })
const shapes = (all: Record<string, Geometry>): RelateShape[] =>
  Object.entries(all).map(([id, geometry]) => ({ id, geometry }))
const metres = (relationship: Relationship, all: Record<string, Geometry>, selecting: Geometry[], distance = 0) =>
  relate({
    coordinates: 'metres',
    relationship,
    distance,
    layers: [{ name: 'a', shapes: shapes(all) }],
    selecting: selecting.map((geometry, i) => ({ id: String(i), geometry })),
  }).a

// One 100 m square selects, and each of these lies to it in its own way.
const square = [box(0, 0, 100)]
const around = {
  same: box(0, 0, 100), inside: box(40, 40, 20), 'inside, on the edge': box(0, 40, 20), across: box(80, 40, 60), 'edge to edge': box(100, 0, 50), 'corner to corner': box(100, 100, 50),
  '10 m off': box(110, 0, 50), bigger: box(-50, -50, 200), 'bigger, on an edge': box(0, -50, 200),
}; // prettier-ignore

it('Areas are told apart by how they lie to a square', () => {
  const wanted: Partial<Record<Relationship, string[]>> = {
    Intersect: [
      'same',
      'inside',
      'inside, on the edge',
      'across',
      'edge to edge',
      'corner to corner',
      'bigger',
      'bigger, on an edge',
    ],
    Within: ['same', 'inside', 'inside, on the edge'],
    'Completely within': ['inside'],
    Contains: ['same', 'bigger', 'bigger, on an edge'],
    'Completely contains': ['bigger'],
    'Are identical to': ['same'],
    'Boundary touches': ['edge to edge', 'corner to corner'],
    // The middle of "across" is at 110, outside; of "bigger, on an edge" at 100, on the edge.
    'Have their center in': ['same', 'inside', 'inside, on the edge', 'bigger', 'bigger, on an edge'],
  }
  for (const [relationship, ids] of Object.entries(wanted))
    expect(metres(relationship as Relationship, around, square), relationship).toEqual(ids)
  // 10 m of open ground: a search distance reaches over it from 10 m on, whichever relationship it is given to.
  for (const relationship of ['Within a distance', 'Intersect'] as const) {
    expect(metres(relationship, around, square, 9.9)).not.toContain('10 m off')
    expect(metres(relationship, around, square, 10)).toContain('10 m off')
  }
})

it('Points and lines too, and a rounding of the last digits makes no difference', () => {
  const all = {
    in: point(50, 50),
    edge: point(100, 50),
    out: point(103, 104),
    through: line([-50, 50], [150, 50]),
    'half in': line([50, 50], [50, 170]),
    along: line([0, 0], [100, 0]),
  }
  expect(metres('Intersect', all, square)).toEqual(['in', 'edge', 'through', 'half in', 'along'])
  expect(metres('Within', all, square)).toEqual(['in', 'edge', 'along'])
  expect(metres('Completely within', all, square)).toEqual(['in'])
  expect(metres('Boundary touches', all, square)).toEqual(['edge', 'along'])
  // The halfway point of "half in" is at y = 110. "out" is 5 m off the corner: 3 across and 4 up.
  expect(metres('Have their center in', all, square)).toEqual(['in', 'edge', 'through', 'along'])
  expect(metres('Within a distance', all, square, 4.9)).not.toContain('out')
  expect(metres('Within a distance', all, square, 5)).toContain('out')
  expect(metres('Contains', { square: box(0, 0, 100) }, [point(50, 50)])).toEqual(['square'])
  expect(metres('Contains', { square: box(0, 0, 100) }, [point(150, 50)])).toEqual([])
  // Off by a tenth of a millimetre, less than ArcGIS's tolerance; by a centimetre is off.
  expect(metres('Within', { near: box(0, 0, 100.0001), off: box(0, 0, 100.01) }, square)).toEqual(['near'])
  expect(
    metres('Boundary touches', { near: box(99.9999, 0, 50), gap: box(100.0001, 0, 50), off: box(99.9, 0, 50) }, square),
  ).toEqual(['near', 'gap'])
  expect(
    metres('Intersect', { hole: point(50, 50) }, [
      {
        type: 'Polygon',
        coordinates: [
          ...(box(0, 0, 100) as { coordinates: Position[][] }).coordinates,
          ...(box(40, 40, 20) as { coordinates: Position[][] }).coordinates,
        ],
      },
    ]),
  ).toEqual([])
  // A bow tie crosses itself, as sketched polygons may.
  expect(
    metres(
      'Within',
      {
        tie: {
          type: 'Polygon',
          coordinates: [
            [
              [10, 10],
              [30, 30],
              [30, 10],
              [10, 30],
              [10, 10],
            ],
          ],
        },
      },
      square,
    ),
  ).toEqual(['tie'])
  expect(metres('Intersect', all, [])).toEqual([])
})

it('Distances on longitude and latitude are in metres, both ways', () => {
  // At 34° N, WGS 1984 has 92 384 m to a degree of longitude and 110 922 m to one of latitude (111 132.95 − 559.85 cos 2φ + 1.17 cos 4φ; 111 412.88 cos φ − 93.50 cos 3φ + 0.12 cos 5φ).
  const at = (dx: number, dy: number) => point(-118 + dx / 92384, 34 + dy / 110922)
  const found = (distance: number) =>
    relate({ coordinates: 'degrees', relationship: 'Within a distance', distance, selecting: [{ id: 'o', geometry: at(0, 0) }],
      layers: [{ name: 'a', shapes: shapes({ east: at(100, 0), north: at(0, 100), corner: at(300, 400) }) }] }).a; // prettier-ignore
  expect(found(99.9)).toEqual([])
  expect(found(100.1)).toEqual(['east', 'north'])
  expect(found(499.5)).toEqual(['east', 'north'])
  expect(found(500.5)).toEqual(['east', 'north', 'corner'])
})

it('refuses mixed shapes and leaves out features without one', () => {
  const mixed: Geometry = { type: 'GeometryCollection', geometries: [point(1, 1)] }
  expect(() => metres('Intersect', { mixed }, square)).toThrow('mixed geometry types')
  const job = { coordinates: 'metres' as const, relationship: 'Intersect' as const, distance: 0 }
  expect(
    relate({
      ...job,
      layers: [{ name: 'a', shapes: [{ id: '1', geometry: null }] }],
      selecting: [{ id: 's', geometry: square[0] }],
    }),
  ).toEqual({ a: [] })
})
