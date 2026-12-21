import type { PosterDataSource } from './posterStyle'
import { WILLOW_BAY_CENTER } from './willowBay'

export interface PosterCity {
  id: string
  name: string
  subtitle: string
  center: [number, number]
  zoom: number
  source: PosterDataSource
  /** IANA time zone, for the sun and moon times. */
  timeZone: string
  /** Searched places have an estimated zone (from longitude). */
  approximateZone?: boolean
}

/** Willow Bay works offline; the others read OpenStreetMap tiles from OpenFreeMap. */
export const POSTER_CITIES: readonly PosterCity[] = [
  {
    id: 'willow-bay',
    name: 'Willow Bay',
    subtitle: 'A fictional harbour town',
    center: WILLOW_BAY_CENTER,
    zoom: 11.6,
    source: 'willow-bay',
    timeZone: 'Europe/London',
  },
  {
    id: 'vancouver',
    name: 'Vancouver',
    subtitle: 'British Columbia, Canada',
    center: [-123.115, 49.265],
    zoom: 11.4,
    source: 'openfreemap',
    timeZone: 'America/Vancouver',
  },
  {
    id: 'paris',
    name: 'Paris',
    subtitle: 'France',
    center: [2.3488, 48.8566],
    zoom: 11.8,
    source: 'openfreemap',
    timeZone: 'Europe/Paris',
  },
  {
    id: 'tokyo',
    name: 'Tokyo',
    subtitle: 'Japan',
    center: [139.7454, 35.6812],
    zoom: 11.4,
    source: 'openfreemap',
    timeZone: 'Asia/Tokyo',
  },
  {
    id: 'new-york',
    name: 'New York',
    subtitle: 'United States',
    center: [-73.9855, 40.7484],
    zoom: 11.6,
    source: 'openfreemap',
    timeZone: 'America/New_York',
  },
  {
    id: 'london',
    name: 'London',
    subtitle: 'United Kingdom',
    center: [-0.1181, 51.5098],
    zoom: 11.6,
    source: 'openfreemap',
    timeZone: 'Europe/London',
  },
  {
    id: 'amsterdam',
    name: 'Amsterdam',
    subtitle: 'Netherlands',
    center: [4.8952, 52.3702],
    zoom: 12.4,
    source: 'openfreemap',
    timeZone: 'Europe/Amsterdam',
  },
  {
    id: 'barcelona',
    name: 'Barcelona',
    subtitle: 'Spain',
    center: [2.1734, 41.3851],
    zoom: 12.2,
    source: 'openfreemap',
    timeZone: 'Europe/Madrid',
  },
  {
    id: 'cape-town',
    name: 'Cape Town',
    subtitle: 'South Africa',
    center: [18.4241, -33.9249],
    zoom: 11.4,
    source: 'openfreemap',
    timeZone: 'Africa/Johannesburg',
  },
]

/** An IANA zone for a longitude when nothing better is known: whole hours from Greenwich. */
export function zoneFromLongitude(lng: number): string {
  const hours = Math.max(-12, Math.min(14, Math.round(lng / 15)))
  // Etc/GMT zones count the other way: Etc/GMT-9 is nine hours ahead of UTC.
  return hours === 0 ? 'UTC' : `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`
}

const city = (
  id: string,
  name: string,
  subtitle: string,
  center: [number, number],
  zoom: number,
  timeZone: string,
): PosterCity => ({ id, name, subtitle, center, zoom, timeZone, source: 'openfreemap' })

/** The holiday card's “surprise city” draws from these and the list above. */
export const SURPRISE_CITIES: readonly PosterCity[] = [
  city('rome', 'Rome', 'Italy', [12.4823, 41.8955], 12, 'Europe/Rome'),
  city('lisbon', 'Lisbon', 'Portugal', [-9.1393, 38.7223], 12.2, 'Europe/Lisbon'),
  city('prague', 'Prague', 'Czechia', [14.4205, 50.0875], 12.4, 'Europe/Prague'),
  city('vienna', 'Vienna', 'Austria', [16.3725, 48.2084], 12, 'Europe/Vienna'),
  city('copenhagen', 'Copenhagen', 'Denmark', [12.5683, 55.6761], 12.2, 'Europe/Copenhagen'),
  city('edinburgh', 'Edinburgh', 'Scotland', [-3.1883, 55.9533], 12.4, 'Europe/London'),
  city('venice', 'Venice', 'Italy', [12.3358, 45.4371], 13, 'Europe/Rome'),
  city('istanbul', 'Istanbul', 'Türkiye', [28.9784, 41.0082], 11.8, 'Europe/Istanbul'),
  city('kyoto', 'Kyoto', 'Japan', [135.7681, 35.0116], 12.2, 'Asia/Tokyo'),
  city('seoul', 'Seoul', 'South Korea', [126.978, 37.5665], 11.4, 'Asia/Seoul'),
  city('singapore', 'Singapore', 'Singapore', [103.8198, 1.29], 11.8, 'Asia/Singapore'),
  city('sydney', 'Sydney', 'Australia', [151.2093, -33.8688], 12, 'Australia/Sydney'),
  city('rio', 'Rio de Janeiro', 'Brazil', [-43.1729, -22.9068], 11.6, 'America/Sao_Paulo'),
  city('mexico-city', 'Mexico City', 'Mexico', [-99.1332, 19.4326], 11.6, 'America/Mexico_City'),
  city('san-francisco', 'San Francisco', 'California, United States', [-122.4194, 37.7749], 12, 'America/Los_Angeles'),
  city('montreal', 'Montréal', 'Québec, Canada', [-73.5673, 45.5017], 12, 'America/Toronto'),
]
