import { polygonParts } from '../calculations/polygon.js'
import { escapeHtml } from '../ui/escape-html.js'

export interface KmlOptions {
  /** Optional Document name. */
  name?: string
  /** Defaults to the name property, then the feature ID. */
  placemarkName?: (feature: GeoJSON.Feature, index: number) => string | undefined
}

// Escape XML text and attributes. Replace lone surrogates and XML 1.0
// forbidden controls while preserving valid supplementary Unicode characters.
function xml(value: string) {
  if (value.length > 65_536) throw new RangeError('A KML text field exceeds 65,536 characters.')
  const text = value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ' ')
  return escapeHtml(text).replace(/&#39;/g, '&apos;')
}

function scalar(value: unknown) {
  if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return String(value)
}

function coordinate(value: number) {
  // Keep ordinary decimal notation even for tiny offsets around the equator.
  const decimal = value.toFixed(12).replace(/\.?0+$/, '')
  return decimal === '-0' ? '0' : decimal
}

/**
 * Ground-clamped KML 2.2 for non-wrapping, 2D WGS84 GeoJSON. Each feature
 * becomes one placemark. Only strings, finite numbers and booleans enter
 * ExtendedData. Bounded to 10,000 features, 250,000 positions and 16M
 * UTF-16 code units of output. Geometry collections are unsupported.
 */
export function toKml(collection: GeoJSON.FeatureCollection, { name, placemarkName }: KmlOptions = {}): string {
  const output: string[] = []
  let remaining = 16_000_000
  let positions = 250_000
  function write(text: string) {
    remaining -= text.length
    if (remaining < 0) throw new RangeError('KML output exceeds 16 million characters.')
    output.push(text)
  }

  function coordinates(points: GeoJSON.Position[], kind: 'point' | 'line' | 'outer' | 'inner') {
    const ring = kind === 'outer' || kind === 'inner'
    if (!Array.isArray(points) || points.length < (ring ? 4 : kind === 'line' ? 2 : 1))
      throw new RangeError('Too few points for a KML geometry.')
    positions -= points.length
    if (positions < 0) throw new RangeError('KML export exceeds 250,000 positions.')
    const tuples: string[] = []
    let area = 0
    let originX = 0,
      originY = 0,
      lastX = 0,
      lastY = 0
    for (const p of points) {
      if (
        !Array.isArray(p) ||
        p.length !== 2 ||
        !Number.isFinite(p[0]) ||
        !Number.isFinite(p[1]) ||
        Math.abs(p[0]) > 180 ||
        Math.abs(p[1]) > 90
      )
        throw new RangeError('KML requires finite WGS84 longitude and latitude pairs.')
      const lng = coordinate(p[0])
      const lat = coordinate(p[1])
      const x = Number(lng)
      const y = Number(lat)
      if (!tuples.length) {
        originX = x
        originY = y
      } else {
        if (Math.abs(x - lastX) > 180) throw new RangeError('Split KML features at the antimeridian.')
        if (x === lastX && y === lastY) throw new RangeError('Coincident KML vertices at output precision.')
        area += (lastX - originX) * (y - originY) - (lastY - originY) * (x - originX)
      }
      tuples.push(lng + ',' + lat)
      lastX = x
      lastY = y
    }
    if (ring) {
      if (originX !== lastX || originY !== lastY || !area)
        throw new RangeError('KML rings must close and enclose an area.')
      // Exterior counterclockwise, holes clockwise. Leave source arrays alone.
      const counterclockwise = area > 0
      if (counterclockwise !== (kind === 'outer')) tuples.reverse()
    }
    write(`<coordinates>${tuples.join(' ')}</coordinates>`)
  }

  function geometry(shape: GeoJSON.Geometry) {
    if (!shape || shape.type === 'GeometryCollection' || !shape.coordinates?.length)
      throw new RangeError('KML requires non-empty points, lines or polygons.')
    const multi = shape.type.startsWith('Multi')
    if (multi) write('<MultiGeometry>')
    switch (shape.type) {
      case 'Point':
      case 'MultiPoint':
        for (const point of shape.type === 'Point' ? [shape.coordinates] : shape.coordinates) {
          write('<Point>')
          coordinates([point], 'point')
          write('</Point>')
        }
        break
      case 'LineString':
      case 'MultiLineString':
        for (const line of shape.type === 'LineString' ? [shape.coordinates] : shape.coordinates) {
          write('<LineString>')
          coordinates(line, 'line')
          write('</LineString>')
        }
        break
      case 'Polygon':
      case 'MultiPolygon':
        for (const rings of polygonParts(shape)) {
          if (!rings?.length) throw new RangeError('A KML polygon needs an outer ring.')
          write('<Polygon>')
          for (const [i, ring] of rings.entries()) {
            const tag = i ? 'innerBoundaryIs' : 'outerBoundaryIs'
            write(`<${tag}><LinearRing>`)
            coordinates(ring, i ? 'inner' : 'outer')
            write(`</LinearRing></${tag}>`)
          }
          write('</Polygon>')
        }
        break
      default:
        throw new RangeError('Unsupported KML geometry.')
    }
    if (multi) write('</MultiGeometry>')
  }

  if (collection.features.length > 10_000) throw new RangeError('KML export exceeds 10,000 features.')
  write('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>\n')
  if (name) write(`<name>${xml(name)}</name>\n`)
  for (const [index, feature] of collection.features.entries()) {
    const properties = feature.properties ?? {}
    const label = placemarkName?.(feature, index) ?? scalar(properties.name) ?? scalar(feature.id)
    write('<Placemark>')
    if (label) write(`<name>${xml(label)}</name>`)
    let data = false
    for (const key in properties) {
      if (!key.trim() || !Object.prototype.hasOwnProperty.call(properties, key)) continue
      const value = scalar(properties[key])
      if (value === undefined || (key === 'name' && value === label)) continue
      if (!data) write('<ExtendedData>')
      data = true
      write(`<Data name="${xml(key)}"><value>${xml(value)}</value></Data>`)
    }
    if (data) write('</ExtendedData>')
    geometry(feature.geometry)
    write('</Placemark>\n')
  }
  write('</Document></kml>\n')
  return output.join('')
}
