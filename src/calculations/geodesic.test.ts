import { expect, it } from 'vitest'
import { geodesicDistance, geodesicLength, geodesicRingArea } from './geodesic.js'

it('gives the geodesic length and area of places', () => {
  // Vincenty (1975): Flinders Peak to Buninyong, 54 972.271 m on its own ellipsoid; WGS 1984 gives the same to a metre.
  const peak = [144.42486789, -37.95103342] as const
  const hill = [143.92649553, -37.65282114] as const
  expect(geodesicDistance([...peak], [...hill])).toBeCloseTo(54972.271, 0)
  // One degree of the equator, and an octant of the globe: an eighth of 510 065 621.7 km².
  expect(geodesicDistance([0, 0], [1, 0])).toBeCloseTo(111319.491, 2)
  expect(
    geodesicLength([
      [0, 0],
      [1, 0],
      [0, 0],
    ]),
  ).toBeCloseTo(2 * 111319.491, 2)
  expect(
    geodesicRingArea([
      [0, 0],
      [90, 0],
      [90, 90],
      [0, 90],
    ]) / 1e6,
  ).toBeCloseTo(510065621.724 / 8, 0)
})
