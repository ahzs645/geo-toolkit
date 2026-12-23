import { describe, expect, it } from 'vitest'
import { waveInstances } from './network-wave.js'

describe('waveInstances', () => {
  it('places pieces from an origin near them, finely enough for street level', () => {
    const { origin, data } = waveInstances({
      positions: Float64Array.from([-122.75, 53.917, -122.74999, 53.917]),
      times: Float32Array.from([0.25, 0.5]),
    })
    expect(origin[0]).toBeCloseTo((180 - 122.75) / 360, 12)
    expect([data[0], data[1]]).toEqual([0, 0])
    // A hundred-thousandth of a degree, to a thousandth of itself.
    expect(data[2] / (0.00001 / 360)).toBeCloseTo(1, 3)
    expect([data[4], data[5]]).toEqual([0.25, 0.5])
  })

  it('takes a wave with nothing in it', () => {
    expect(waveInstances({ positions: new Float64Array(), times: new Float32Array() }).data).toHaveLength(0)
  })
})
