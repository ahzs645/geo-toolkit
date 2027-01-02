export * from './rasterClassGrid.js'
export * from './pngPixels.js'
// Optional deck.gl rendering is supported at /grids/map-raster-grid.
// Keep this entry point usable without installing any map or React peers.
export * from './hillshade.js'
export * from './rasterValues.js'
export * from './writeGeoTiff.js'
export * from './bandCombinations.js'
export * from './georeference.js'

export { aggregatePointGrid } from './point-grid.js'
export type { PointGrid } from './point-grid.js'
export * from './terrainDisplay.js'
export * from './terrainPosition.js'
export * from './elevationProfile.js'
export {
  MAX_CATCHMENT_CELLS,
  cloneDrainageSurface,
  drainageCellCentre,
  drainageCellIndexAt,
  type DrainageGrid,
  type DrainageSurface,
  type DrainageCoordinate,
  type DrainageToLonLat,
} from './drainageGrid.js'
export * from './drainage.js'
export * from './drainageCatchments.js'
