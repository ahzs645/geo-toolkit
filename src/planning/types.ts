import type { FloorUse } from './program.js'

/** Geographic footprints use WGS84 longitude/latitude. Null means the source supplied no value. */
export interface SiteBuilding {
  id: string
  name: string
  geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon
  heightM: number | null
  floors: number | null
  use: string | null
  source: string
  groundM?: number | null
  year?: number | null
  floorUses?: FloorUse[]
}

/** Retain the original geometry while accounting for its intersection with a study area. */
export interface StudyBuilding extends SiteBuilding {
  footprintM2: number
}
