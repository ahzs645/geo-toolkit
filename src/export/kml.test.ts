import { describe, expect, it } from 'vitest'
import { toKml } from './index.js'

function collection(
  geometry: GeoJSON.Geometry,
  properties: GeoJSON.GeoJsonProperties = null,
): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: [{ type: 'Feature', geometry, properties }] }
}

const square = [
  [0, 0],
  [4, 0],
  [4, 4],
  [0, 4],
  [0, 0],
]
const hole = [
  [1, 1],
  [2, 1],
  [2, 2],
  [1, 2],
  [1, 1],
]
const point: GeoJSON.Point = { type: 'Point', coordinates: [-123, 54] }

describe('toKml', () => {
  it('emits one placemark for a multipart polygon and winds exteriors and holes in opposite directions', () => {
    const ring = square.slice().reverse()
    const source = collection({
      type: 'MultiPolygon',
      coordinates: [
        [ring, hole],
        [
          [
            [5, 0],
            [6, 0],
            [5, 1],
            [5, 0],
          ],
        ],
      ],
    })
    const text = toKml(source, { name: 'City & District', placemarkName: (_, i) => 'Site ' + (i + 1) })
    expect(text.match(/<Placemark>/g)).toHaveLength(1)
    expect(text).toContain('<name>City &amp; District</name>')
    expect(text).toContain('<name>Site 1</name><MultiGeometry>')
    expect(text.match(/<Polygon>/g)).toHaveLength(2)
    expect(text).toContain('<outerBoundaryIs><LinearRing><coordinates>0,0 4,0 4,4 0,4 0,0</coordinates>')
    expect(text).toContain('<innerBoundaryIs><LinearRing><coordinates>1,1 1,2 2,2 2,1 1,1</coordinates>')
    expect(text).toContain('</Polygon></MultiGeometry></Placemark>')
    expect(ring[1]).toEqual([0, 4])
    expect(hole[1]).toEqual([2, 1])
  })

  it('escapes imported markup, attributes and XML controls and exports only scalar data', () => {
    const source = collection(point, {
      name: "King's <Park> & Café 🌲\u0000\uD800",
      'id"><Link>': 'test</value><NetworkLink>',
      empty: null,
      nested: { ignored: true },
      invalid: NaN,
      count: 0,
      closed: false,
    })
    const text = toKml(source)
    expect(text).toContain('<name>King&apos;s &lt;Park&gt; &amp; Café 🌲  </name>')
    expect(text).toContain(
      '<Data name="id&quot;&gt;&lt;Link&gt;"><value>test&lt;/value&gt;&lt;NetworkLink&gt;</value></Data>',
    )
    expect(text).toContain('<Data name="count"><value>0</value></Data>')
    expect(text).toContain('<Data name="closed"><value>false</value></Data>')
    expect(text.match(/<Data /g)).toHaveLength(3)
    expect(text).toContain('<Point><coordinates>-123,54</coordinates></Point>')
  })

  it('preserves WGS84 axis order and decimal precision for short lines and point collections', () => {
    const points = [
      [1e-8, -0],
      [180, 90],
    ]
    const lines = toKml(collection({ type: 'MultiLineString', coordinates: [points] }))
    expect(lines).toContain('<MultiGeometry><LineString><coordinates>0.00000001,0 180,90</coordinates>')
    const text = toKml(collection({ type: 'MultiPoint', coordinates: points }))
    expect(text.match(/<Point>/g)).toHaveLength(2)
  })

  it('rejects malformed or ambiguous geographic coordinates instead of writing invalid KML', () => {
    const invalid: GeoJSON.Geometry[] = [
      { type: 'Point', coordinates: [0, 0, 0] },
      { type: 'Point', coordinates: [NaN, 0] },
      { type: 'Point', coordinates: [180.1, 0] },
      { type: 'Point', coordinates: [180, -91] },
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1e-15, 0],
        ],
      },
      {
        type: 'LineString',
        coordinates: [
          [179, 0],
          [-179, 0],
        ],
      },
      { type: 'Polygon', coordinates: [square.slice(0, 4)] },
      {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [2, 0],
            [0, 0],
          ],
        ],
      },
      { type: 'MultiPolygon', coordinates: [[]] },
      { type: 'GeometryCollection', geometries: [] },
    ]
    for (const geometry of invalid) expect(() => toKml(collection(geometry))).toThrow(RangeError)
    const injection = { type: 'Point', coordinates: ['1</coordinates>', 54] } as unknown as GeoJSON.Point
    expect(() => toKml(collection(injection))).toThrow(/WGS84/)
  })

  it('checks feature, position and text budgets before producing a file', () => {
    const features = collection(point)
    features.features.length = 10_001
    expect(() => toKml(features)).toThrow(/10,000 features/)
    expect(() => toKml(collection({ type: 'LineString', coordinates: new Array(250_001) }))).toThrow(
      /250,000 positions/,
    )
    expect(() => toKml(collection(point, { name: 'x'.repeat(65_537) }))).toThrow(/65,536/)
  })
})
