import { describe, expect, it } from 'vitest'
import { DEFAULT_RELIEF_SETTINGS, RELIEF_VIEWS, reliefLook } from './relief.js'
import { decodeReliefParams, encodeReliefParams } from './relief-params.js'

const read = (query: string) =>
  decodeReliefParams(new Map(query.split('&').map((p) => p.split('=') as [string, string])))

describe('relief parameters in a tile address', () => {
  it.each(RELIEF_VIEWS.map((v) => v.id))('%s reads back what it wrote', (view) => {
    const params = {
      settings: { ...DEFAULT_RELIEF_SETTINGS, view },
      look: { ...reliefLook(view), waterLevel: 571.25 },
      quality: 'light' as const,
    }
    const query = encodeReliefParams(params)
    expect(read(query)).toEqual(params)
    expect(encodeReliefParams(read(query))).toBe(query)
  })

  it('leaves out what the view does not read, so its tiles stay', () => {
    const look = reliefLook('local-relief')
    const settings = { ...DEFAULT_RELIEF_SETTINGS, view: 'local-relief' as const }
    expect(encodeReliefParams({ settings, look })).toBe(
      encodeReliefParams({ settings: { ...settings, sunAzimuth: 90, exaggeration: 5 }, look }),
    )
    expect(encodeReliefParams({ settings, look })).not.toBe(
      encodeReliefParams({ settings: { ...settings, radius: 25 }, look }),
    )
  })

  it('refuses anything else', () => {
    for (const query of ['v=nothing', 'v=slope&ve=', 'v=slope&r=1', 'v=slope&r=1,2,3', 'v=slope&g=x'])
      expect(() => read(query)).toThrow()
    const settings = { ...DEFAULT_RELIEF_SETTINGS, view: 'slope' as const, exaggeration: NaN }
    expect(() => encodeReliefParams({ settings, look: reliefLook('slope') })).toThrow(/number/)
  })
})
