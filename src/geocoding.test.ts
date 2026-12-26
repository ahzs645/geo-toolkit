import { describe, expect, it, vi } from 'vitest'
import { bcAddressLocator, openStreetMapLocator } from './geocoding'

const says = (body: unknown, status = 200) =>
  vi.fn(async (_url: RequestInfo | URL) => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch

describe('geocoding', () => {
  it('reads addresses of the BC service and leaves out poor matches', async () => {
    const feature = (fullAddress: string, score: number, matchPrecision: string) => ({
      geometry: { coordinates: [-122.745, 53.913] },
      properties: { fullAddress, score, matchPrecision },
    })
    const ask = says({
      features: [feature('1100 Main St, Prince George, BC', 99, 'CIVIC_NUMBER'), feature('BC', 20, 'PROVINCE')],
    })
    expect(await bcAddressLocator.find('1100 Main St & 2nd', { fetch: ask })).toEqual([
      { name: '1100 Main St, Prince George, BC', lng: -122.745, lat: 53.913, kind: 'civic number', score: 99 },
    ])
    expect(String(vi.mocked(ask).mock.calls[0][0])).toContain('addressString=1100+Main+St+%26+2nd')
  })
  it('reads places of OpenStreetMap, whose numbers are text', async () => {
    const ask = says([
      { display_name: 'Prince George, Canada', lon: '-122.74', lat: '53.91', addresstype: 'city' },
      { display_name: 'Nowhere' },
    ])
    expect(await openStreetMapLocator.find('Prince George', { fetch: ask })).toEqual([
      { name: 'Prince George, Canada', lng: -122.74, lat: 53.91, kind: 'city' },
    ])
  })
  it('says which service did not answer', async () => {
    await expect(openStreetMapLocator.find('x', { fetch: says({}, 503) })).rejects.toThrow(
      'OpenStreetMap did not answer (503).',
    )
    const down = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(bcAddressLocator.find('x', { fetch: down })).rejects.toThrow(
      'BC Address Geocoder could not be reached.',
    )
  })
})
