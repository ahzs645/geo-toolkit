import { describe, expect, it } from 'vitest'
import { groundChanges } from './map-ground.js'

describe('groundChanges', () => {
  it('is quiet while the same ground is drawn, for each reader on its own', () => {
    let index: object | null = {}
    const map = { terrain: { getCoverageIndex: () => index } }
    const [first, second] = [groundChanges(map), groundChanges(map)]
    expect([first(), first(), second(), second()]).toEqual([true, false, true, false])
    index = {}
    expect([first(), first(), second()]).toEqual([true, false, true])
    index = null
    expect([first(), first()]).toEqual([true, true])
  })

  it('follows another terrain', () => {
    const map = {
      terrain: {
        getCoverageIndex: (
          (index) => () =>
            index
        )({}),
      },
    }
    const changed = groundChanges(map)
    changed()
    map.terrain = {
      getCoverageIndex: (
        (index) => () =>
          index
      )({}),
    }
    expect(changed()).toBe(true)
  })

  it('always answers yes where MapLibre can not tell', () => {
    for (const map of [{}, { terrain: null }, { terrain: {} }]) {
      const changed = groundChanges(map)
      expect([changed(), changed()]).toEqual([true, true])
    }
  })
})
