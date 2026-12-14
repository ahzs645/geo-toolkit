import type { PosterDataSource } from './posterStyle'
import { WILLOW_BAY_CENTER } from './willowBay'

export interface PosterCity {
  id: string
  name: string
  subtitle: string
  center: [number, number]
  zoom: number
  source: PosterDataSource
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
  },
  {
    id: 'vancouver',
    name: 'Vancouver',
    subtitle: 'British Columbia, Canada',
    center: [-123.115, 49.265],
    zoom: 11.4,
    source: 'openfreemap',
  },
  { id: 'paris', name: 'Paris', subtitle: 'France', center: [2.3488, 48.8566], zoom: 11.8, source: 'openfreemap' },
  { id: 'tokyo', name: 'Tokyo', subtitle: 'Japan', center: [139.7454, 35.6812], zoom: 11.4, source: 'openfreemap' },
  {
    id: 'new-york',
    name: 'New York',
    subtitle: 'United States',
    center: [-73.9855, 40.7484],
    zoom: 11.6,
    source: 'openfreemap',
  },
  {
    id: 'london',
    name: 'London',
    subtitle: 'United Kingdom',
    center: [-0.1181, 51.5098],
    zoom: 11.6,
    source: 'openfreemap',
  },
  {
    id: 'amsterdam',
    name: 'Amsterdam',
    subtitle: 'Netherlands',
    center: [4.8952, 52.3702],
    zoom: 12.4,
    source: 'openfreemap',
  },
  {
    id: 'barcelona',
    name: 'Barcelona',
    subtitle: 'Spain',
    center: [2.1734, 41.3851],
    zoom: 12.2,
    source: 'openfreemap',
  },
  {
    id: 'cape-town',
    name: 'Cape Town',
    subtitle: 'South Africa',
    center: [18.4241, -33.9249],
    zoom: 11.4,
    source: 'openfreemap',
  },
]
