// Public layer exports; implementations live in focused modules.
export type {
  MapFeatureId,
  MapStyleExpression,
  MapStyleValue,
  MapFeatureModifiers,
  MapFeatureClickEvent,
  MapFeatureProperties,
  MapFeatureClickHandler,
  MapFeatureHtml,
} from './layers/types.js'
export { mapLayerCards } from './layers/hover-arbiter.js'
export { MapExtrusionLayer, type MapExtrusionLayerProps } from './layers/extrusion.js'
export { MapFillLayer, type MapFillLayerProps } from './layers/fill.js'
export { syncFeatureState, type MapFeatureStateById } from './map-feature-state.js'
export { MapCircleLayer, type MapCircleLayerProps } from './layers/circle.js'
export { MapLineLayer, type MapLineLayerProps } from './layers/line.js'
export { MapSymbolLayer, type MapSymbolLayerProps, type MapSymbolAnchor } from './layers/symbol.js'
export { MapLabelLayer, type MapLabelLayerProps } from './layers/label.js'
export { MapGeoJsonLayer, type MapGeoJsonLayerProps } from './layers/geojson.js'
export {
  MapCanvasLayer,
  MapImageLayer,
  boundsToQuad,
  type MapCanvasLayerProps,
  type MapImageLayerProps,
  type MapImagePixels,
  type MapQuadCoordinates,
  type MapRasterQuadStyle,
} from './layers/canvas.js'
export { MapRasterLayer, type MapRasterLayerProps } from './layers/raster.js'
export { MapLayerEffect, type LayerWindow, type MapLayerEffectProps } from './layers/layer-effect.js'
export {
  MapOpenBasemap,
  BASEMAP_HANDOFF_MS,
  type MapOpenBasemapProps,
  type OpenBasemapStatus,
} from './layers/open-basemap.js'
export { MapTerrain, type MapTerrainProps } from './layers/terrain.js'
export { MapPointCloud, type MapPointCloudProps } from './layers/point-cloud.js'
export { MapPointScene, type MapPointSceneProps } from './layers/point-scene.js'
export { MapSolidLayer, type MapSolid, type MapSolidLayerProps, type SolidsPlacing } from './layers/solids.js'
export { MapGroundSurface, type GroundSurfaceStatus, type MapGroundSurfaceProps } from './layers/ground-surface.js'
export { MapHeatmapLayer, type MapHeatmapLayerProps } from './layers/heatmap.js'
export type { ZoomStops, ColorStops } from './layers/heatmap.js'
export { heatPeak, type HeatPoint } from './layers/heat-peak.js'
export {
  MapPieClusterLayer,
  type MapPieClusterLayerProps,
  type PieClusterPointProperties,
} from './layers/pie-cluster.js'
export { MapPmtilesFillLayer, type MapPmtilesFillLayerProps } from './layers/pmtiles-fill.js'
export {
  MapHatchLayer,
  hatchAnchor,
  HATCH_TILE_PROTOCOL,
  DEFAULT_HATCH_MAX_ZOOM,
  type MapHatchLayerProps,
  type MapHatchStatus,
} from './layers/hatch.js'
export { HATCH_WORKER_MAX_RESTARTS } from './layers/hatch-tile-renderer.js'
export { MapGrowingInkLayer, type MapGrowingInkLayerProps } from './layers/growing-ink.js'
export {
  GROWING_STAMP_BYTES,
  type GrowingInkStatus,
  type GrowingMarks,
  type GrowingMarksTile,
  type StampSheet,
} from './layers/growing-ink-renderer.js'
export { MapPolygonLabels, type MapPolygonLabelsProps } from './layers/polygon-labels.js'
export { inLayerZoomRange, type MapLayerZoomRange } from './layers/zoom.js'
export {
  MapTerrainAnalysis,
  TerrainAnalysisLegend,
  DEFAULT_TERRAIN_ANALYSIS_MIN_ZOOM,
  TERRAIN_ANALYSIS_OVERZOOM,
  TERRAIN_SHADE_NOW_STEP_MS,
  type MapTerrainAnalysisProps,
  type TerrainAnalysisLegendProps,
} from './layers/terrain-analysis.js'
export {
  TERRAIN_ANALYSIS_PROTOCOL,
  TERRAIN_ANALYSIS_KINDS,
  TERRAIN_ANALYSIS_SHADE_MARGIN_TILES,
  terrainAnalysisTileUrl,
  parseTerrainAnalysisTileUrl,
  terrainAnalysisTilePlan,
  terrainAnalysisMargins,
  type ReliefStretch,
  type ReliefTileParams,
  type TerrainAnalysisDem,
  type TerrainAnalysisTileParams,
} from './layers/terrain-analysis-tiles.js'
export {
  MapRelief,
  ReliefLegend,
  useReliefStretch,
  DEFAULT_RELIEF_MIN_ZOOM,
  type ReliefStretchOptions,
  type MapReliefProps,
  type ReliefLegendProps,
} from './layers/relief.js'
export { HydrologyLayer, type HydrologyLayerProps } from './layers/hydrology.js'
export { MapNetworkWave, type MapNetworkWaveProps } from './layers/network-wave.js'
