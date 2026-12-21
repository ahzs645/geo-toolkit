import { describe, expect, it } from 'vitest'
import { createOutdoorRouter, type OutdoorAccess } from './outdoor.js'

const path = { id: 'p', from: 'a', to: 'b', lengthMetres: 20 }
const detour = { ...path, id: 'd', lengthMetres: 30 }
const cut = (t: number, node = 'tap' + t, id = 'p') => ({ node, split: { edge: { id }, t } })
const a = { node: 'a' },
  b = { node: 'b' }
describe('outdoor walks', () => {
  it('retains parallel edges, assumed links, permanent exclusions and per-trip closures', () => {
    const route = createOutdoorRouter([path, detour, { ...path, id: 'x', lengthMetres: 2 }], (e) =>
      e.id === 'd' ? 'public' : e.id === 'p' ? 'provisional' : 'closed',
    )
    expect(route(a, b)?.metres).toBe(30)
    expect(route(b, a, { includeProvisional: true })?.links).toEqual([
      { edge: path, to: 'a', metres: 20, provisional: true },
    ])
    expect(route(a, b, { closed: new Set(['d']) })).toBeNull()
    expect(route(cut(0.2), b)).toBeNull()
    expect(createOutdoorRouter([path], () => 'unknown' as OutdoorAccess)(a, b, { includeProvisional: true })).toBeNull()
  })
  it('uses only the tapped portions, in either direction, without changing later routes', () => {
    const route = createOutdoorRouter([path, detour], () => 'public')
    expect(route(cut(0.8), cut(0.3))?.metres).toBeCloseTo(10)
    expect(route(cut(0.5), cut(0.5, 'also-here'))?.metres).toBe(0)
    expect(route(cut(0.5), cut(0.5, 'other', 'd'))?.metres).toBe(25)
    expect(route(a, cut(0.3), { allowSegment: (_, low) => low === 0 })?.metres).toBe(6)
    expect(route(cut(0.3), b, { allowSegment: (_, low) => low === 0 })?.metres).toBe(36)
    expect(route(a, b)?.links).toHaveLength(1)
    expect(route(a, a)?.metres).toBe(0)
  })
  it('rejects stale or colliding stops and disconnected vertices', () => {
    const route = createOutdoorRouter([path, { ...path, id: 'q', from: 'c', to: 'd' }], () => 'public')
    for (const stop of [cut(0), cut(1.2), cut(0.3, 'b'), cut(0.3, 'tap', 'gone'), { node: 'unknown' }, { node: 'c' }])
      expect(route(a, stop)).toBeNull()
    expect(route(cut(0.3, 'tap'), cut(0.4, 'tap'))).toBeNull()
    expect(() => createOutdoorRouter([path, path], () => 'public')).toThrow()
    expect(() => createOutdoorRouter([{ ...path, lengthMetres: NaN }], () => 'public')).toThrow()
  })
})
