import { describe, expect, it } from 'vitest'
import {
  createFlowGauge,
  createStreamSegment,
  hydrologyKey,
  parseHydrologyGeoJSON,
  streamElevationProfile,
} from './hydrology.js'

describe('hydrology data', () => {
  const vertices = [
    [0, 0, 42],
    [0.001, 0, 41],
    [0.004, 0, 38],
  ]
  const line = createStreamSegment(vertices, { id: 0, order: 3, gradientPct: 0, upstreamKm2: 0.002 })!
  const gauge = createFlowGauge([0, 0], { id: 0, levelM: -1, dischargeM3s: 0, updatedAt: 0 })!
  it('round trips both geometries while keeping zeros, nulls, and per-layer IDs', () => {
    expect(hydrologyKey(line)).not.toEqual(hydrologyKey(gauge))
    expect(gauge.properties).toMatchObject({
      levelM: -1,
      dischargeM3s: 0,
      updatedAt: '1970-01-01T00:00:00.000Z',
      returnPeriod: null,
    })
    expect(line.properties).toMatchObject({ gradientPct: 0, upstreamKm2: 0.002, lengthM: null })
    expect(parseHydrologyGeoJSON({ type: 'FeatureCollection', features: [line, gauge] })).toEqual({
      streams: [line],
      gauges: [gauge],
    })
  })
  it('measures along the vertices, keeps direction and declines incomplete profiles', () => {
    const profile = streamElevationProfile(line)!
    expect(profile.samples.map((s) => s.elevationM)).toEqual([42, 41, 38])
    expect(profile.samples[1].distanceM / profile.lengthM).toBeCloseTo(0.25)
    expect(
      streamElevationProfile(
        createStreamSegment(
          [
            [1, 1],
            [0, 1, 0],
          ],
          { id: 1 },
        )!,
      ),
    ).toBeNull()
    expect(
      streamElevationProfile(
        createStreamSegment(
          [
            [0, 0, 1],
            [0, 0, 2],
          ],
          { id: 1 },
        )!,
      ),
    ).toBeNull()
  })
  it('rejects invalid geometry and ambiguous identities', () => {
    expect(createStreamSegment([[0, 0]], { id: 3 })).toBeNull()
    expect(createFlowGauge([-182, 90], { id: 'out' })).toBeNull()
    expect(createFlowGauge([0, 0], { id: '  ' })).toBeNull()
    expect(() => parseHydrologyGeoJSON({ type: 'FeatureCollection', features: [line, line] })).toThrow('Duplicate')
    expect(() => parseHydrologyGeoJSON({ type: 'FeatureCollection', features: [{}] })).toThrow('Feature 1')
    expect(createStreamSegment(vertices, { id: 'x', order: -1, upstreamKm2: -999 })?.properties).toMatchObject({
      order: null,
      upstreamKm2: null,
    })
  })
})
