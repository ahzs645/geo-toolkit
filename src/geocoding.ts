/* Places by address or name, from public services that a page may ask without a key. */

export type FoundPlace = {
  name: string
  lng: number
  lat: number
  /** What was found, such as `street` or `city`. */ kind: string
  /** How well it fits, 0 to 100, where the service says so. */ score?: number
}
export type Locator = {
  id: string
  name: string
  /** What the service asks to be shown with its answers. */
  credit: string
  find(text: string, options?: { limit?: number; signal?: AbortSignal; fetch?: typeof fetch }): Promise<FoundPlace[]>
}

async function answer(
  name: string,
  url: string,
  { signal, fetch: ask = fetch }: { signal?: AbortSignal; fetch?: typeof fetch },
): Promise<unknown> {
  const reply = await ask(url, { ...(signal ? { signal } : {}), headers: { Accept: 'application/json' } }).catch(
    (error: unknown) => {
      if (signal?.aborted) throw error
      throw Error(`${name} could not be reached.`)
    },
  )
  if (!reply.ok) throw Error(`${name} did not answer (${reply.status}).`)
  return reply.json()
}
const place = (lng: unknown, lat: unknown) => {
  const at = [Number(lng), Number(lat)]
  return at.every(Number.isFinite) && Math.abs(at[0]) <= 180 && Math.abs(at[1]) <= 90
    ? { lng: at[0], lat: at[1] }
    : null
}

type BcAnswer = {
  features?: {
    geometry?: { coordinates?: unknown[] }
    properties?: { fullAddress?: string; score?: number; matchPrecision?: string }
  }[]
}
/** Below this the service has only found some other place in the province. */
const leastScore = 60
/** The Province of British Columbia's address geocoder. */
export const bcAddressLocator: Locator = {
  id: 'bc',
  name: 'BC Address Geocoder',
  credit: 'Province of British Columbia',
  async find(text, { limit = 5, ...how } = {}) {
    const query = new URLSearchParams({
      addressString: text,
      maxResults: String(limit),
      minScore: String(leastScore),
      outputSRS: '4326',
      echo: 'false',
      brief: 'false',
    })
    const { features = [] } = (await answer(
      this.name,
      `https://geocoder.api.gov.bc.ca/addresses.json?${query}`,
      how,
    )) as BcAnswer
    return features.flatMap(({ geometry, properties: p }) => {
      const at = place(geometry?.coordinates?.[0], geometry?.coordinates?.[1])
      return at && p?.fullAddress && (p.score ?? 0) >= leastScore
        ? [
            {
              ...at,
              name: p.fullAddress,
              kind: (p.matchPrecision ?? '').toLowerCase().replace(/_/g, ' '),
              score: p.score,
            },
          ]
        : []
    })
  },
}

type OsmAnswer = { display_name?: string; lon?: string; lat?: string; addresstype?: string; type?: string }[]
/** OpenStreetMap's Nominatim, for places everywhere. Its rules: one search at a time, made by a person, not while they type. */
export const openStreetMapLocator: Locator = {
  id: 'osm',
  name: 'OpenStreetMap',
  credit: '© OpenStreetMap contributors',
  async find(text, { limit = 5, ...how } = {}) {
    const query = new URLSearchParams({ q: text, format: 'jsonv2', limit: String(limit) })
    const found = (await answer(this.name, `https://nominatim.openstreetmap.org/search?${query}`, how)) as OsmAnswer
    return (Array.isArray(found) ? found : []).flatMap((p) => {
      const at = place(p.lon, p.lat)
      return at && p.display_name
        ? [{ ...at, name: p.display_name, kind: (p.addresstype ?? p.type ?? '').replace(/_/g, ' ') }]
        : []
    })
  },
}
export const publicLocators: readonly Locator[] = [bcAddressLocator, openStreetMapLocator]
