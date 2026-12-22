import { expect, it } from 'vitest'
import { piecewiseTimeScale } from './piecewise-time.js'

const scale = piecewiseTimeScale([
  { from: -24, to: 0, share: 1 },
  { from: 0, to: 168, share: 6 },
  { from: 168, to: 720, share: 3 },
])

it('goes there and back in every stretch', () => {
  for (const time of [-24, -3, 0, 40, 168, 500, 720]) expect(scale.time(scale.position(time))).toBeCloseTo(time)
  expect(scale.position(0)).toBeCloseTo(0.1)
  expect(scale.position(168)).toBeCloseTo(0.7)
})
it('holds its ends', () => {
  expect(scale.position(9999)).toBeCloseTo(1)
  expect(scale.position(-9999)).toBe(0)
})
it('refuses stretches that do not meet', () => {
  expect(() => piecewiseTimeScale([])).toThrow(RangeError)
  expect(() =>
    piecewiseTimeScale([
      { from: 0, to: 2, share: 1 },
      { from: 3, to: 4, share: 1 },
    ]),
  ).toThrow(RangeError)
})
