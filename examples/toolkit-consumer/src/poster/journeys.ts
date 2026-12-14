/**
 * Journeys on the poster: imported activities, planned routes and GPS recordings. Search uses
 * Photon (OpenStreetMap geocoding by Komoot), routes FOSSGIS's OSRM servers; both are free and
 * keyless. Journeys are kept in this browser's IndexedDB only.
 */
import type { Track } from '@pgmaps/geo-toolkit/calculations'

export type JourneyKind = 'imported' | 'planned' | 'recorded'
export type TravelMode = 'foot' | 'bike' | 'car'

export const TRAVEL_MODES: readonly { id: TravelMode; label: string }[] = [
  { id: 'foot', label: 'Walk' },
  { id: 'bike', label: 'Bike' },
  { id: 'car', label: 'Drive' },
]

export interface Journey {
  id: string
  name: string
  kind: JourneyKind
  /** The activity type, such as `running`. */
  type?: string
  track: Track
  color: string
  visible: boolean
  createdAt: number
  /** A planned route's estimate from the router. */
  estimate?: { distanceM: number; durationS: number; mode: TravelMode }
}

/** At most this many journeys are drawn at once. */
export const MAX_VISIBLE_JOURNEYS = 4

export const ROUTE_COLOURS = ['#d1495b', '#2e86de', '#f2a541', '#3bb273', '#8e5cc2', '#111418', '#ffffff'] as const

export function newJourneyId() {
  return `j-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export interface Place {
  name: string
  /** Name with its region and country. */
  label: string
  center: [number, number]
  /** [west, south, east, north] when the place has an extent. */
  bounds?: [number, number, number, number]
  kind: string
  country?: string
}

interface PhotonFeature {
  geometry: { coordinates: [number, number] }
  properties: {
    name?: string
    street?: string
    housenumber?: string
    city?: string
    state?: string
    country?: string
    type?: string
    osm_value?: string
    extent?: [number, number, number, number]
  }
}

/** Places matching `query`, nearest `near` first; `cities` keeps to towns and cities. */
export async function searchPlaces(
  query: string,
  options: { near?: [number, number]; cities?: boolean; signal?: AbortSignal } = {},
): Promise<Place[]> {
  const text = query.trim()
  if (text.length < 2) return []
  const url = new URL('https://photon.komoot.io/api/')
  url.searchParams.set('q', text)
  url.searchParams.set('limit', '6')
  url.searchParams.set('lang', 'en')
  if (options.near) {
    url.searchParams.set('lon', options.near[0].toFixed(4))
    url.searchParams.set('lat', options.near[1].toFixed(4))
  }
  if (options.cities)
    for (const value of ['city', 'town', 'village']) url.searchParams.append('osm_tag', `place:${value}`)
  const response = await fetch(url, { signal: options.signal })
  if (!response.ok) throw new Error('Search is unavailable. Choose a point on the map instead.')
  const data = (await response.json()) as { features?: PhotonFeature[] }
  return (data.features ?? []).map((feature) => {
    const p = feature.properties
    const street = p.street ? `${p.street}${p.housenumber ? ` ${p.housenumber}` : ''}` : ''
    const name = p.name ?? street ?? p.city ?? 'Unnamed place'
    const label = [
      name,
      street && street !== name ? street : '',
      p.city && p.city !== name ? p.city : '',
      p.state,
      p.country,
    ]
      .filter(Boolean)
      .join(', ')
    const place: Place = { name, label, center: feature.geometry.coordinates, kind: p.osm_value ?? p.type ?? '' }
    if (p.country) place.country = p.country
    if (p.extent) place.bounds = [p.extent[0], p.extent[3], p.extent[2], p.extent[1]]
    return place
  })
}

export interface PlannedRoute {
  coordinates: [number, number][]
  distanceM: number
  durationS: number
}

/** A route between two points by OpenStreetMap's roads and paths. */
export async function planRoute(
  from: [number, number],
  to: [number, number],
  mode: TravelMode,
  signal?: AbortSignal,
): Promise<PlannedRoute> {
  if (from[0] === to[0] && from[1] === to[1]) throw new Error('Choose two different places for your route.')
  const points = [from, to].map((point) => `${point[0].toFixed(6)},${point[1].toFixed(6)}`).join(';')
  const url = `https://routing.openstreetmap.de/routed-${mode}/route/v1/driving/${points}?overview=full&geometries=geojson`
  const timeout = AbortSignal.timeout(20_000)
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout }).catch(
    (error: unknown) => {
      if (error instanceof DOMException && error.name === 'TimeoutError')
        throw new Error('Route planning timed out. Please try again.')
      throw error
    },
  )
  if (!response.ok) throw new Error('Route planning is unavailable. Please try again.')
  const data = (await response.json()) as {
    code: string
    routes?: { geometry: { coordinates: [number, number][] }; distance: number; duration: number }[]
  }
  const route = data.routes?.[0]
  if (data.code !== 'Ok' || !route)
    throw new Error('No route was found between these places. Try points nearer a road or path.')
  return { coordinates: route.geometry.coordinates, distanceM: route.distance, durationS: route.duration }
}

const DATABASE = 'geo-toolkit-poster-studio'
const STORE = 'journeys'

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Device storage is unavailable.'))
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Activity storage could not open.'))
    request.onblocked = () => reject(new Error('Activity storage is blocked. Close other tabs of this page and retry.'))
  })
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(database.transaction(STORE, mode).objectStore(STORE))
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('Device storage failed.'))
    })
  } finally {
    database.close()
  }
}

/** Journeys saved on this device, newest first. */
export async function loadJourneys(): Promise<Journey[]> {
  const all = await withStore<Journey[]>('readonly', (store) => store.getAll() as IDBRequest<Journey[]>)
  return all.sort((a, b) => b.createdAt - a.createdAt)
}

export function saveJourney(journey: Journey) {
  return withStore('readwrite', (store) => store.put(journey))
}

export function deleteJourney(id: string) {
  return withStore('readwrite', (store) => store.delete(id))
}

export function formatDistance(metres: number) {
  return metres >= 1000 ? `${(metres / 1000).toFixed(metres >= 100_000 ? 0 : 2)} km` : `${Math.round(metres)} m`
}

export function formatDuration(ms: number) {
  const total = Math.round(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return hours
    ? `${hours} h ${String(minutes).padStart(2, '0')} min`
    : `${minutes} min ${String(seconds).padStart(2, '0')} s`
}

/** km/h, or a pace for runs and walks. */
export function formatSpeed(metresPerSecond: number, type?: string) {
  if (!(metresPerSecond > 0)) return '—'
  if (type && /run|walk|hik/i.test(type)) {
    const secondsPerKm = 1000 / metresPerSecond
    return `${Math.floor(secondsPerKm / 60)}:${String(Math.floor(secondsPerKm % 60)).padStart(2, '0')} /km`
  }
  return `${(metresPerSecond * 3.6).toFixed(1)} km/h`
}
