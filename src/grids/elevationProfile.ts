import { distanceKm } from '../calculations/geo.js'
import type { ElevationSource } from './terrainDisplay.js'

type Coordinate = [number, number]

export interface TerrainProfilePoint {
  coordinate: Coordinate
  /** Horizontal distance from the beginning of the line, in metres. */
  distance: number
  /** Ground elevation in metres. A null value is a gap in the profile. */
  elevation: number | null
}

export interface TerrainProfile {
  points: TerrainProfilePoint[]
  distance: number
  /** Sum of the horizontal intervals supported by a finite sample at each end. */
  coveredDistance: number
  /** Fraction of sampled locations with a finite elevation, from 0 to 1. */
  coverage: number
  /** Both are positive magnitudes in metres, accumulated only across supported intervals. */
  ascent: number
  descent: number
}

/** Interpolate a local geographic line, taking the short way across the date line. */
function interpolate(a: Coordinate, b: Coordinate, fraction: number): Coordinate {
  if (fraction === 0) return a
  if (fraction === 1) return b
  let delta = b[0] - a[0]
  if (Math.abs(delta) > 180) delta -= Math.sign(delta) * 360
  const longitude = a[0] + fraction * delta
  return [
    Math.abs(longitude) > 180 ? longitude - Math.sign(longitude) * 360 : longitude,
    a[1] + fraction * (b[1] - a[1]),
  ]
}

/**
 * Sample the supplied elevation source along a local polyline in [longitude, latitude].
 * Segment lengths use great-circle distances. Samples follow straight geographic
 * segments and include both endpoints and, when the budget permits, every bend.
 * No elevation, climb or descent is interpolated across missing samples.
 */
export function sampleElevationProfile(
  source: ElevationSource,
  coordinates: readonly (readonly [number, number])[],
  stepMeters: number,
  maxSamples = 1200,
): TerrainProfile {
  if (!Number.isFinite(stepMeters) || stepMeters <= 0)
    throw new RangeError('Profile spacing must be a positive number of metres.')
  if (!Number.isInteger(maxSamples) || maxSamples < 2 || maxSamples > 65536)
    throw new RangeError('Choose a profile budget of 2 to 65,536 samples.')

  const profile: TerrainProfile = { points: [], distance: 0, coveredDistance: 0, coverage: 0, ascent: 0, descent: 0 }
  if (!coordinates.length) return profile

  const vertices: Coordinate[] = []
  const distances: number[] = []
  for (const [lng, lat] of coordinates) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90)
      throw new RangeError('Profile coordinates must be valid longitude and latitude pairs.')
    const vertex: Coordinate = [lng, lat]
    if (vertices.length) {
      const length = distanceKm(vertices[vertices.length - 1], vertex) * 1000
      if (length <= 1e-8) continue
      profile.distance += length
    }
    vertices.push(vertex)
    distances.push(profile.distance)
  }

  // Reserve space for vertices first. Even on a longer imported line where we cannot
  // retain every vertex, distances still follow the entire original path.
  const stations = new Set(vertices.length <= maxSamples ? distances : [0, profile.distance])
  const steps = Math.min(maxSamples - stations.size + 1, Math.ceil(profile.distance / stepMeters))
  for (let i = 1; i < steps; i++) stations.add((i / steps) * profile.distance)

  let segment = 0
  let covered = 0
  for (const distance of [...stations].sort((a, b) => a - b)) {
    while (segment + 1 < distances.length && distances[segment + 1] < distance) segment++
    const coordinate =
      distance === distances[segment]
        ? vertices[segment]
        : interpolate(
            vertices[segment],
            vertices[segment + 1],
            (distance - distances[segment]) / (distances[segment + 1] - distances[segment]),
          )
    const height = source.elevationAt(...coordinate)
    const elevation = Number.isFinite(height) ? height : null
    if (elevation !== null) {
      covered++
      const previous = profile.points[profile.points.length - 1]
      if (previous?.elevation != null) {
        const difference = elevation - previous.elevation
        profile.ascent += Math.max(0, difference)
        profile.descent += Math.max(0, -difference)
        profile.coveredDistance += distance - previous.distance
      }
    }
    profile.points.push({ distance, coordinate, elevation })
  }
  profile.coverage = covered / profile.points.length
  return profile
}
