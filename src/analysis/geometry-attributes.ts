/** What ArcGIS's Calculate Geometry Attributes writes into a field, worked out for one shape. */
import type { Geometry, Position } from 'geojson'
import { mapPositions, type CoordinateSystem } from '../coordinate-systems.js'
import { planarMeasures, sizeOf } from './measures.js'

export type GeometryKind = 'Point' | 'Polyline' | 'Polygon'
const US_FOOT = 1200 / 3937
/** Metres in each length unit, by the names the tool lists. */
export const lengthUnits = {
  Kilometers: 1000,
  Meters: 1,
  'Statute Miles': 1609.344,
  'International Nautical Miles': 1852,
  'International Yards': 0.9144,
  'International Feet': 0.3048,
  'US Survey Miles': US_FOOT * 5280,
  'US Survey Yards': US_FOOT * 3,
  'US Survey Feet': US_FOOT,
} as const
/** Square metres in each area unit, by the names the tool lists. */
export const surfaceUnits = {
  'Square Kilometers': 1e6,
  Hectares: 1e4,
  'Square Meters': 1,
  'Square Statute Miles': 1609.344 ** 2,
  'Square International Nautical Miles': 1852 ** 2,
  'International Acres': 4046.8564224,
  'Square International Yards': 0.9144 ** 2,
  'Square International Feet': 0.3048 ** 2,
  'Square US Survey Miles': (US_FOOT * 5280) ** 2,
  'US Survey Acres': US_FOOT ** 2 * 43560,
  'Square US Survey Yards': (US_FOOT * 3) ** 2,
  'Square US Survey Feet': US_FOOT ** 2,
} as const
export type LengthUnit = keyof typeof lengthUnits
export type SurfaceUnit = keyof typeof surfaceUnits

type Of = 'area' | 'length' | 'coordinate' | 'count' | 'angle'
type Property = { label: string; of: Of; kinds: readonly GeometryKind[]; geodesic?: boolean; heights?: boolean }
const every = ['Point', 'Polyline', 'Polygon'] as const
const wide = ['Polyline', 'Polygon'] as const
const lines = ['Polyline'] as const
const polygons = ['Polygon'] as const
/** In the order the tool lists them. */
export const geometryProperties = {
  AREA: { label: 'Area', of: 'area', kinds: polygons },
  AREA_GEODESIC: { label: 'Area (geodesic)', of: 'area', kinds: polygons, geodesic: true },
  CENTROID_X: { label: 'Centroid x-coordinate', of: 'coordinate', kinds: wide },
  CENTROID_Y: { label: 'Centroid y-coordinate', of: 'coordinate', kinds: wide },
  HOLE_COUNT: { label: 'Number of holes', of: 'count', kinds: polygons },
  EXTENT_MIN_X: { label: 'Minimum x-coordinate', of: 'coordinate', kinds: every },
  EXTENT_MIN_Y: { label: 'Minimum y-coordinate', of: 'coordinate', kinds: every },
  EXTENT_MAX_X: { label: 'Maximum x-coordinate', of: 'coordinate', kinds: every },
  EXTENT_MAX_Y: { label: 'Maximum y-coordinate', of: 'coordinate', kinds: every },
  LENGTH: { label: 'Length', of: 'length', kinds: lines },
  LENGTH_GEODESIC: { label: 'Length (geodesic)', of: 'length', kinds: lines, geodesic: true },
  LINE_BEARING: { label: 'Line bearing', of: 'angle', kinds: lines },
  LINE_START_X: { label: 'Line start x-coordinate', of: 'coordinate', kinds: lines },
  LINE_START_Y: { label: 'Line start y-coordinate', of: 'coordinate', kinds: lines },
  LINE_END_X: { label: 'Line end x-coordinate', of: 'coordinate', kinds: lines },
  LINE_END_Y: { label: 'Line end y-coordinate', of: 'coordinate', kinds: lines },
  PART_COUNT: { label: 'Number of parts', of: 'count', kinds: every },
  POINT_COUNT: { label: 'Number of vertices', of: 'count', kinds: every },
  PERIMETER_LENGTH: { label: 'Perimeter length', of: 'length', kinds: polygons },
  PERIMETER_LENGTH_GEODESIC: { label: 'Perimeter length (geodesic)', of: 'length', kinds: polygons, geodesic: true },
  POINT_X: { label: 'Point x-coordinate', of: 'coordinate', kinds: ['Point'] },
  POINT_Y: { label: 'Point y-coordinate', of: 'coordinate', kinds: ['Point'] },
  POINT_Z: { label: 'Point z-coordinate', of: 'coordinate', kinds: ['Point'], heights: true },
} as const satisfies Record<string, Property>
export type GeometryProperty = keyof typeof geometryProperties

/** Planar lengths and areas mean nothing in degrees, and Web Mercator stretches them: ArcGIS refuses both. */
export function planarRefusal(property: GeometryProperty, system: CoordinateSystem): string | null {
  const { of, label, ...rest } = geometryProperties[property] as Property
  if ((of !== 'area' && of !== 'length') || rest.geodesic) return null
  if (system.kind === 'projected' && !/web_mercator|pseudo-mercator/i.test(system.name)) return null
  return `${label} cannot be measured in ${system.name.replace(/_/g, ' ')}. Choose ${label} (geodesic).`
}

const partsOf = (geometry: Geometry): Geometry[] => {
  if (geometry.type === 'MultiPoint') return geometry.coordinates.map((coordinates) => ({ type: 'Point', coordinates }))
  if (geometry.type === 'MultiLineString')
    return geometry.coordinates.map((coordinates) => ({ type: 'LineString', coordinates }))
  if (geometry.type === 'MultiPolygon')
    return geometry.coordinates.map((coordinates) => ({ type: 'Polygon', coordinates }))
  return geometry.type === 'GeometryCollection' ? geometry.geometries.flatMap(partsOf) : [geometry]
}
const pathsOf = (part: Geometry): Position[][] =>
  part.type === 'Point'
    ? [[part.coordinates]]
    : part.type === 'LineString'
      ? [part.coordinates]
      : part.type === 'Polygon'
        ? part.coordinates
        : []

/** The middle of the mass of a shape: by area for polygons (holes left out), by length for lines. */
export function centroidOf(geometry: Geometry): [number, number] | null {
  const parts = partsOf(geometry)
  const start = pathsOf(parts[0] ?? geometry)[0]?.[0]
  if (!start) return null
  const [ox, oy] = start
  let [mass, sx, sy] = [0, 0, 0]
  for (const part of parts)
    pathsOf(part).forEach((path, hole) => {
      if (part.type === 'Point') {
        mass += 1
        sx += path[0][0] - ox
        sy += path[0][1] - oy
        return
      }
      let [m, mx, my] = [0, 0, 0]
      for (let i = 1; i < path.length; i++) {
        const [x, y, u, w] = [path[i - 1][0] - ox, path[i - 1][1] - oy, path[i][0] - ox, path[i][1] - oy]
        const line = part.type === 'LineString'
        const weight = line ? Math.hypot(u - x, w - y) : (x * w - u * y) / 2
        m += weight
        mx += (weight * (x + u)) / (line ? 2 : 3)
        my += (weight * (y + w)) / (line ? 2 : 3)
      }
      const sign = part.type === 'Polygon' && m < 0 !== hole > 0 ? -1 : 1
      mass += sign * m
      sx += sign * mx
      sy += sign * my
    })
  return mass ? [ox + sx / mass, oy + sy / mass] : [ox, oy]
}

/** Edges no longer than `most`, so that one straight on the plane stays where it is once turned into degrees. */
function split(geometry: Geometry, most: number): Geometry {
  const path = (points: Position[]) =>
    points.flatMap((p, i) => {
      if (!i) return [p]
      const q = points[i - 1]
      const steps = Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / most) || 1
      return Array.from({ length: steps }, (_, n) =>
        n + 1 === steps ? p : [0, 1].map((axis) => q[axis] + ((p[axis] - q[axis]) * (n + 1)) / steps),
      )
    })
  if (geometry.type === 'LineString') return { ...geometry, coordinates: path(geometry.coordinates) }
  if (geometry.type === 'Polygon' || geometry.type === 'MultiLineString')
    return { ...geometry, coordinates: geometry.coordinates.map(path) }
  if (geometry.type === 'MultiPolygon')
    return { ...geometry, coordinates: geometry.coordinates.map((rings) => rings.map(path)) }
  return geometry
}

export type GeometryAttributeOptions = {
  /** The system the shape's coordinates are in, and that lengths, areas and coordinates come out in. */
  system: CoordinateSystem
  /** Without one, planar sizes come in the units of the system, geodesic ones in metres. */
  unit?: LengthUnit | SurfaceUnit
}
/** Null for a shape without the property: a point has no area. */
export function geometryAttribute(
  geometry: Geometry | null | undefined,
  property: GeometryProperty,
  { system, unit }: GeometryAttributeOptions,
): number | null {
  if (!geometry) return null
  const { of, geodesic } = geometryProperties[property] as Property
  if (of === 'area' || of === 'length') {
    const metres = unit ? ({ ...lengthUnits, ...surfaceUnits } as Record<string, number>)[unit] : null
    if (geodesic) {
      const ground = system.kind === 'geographic' ? geometry : mapPositions(split(geometry, 5000 / system.metres), system.toLngLat) // prettier-ignore
      const size =
        of === 'area'
          ? sizeOf(ground, 'degrees')
          : partsOf(ground).reduce(
              (sum, part) =>
                sum +
                pathsOf(part).reduce(
                  (all, coordinates) => all + sizeOf({ type: 'LineString', coordinates }, 'degrees'),
                  0,
                ),
              0,
            )
      return size / (metres ?? 1)
    }
    const { Shape_Length = 0, Shape_Area = 0 } = planarMeasures(geometry)
    if (of === 'area') return metres ? (Shape_Area * system.metres ** 2) / metres : Shape_Area
    return metres ? (Shape_Length * system.metres) / metres : Shape_Length
  }
  const parts = partsOf(geometry)
  const points = () => parts.flatMap(pathsOf).flat()
  const first = pathsOf(parts[0] ?? geometry)[0] ?? []
  const last = pathsOf(parts[parts.length - 1] ?? geometry).at(-1) ?? []
  const [from, to] = [first[0], last[last.length - 1]]
  if (!from || !to) return null
  switch (property) {
    case 'CENTROID_X':
      return centroidOf(geometry)?.[0] ?? null
    case 'CENTROID_Y':
      return centroidOf(geometry)?.[1] ?? null
    case 'EXTENT_MIN_X':
      return points().reduce((least, p) => Math.min(least, p[0]), Infinity)
    case 'EXTENT_MIN_Y':
      return points().reduce((least, p) => Math.min(least, p[1]), Infinity)
    case 'EXTENT_MAX_X':
      return points().reduce((most, p) => Math.max(most, p[0]), -Infinity)
    case 'EXTENT_MAX_Y':
      return points().reduce((most, p) => Math.max(most, p[1]), -Infinity)
    case 'HOLE_COUNT':
      return parts.reduce((sum, part) => sum + Math.max(0, pathsOf(part).length - 1), 0)
    case 'PART_COUNT':
      return parts.length
    case 'POINT_COUNT':
      return points().length
    case 'LINE_BEARING':
      return ((Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI + 360) % 360
    case 'LINE_END_X':
      return to[0]
    case 'LINE_END_Y':
      return to[1]
    case 'POINT_Z':
      return from[2] ?? null
    case 'LINE_START_Y':
    case 'POINT_Y':
      return from[1]
    default:
      return from[0]
  }
}
