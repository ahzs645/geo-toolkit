# Toolkit API guide

`@pgmaps/geo-toolkit` is an ESM TypeScript package. There is no root import:
choose an entry point for the capability you need. PG Maps consumes these same
implementations through local compatibility exports.

## Supported surface

The entry points and named capabilities below are the intended API for new
consumers. Their declarations describe exact callback and data shapes. The
package is currently private at `0.1.0`; this documents the extraction boundary,
not a promise that every historical module is stable.

| Entry point                          | Supported capability                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Additional runtime peers                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `/editing`                           | Planar polygon editing, validation, line buffers, vertex operations, reshape, split, merge and snap, sketch completion and undo history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | None                                                                                                                     |
| `/analysis`                          | Layer overlays that keep attributes (`clipLayer`, `intersectLayers`, `eraseLayer`, `identityLayers`, `unionLayers`, `updateLayer`, `dissolveLayer`); [buffers, summaries and selection by location](#buffers-summaries-and-selection-by-location) (`bufferLayer`, `summarizeWithin`, `relate`, `sizeOf`, unit tables); cruise plot layouts (`cruiseGrid`, `cruiseLine`); neighbouring polygons (`buildQueenContiguity`, `weightsForValues`); grid operations (`slopePercent`, `burnPolygon`, `burnLine`, `distanceToMarked`, `costDistance`, `inverseDistance`, `focal3`, `labelPatches`); contours (`gridContours` for printed sheets, `contourLines` as features at exactly the interval asked for, `contourPolygons` for the areas between them); surface grids and water flow (`fillDepressions`, `conditionDrainageSurface`, `flowDirections`, `flowAccumulation`, `extractStreams`, `routeSurface`)                                                                                                                                                     |
| `/vector-files`, `/bc-albers`        | `createVectorFiles(loadGdal)`: list and read the layers of File Geodatabases, shapefiles, GeoPackages, GeoJSON, KML and zips of them, and write a File Geodatabase; `detectDatasets`, `expandZips`; `lngLatToAlbers`, `albersToLngLat`, `trueNorthAt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | GDAL as WebAssembly, supplied by the application (gdal3.js); not downloaded to read most File Geodatabases               |
| `/archives`                          | 7z files: `isSevenZip`, `sevenZipEntries`, `unpackSevenZip` (LZMA, LZMA2, x86 and delta filters, checked sums, limits, progress, abort); one file out of a zip: `zipEntries`, `unzipEntry`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | None                                                                                                                     |
| `/arcgis-project`                    | `readArcgisProject` (.aprx, .ppkx, .mapx, .mpkx, .lyrx, .lpkx, .pagx as a plain description), `isArcgisFile`, `sourcesNeeded`, `filesOfSource`, `resolvePath`, `plainLook`, `rampColor`, `rampColors`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | None                                                                                                                     |
| `/arcgis-online`                     | `searchItems`, `readItem`, `readItemData`, `itemFile` for the public items of ArcGIS Online and the Living Atlas; `readWebMap` and `readLayerItem` in the terms of `/arcgis-project`; `layerAddress`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | None                                                                                                                     |
| `/file-geodatabase`                  | `FileGeodatabase` (`layerNames`, `rasterNames`, `layer`, `read` with fields, boxes, heights, curve deviation, progress and an abort signal), `blobSource`, `DamagedGeodatabase`, `UnsupportedGeodatabase`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | None                                                                                                                     |
| `/qgis`                              | [QGIS plugins, unmodified](#running-qgis-plugins): `startQgis`, `QgisHost`, `OfferedLayer`, `OfferedRaster`, `readPluginZip`, `readMetadata`, `openGeoTiff`, `canWait`; `/qgis/qt.css`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Pyodide 314 or later, supplied by the application; `maplibre-gl` for the map                                             |
| `/addins`                            | [ArcGIS Pro add-ins without ArcGIS Pro](#reading-arcgis-pro-add-ins): `readDaml` (the ribbon, menus, panes, pages and conditions of a Config.daml), `addInCode` (what the commands do, read from their C# source), `fillAddInText`, `readableId`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/arcpy`                             | [ArcGIS toolboxes without ArcGIS](#reading-and-running-arcgis-toolboxes): `readToolbox`, `sourceCollector`, `repairedToolboxes`, `scan`, `databaseTables`, `supportedBy`, `createToolRunner`, `pythonFiles`; `systemTools`, `toolJob`, `toolPython` for ArcGIS's own tools; `rasterFunctions`, `functionJob`, `readFunctionTemplate`, `writeFunctionTemplate` for its raster functions; `serveTools` in `/arcpy/worker`; `toolPackages` in `/arcpy/vite`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `/catalogue`                         | BC Data Catalogue: `searchCatalogue`, `catalogueRecord`, `readRecord` (licence, audience, `access` and the ways in, best first); `browseServer`, `serviceLayers`, `loadLayer` for the features of a WFS or ArcGIS REST layer in a box; `ServiceError`; `describeLayer`, `createLiveLayer` to read a layer as a map moves; `filterOf`; `browseWms`, `wmsTiles` for a server of pictures; `LayerSource`, `LoadedLayer`, `ServiceAccess`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `/credentials`                       | `createCredentials`: one credential per service origin, in memory (ArcGIS token, OAuth bearer, HTTP basic, API-key header), with an optional gateway and persistence; `arcgisSignIn`, `serviceOrigin`; `Credential`, `CredentialSummary`, `CredentialGateway`, `CredentialPersistence`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `/geocoding`                         | `bcAddressLocator`, `openStreetMapLocator`, `publicLocators`: places by address or name from public services, without a key; `find(text, { limit, signal })`. Search when a person asks, not while they type                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/calculations`                      | `scoreRecords`, `normalizeValues`, coverage, drivers, sensitivity, [polygon and drawing measurements](#local-polygon-geometry), geographic (`haversineKm`, `greatCircleArc`; on the ellipsoid, `/calculations/geodesic` has `geodesicDistance`, `geodesicLength`, `geodesicRingArea`; `geometryBounds`, `featureCollectionBounds`), timeline and join helpers (`crosswalkResolver`, `groupByJoin`, `groupValue`, `joinDiagnostics`, `canEncodeAsArea`); sun and moon (`sunPosition`, `solarEvents`, `skyLightAt`, `moonPhase`, `moonPosition`, `moonTimes`, `zonedTime`, `zonedClock`); GPS tracks (`parseTrackFile`, `parseGpx`, `parseTcx`, `parseFit`, `trackStats`, `trackProgress`, `simplifyTrack`, `trackToGpx`); magnetic declination (`magneticField`, `magneticDeclination`), bearings (`normalizeBearing`, `trueToMagnetic`, `magneticToTrue`, `bearingInReference`, `formatBearing`, `cardinalDirection`) and Munter travel times (`munterHours`, `profileTravelTime`, `calibrateMunterRate`, `formatDuration`); their configuration/result types | None                                                                                                                     |
| `/planning`                          | Local sites, building metrics, floor uses, timelines, transforms and sections, sightlines, clipped line lengths, sun angles, solar days, shadow sweeps and street cross-sections                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | None                                                                                                                     |
| `/index-lab`                         | Index Lab state/results, normalization/coverage and spatial/derived recipes; their types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | None                                                                                                                     |
| `/index-lab/react`                   | `IndexLab`, `useIndexLabController`, controls, result lists/cards and metric library components                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | React, React DOM                                                                                                         |
| `/scales`                            | `numericDomain`, `resolveContinuousScale`, `spatialCategorySlots`, `resolvePaletteScale`, `samplePalette`, `paletteInterpolator`, `paletteContrast`, color helpers, `createScaleLegend`, `areaRadiusScale`, `cohortRows`; their options and legend types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | None                                                                                                                     |
| `/visualizations`                    | `renderDonutSvg`, `DonutOptions` (count-sized or fixed `radius`, centre `label`, `emphasizedBand`); `layoutDonutRing`, `assignRing`, `ringSlots`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | None                                                                                                                     |
| `/visualizations/react`              | `TimeSeriesChart`, `LineBandChart`, `ScatterPlot`, `ChartViewport`, `XYPlot`, `SizedChart`, `DonutRingMap`, canvas points, `PointScene` (WebGL 2) and typed series/axis contracts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | React, React DOM                                                                                                         |
| `/grids`                             | [Terrain displays, drainage and profiles](#terrain-displays-and-elevation-profiles), `aggregatePointGrid`, `PointGrid`, `decodePngPixels`, `reconstructImageClassGrid`, `rasterGridCellRing`, `hillshadeGrid`; the names and colours of a raster's values: `tiffColorMap`, `auxiliaryValues` (`.aux.xml`), `dbfValues` (`.vat.dbf`), `rasterValueTable` (rows of any table); `writeGeoTiff` (several bands, any type, no-data value, coordinate system, colours); grid constants and data types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | None                                                                                                                     |
| `/grids/map-raster-grid`             | `createRasterGridLayer`, `RasterGridPick`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `@deck.gl/core`, `@deck.gl/geo-layers`, `@deck.gl/layers`                                                                |
| `/point-clouds`                      | [Lidar files](#lidar-point-clouds): `readPointCloud`, `createPointCloudReader`, `servePointClouds`, `readLasHeader`, `filesOfLasd`, `writeLas`; `pointTest`, `presetFilters`, `pointStatistics`, `lasClasses`; `pointSurface`, `surfaceAngles`, `pointPainter`, `pointTiles`, `nearestPoint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `laz-perf`, which the application's worker loads, for LAZ                                                                |
| `/terrain`                           | Terrarium DEM tiles: `ElevationGrid` (bilinear, `NaN` for missing ground), `loadElevationGrid` with an injectable decoder and `createTerrainTileStore`, `createTerrainTileCache`, tile ranges, Web Mercator and pixel conversions, `ElevationSource`, `CanopySource`; DOM-free terrain analysis (`slopeAspectGrid`, `aspectSector`, `shadeGrid`, `sunAngleAt`, `terrainAnalysisRgba`, `terrainAnalysisLegend`, `tileCellSizeMeters`, slope-class and aspect colours); relief views, skyline, landform, water level, ground block and red-cyan pictures                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | None; `slopeAspectGrid` (`method: 'horn'` matches ArcGIS); `testSightline`, `computeViewshed`, `computeCombinedViewshed` |
| `/indoor`                            | `createIndoorDirectory`, `openIndoorMapsDirectory`, `createIndoorRouter`, `indoorLinkFilter`, `floorJourney`, `distanceFromJourney`, `indoorOverview`, `selectIndoorJourney`, `decodeOpenIndoorDrawing`, `projectOpenIndoorPoint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | None                                                                                                                     |
| `/hydrology`                         | `parseHydrologyGeoJSON`, `createStreamSegment`, `createFlowGauge`, `streamElevationProfile`, `isStreamSegment`, `hydrologyLocation`, `hydrologyKey` and feature types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | None                                                                                                                     |
| `/hydrology-analysis`                | `extractDrainage`, `drainageLines`, `cellCenter`, `delineateWatershed`, `annualPeakFrequency`, `steadyInundation`, `screenInfrastructure`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | None                                                                                                                     |
| `/indoor/rendering`                  | `createIndoorScene`, `createIndoorVisitor`, `IndoorSceneOptions`, `IndoorRoomLabels`, `IndoorVisitorOptions`, `IndoorDirections`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `three`                                                                                                                  |
| `/local-scene`                       | `createLocalScene`, `createLocalMesh`, `localFitZoom`, `LocalFrame`, `LocalMeshData`, `LocalSceneOptions` for Y-up scenes in local units                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `three`                                                                                                                  |
| `/eye-level`                         | An eye-level camera standing on a line over terrain: `EyeLevelController` on a structural `EyeLevelMap`, its options, pose and status types; the geometry (`pathFromCoordinates`, `placeAlongPath`, `distanceAlongPath`, `lookAheadOnPath`, `viewRotation`, `fixedLookRotation`, `horizonSafePitch`, `walkStep`, `offsetPosition`, `haversineMeters`, `bearingDegrees`); the frame loop (`startEyeLevelFrameLoop`, `EYE_LEVEL_AWAKE_MS`); a viewer on a plan (`viewerConeFeatures`, `viewerArcPoint`, `viewerBearingTo`, `horizontalFov`, `headingPoint`, `MapViewer`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | None                                                                                                                     |
| `/eye-level/react`                   | `EyeLevelTerrain` (3D terrain from the application's elevation tiles) and `EYE_LEVEL_SKY`; the camera (`useEyeLevelCamera`, `EyeLevelCamera`) and its pose kept for React (`useEyeLevelPose`, `roundPose`); the plan side (`EyeLevelPlanViewer`, `MapViewerCone`, `EyeLevelPlanClickToMove`, `MapHeadingIndicator`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | React, React DOM, MapLibre                                                                                               |
| `/globe`                             | `GlobeMap`, `GlobeMapProps`, `GlobeMarker`, `GlobeArc`, `globeAnchorStyle`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | React and a WebGL browser                                                                                                |
| `/map`                               | `Map`, markers/popups, `MapDonutMarker`, controls, routes, labels, extrusions, layer components, `MapStory` composition, camera/scale helpers (`pointBounds`, `fitMapToPoints`), `resizeMap`, `mapSize` and `groundChanges` (reading a map on every frame and at every `idle`), `ensureRtlTextPlugin`, settled viewport observation, view windows (`useViewWindow`), tile-layer hand-off (`MapRasterHandoff`) and screen-point clustering, `captureMapImage`, `renderMapCanvas` (the map at an exact pixel size, off screen, for prints and wallpapers, with an `overlay` drawn in its projection) and `maxRenderSide`, offline `geojsonBasemapStyle`/`graticuleLines` and shared map style constants                                                                                                                                                                                                                                                                                                                                                         | React, React DOM, MapLibre                                                                                               |
| `/map/persistent-map`                | `PersistentMapProvider`, `PersistentMapHost`, `SharedMap`, `usePersistentMap`, `useMapBasemap`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | React, React DOM, MapLibre                                                                                               |
| `/map/map-deck`                      | Shared deck.gl overlay integration                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | React, React DOM, MapLibre, `@deck.gl/core`, `@deck.gl/maplibre`                                                         |
| `/workspace`                         | `WorkspaceProvider`, `MapSectionLayout`, responsive media hooks and `requestMapSearch`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | React, React DOM                                                                                                         |
| `/ui`                                | Sidebar, list, dialog, feature-card, legend, tab, statistic and control components; `ScaleLegend`; `PlaybackControls`; `MapTimeline`; `Slider` with optional `thumbLabels`; form and numeric-range fields; clipboard controls/state; floating notifications (`NotificationProvider`, `Notification`, `useNotifications`, `NotificationCard`, `createNotificationStore`); `ScrubNumberField` and its pure `snapScrubValue`/`scrubDragValue`/`parseScrubInput` helpers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | React, React DOM                                                                                                         |
| `/projects`                          | Scene/layer types, codecs, repositories, edit history and JSON import/export/share ports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | None                                                                                                                     |
| `/export`                            | `toCsv`, `csvRows`, `csvCell`, `toDxf`, `toWavefrontObj`, `toObjMaterials`, print sheets, `downloadBlob`, `downloadText`, `createZip`, `zipBlob`, `crc32`; `CsvColumn`, `CsvOptions`, `ZipEntry`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | None; downloads need a browser DOM                                                                                       |
| `/format`                            | `formatMeasure`, `formatNumber`, `formatPercent`, currency/date/byte/length/area formatters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | None                                                                                                                     |
| `/layout`                            | Print layouts: `PAGE_SIZES` (ANSI, Architectural, ISO) and `pagePoints`; a legend, scale bar, north arrow and wrapped text (`legendMarks`, `scaleBarMarks`, `northArrowMarks`, `textMarks`) as marks that `pageSvg`, `pagePdf`, `pagesPdf` and `printHtml` draw alike; [map frames, grids, map series](#map-frames-grids-and-map-series)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | None                                                                                                                     |
| `/poster`                            | Posters, wallpapers and social images: size presets (`POSTER_SIZE_PRESETS`, `posterPresetsIn`, `nearestPosterPreset`, `printPixels`), frames (`posterFrame`, `POSTER_LAYOUTS`, including the holiday card) and nine title anchors (`titleAnchor`), typography (`POSTER_FONTS`, `fillTrackedText`, `fitTrackedText`, `formatPosterCoordinates`), `paintPoster`; the exploded layer stack (`layerStackPlacements` for stack, cascade and unfold, `layerStackCss`, `fitLayerStack`, `paintLayerStack`); marks over the map (`paintMarker`, `paintRoute`, `paintOrnament`, `paintMoonPhase`); time-of-day light and weather (`atmosphereLight`, `paintAtmosphere`, `paintWeather`, `seasonalWeather`)                                                                                                                                                                                                                                                                                                                                                             | None; painting needs a 2D canvas                                                                                         |
| `/patterns`                          | Organic hatch fields (`organicHatchStrokes`, `organicHatchTileStrokes`, `organicHatchSvgGroup`; the hatch that grows with a zoom, `growingHatchTile`; patch style `patchHatchStrokes`, `patchHatchTileStrokes`, `patchHatchSvgGroup`), saved recipes (`OrganicHatchRecipe`, `parseOrganicHatchRecipe`, `recipeStrokes`, `ORGANIC_HATCH_PRESETS`), clipped SVG layers (`organicHatchSvgLayer`) and RGBA tiles or chunks (`organicHatchTile`, `organicHatchChunk`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | None                                                                                                                     |
| `/radar`                             | Weather radar, DOM-free: `.pal` colour tables (`parseColourTable`, `colourAt`, `sampleColourTable`), `bunzip2`, NEXRAD Level 3 (`readLevel3`, `level3Value`, `LEVEL3_PRODUCTS`, bucket keys), sweeps on Web Mercator (`rasterizeSweep`, `sweepBox`, `boxCorners`, `colourCodes`), code colours (`codeColours`, `tableCodeColours`, `defaultRadarTable`, `hydrometeorColours`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | None                                                                                                                     |
| `/stories/model/types`               | Native editorial document types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | None; type-only                                                                                                          |
| `/stories/model/validate.mjs`        | `parseEditorialDocument`, `validateEditorialDocument`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | None                                                                                                                     |
| `/stories` and `/stories/components` | `EditorialDocumentRenderer`, `SceneStoryRenderer`, editorial components and diagrams                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | React, React DOM                                                                                                         |
| `/styles.css`, `/stories/styles.css` | Compiled, scoped component and editorial CSS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | None                                                                                                                     |

React and map-engine peers are optional at installation time. Install them when
using a corresponding entry point. Pure calculations, planning, scales, donuts and grid
decoding do not import those peers. Importing `/map` requires a browser-capable
bundler because MapLibre's stylesheet is imported by the module. Deck.gl modules
remain separate from the normal map and pure-grid entry points.

The map modules support MapLibre 5 (from 5.15) and 6. They import MapLibre
through namespace and named imports only, since MapLibre 6 has no default
export. CI typechecks, tests and builds against both majors; to check MapLibre 6
locally, run `npm install --no-save maplibre-gl@^6.0.0`, then `npm run check`,
`npm test` and `npm run build`, and restore with `npm ci`.

MapLibre 6 ships its worker separately. If your bundler moves the main module
away from its worker, provide the worker URL once in your application before
mounting any map. In Vite with MapLibre 6, use the following imports and
enable `vite/client` types in TypeScript.

```ts
import { setWorkerUrl } from 'maplibre-gl'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'

setWorkerUrl(workerUrl)
```

The standalone example imports [its worker setup](examples/toolkit-consumer/src/maplibreWorker.ts) first in each entry point. MapLibre 5 bundles its worker.

Other wildcard subpaths exist so PG Maps' old file paths can reexport the moved
implementations. They are **compatibility surfaces**, not additional supported
APIs. In particular, loader internals/workers, source-ordering helpers, mobile
card stores, raw workspace event dispatch, SVG wedge builders and MapLibre donut
property adapters may change with their containing implementation. Export
presence alone does not make those modules part of the documented API. Prefer
the entry points above; do not import `dist` files or package `src` paths.

## Overlaying layers

`/analysis` has the overlay tools named as in ArcGIS. Each takes layers of GeoJSON
features with a name and returns a feature collection, the features it repaired
and the ones it left out with the reason:

```ts
import { identityLayers } from '@pgmaps/geo-toolkit/analysis'

const { collection, repaired, skipped } = identityLayers(
  { name: 'Blocks', features: blocks },
  { name: 'Reserves', features: reserves },
)
// each piece: { FID_Blocks: 12, NAME: 'A', FID_Reserves: -1, NAME_1: null }
```

- Coordinates are planar and shared by both layers. Give projected metres where
  areas matter. Longitude and latitude also work with
  `{ resolution: DEGREE_RESOLUTION }`, as straight lines between vertices.
- `FID_<layer>` is the feature's `id`, or its position counted from 1, and -1 where
  the layer covers none of a piece. A repeated field name gets `_1`.
- A result keeps the lower of the two dimensions; shapes that only touch share
  nothing. Union and Update take polygons only, and the second layer of Clip,
  Erase and Identity must be polygons.
- Features that overlap others in their own layer stay whole, as in GeoPandas and
  ArcGIS's pairwise tools. ArcGIS's classic Intersect and Union also cut those.
- The checks behind them compared 830 cutblocks and 58 reserve areas with
  GeoPandas: the same pieces, none more than half a square metre apart.

The older `/editing` functions (`clip`, `subtract`, `dissolve`) edit one or two
shapes without attributes. `/analysis/planar` holds the JSTS calls beneath these
tools and is a compatibility surface.

## Buffers, summaries and selection by location

These follow the ArcGIS tools of the same purpose. `coordinates` says whether the
layers are in `'metres'` on a plane or in `'degrees'` of longitude and latitude;
lengths, areas and distances then come from the ground, in metres.

```ts
import { bufferLayer, linearUnits, relate, summarizeWithin } from '@pgmaps/geo-toolkit/analysis'

const near = bufferLayer(
  { name: 'Camps', features: camps },
  { metres: 0.5 * linearUnits.Kilometers, coordinates: 'metres' },
)
const inside = summarizeWithin(
  { name: 'Near', features: near.collection.features },
  { name: 'Plants', features: plants },
  { coordinates: 'metres', unit: 'Hectares', fields: [{ field: 'COVER', statistic: 'mean' }] },
)
// each polygon: { ...its fields, sum_Area_HECTARES: 1.2, Polygon_Count: 3, mean_COVER: 40 }
const { Blocks: ids } = relate({
  coordinates: 'metres',
  relationship: 'Within a distance',
  distance: 100,
  layers: [{ name: 'Blocks', shapes: blocks }],
  selecting: streams, // { id, geometry }
})
```

- A buffer has 32 pieces to a quarter circle, 0.04% less area than a true one.
  It adds `BUFF_DIST` and `ORIG_FID`; `lost` counts polygons a negative distance
  left nothing of. `dissolve` joins them all and drops the fields.
- `summarizeWithin` counts a line's or polygon's sums and means by the share of
  it inside. Minimum and maximum take the value whole. `empty` counts polygons
  with nothing inside; `keepAll: false` leaves them out.
- `relationships` lists the nine names `relate` takes. Places closer than a
  millimetre count as the same. A search distance applies to those that
  `takesDistance` names and is ignored by the rest.
- All three are plain functions on plain data: run them in a worker for large layers.

## Streams and flow gauges

The independent consumer's `/hydrology` example pairs `HydrologyLayer` from
`/map` with `HydrologyReadings` from `/ui`. Import the toolkit stylesheet as for
other map layers. A host supplies data, palette, colours for missing values and
gauges, selection, and any upstream boundary service.

```tsx
import { parseHydrologyGeoJSON } from '@pgmaps/geo-toolkit/hydrology'
import { HydrologyLayer } from '@pgmaps/geo-toolkit/map'
import { HydrologyReadings } from '@pgmaps/geo-toolkit/ui'

// Parse once per file. Place the layer inside a Map and readings in your panel.
const network = parseHydrologyGeoJSON(json)
const layer = (
  <HydrologyLayer
    {...network}
    orderColors={orderColors}
    unknownColor="#64748b"
    gaugeColor={gaugeColor}
    minOrder={1}
    arrows
    selected={selected}
    onSelect={setSelected}
  />
)
const panel = selected && <HydrologyReadings feature={selected} />
```

Use a WGS84 GeoJSON FeatureCollection. Each feature needs a unique string
or finite numeric ID within its layer (`properties.id`, then `feature.id`).
The parser normalizes IDs to strings, rejects duplicate identities and invalid
coordinates, and retains the following optional fields. Both layers accept `name`.

- A LineString runs **upstream to downstream**. Reverse source lines once if
  the source measures away from the outlet. Supply Strahler `order` starting at
  one, `lengthM`, `gradientPct`, `upstreamKm2`, watershed `group`, `routeId` and
  `downstreamMeasureM` where available. The last palette colour covers higher
  orders. Minimum order one includes unknown orders. A higher minimum hides them.
- A Point may supply `levelM`, `dischargeM3s`, a `returnPeriod` label and
  `updatedAt` as an ISO time or epoch milliseconds. A gauge takes click priority
  over a stream. The host decides whether a reading is current and what its
  source-specific return period means.

`onSelect` receives the original normalized feature and the clicked longitude
and latitude for lines, or null for gauges. Use `hydrologyLocation` for a
representative vertex or the actual station. Missing measurements remain null.
`streamElevationProfile` uses each vertex's Z in metres and cumulative
great-circle distance. Missing Z or zero length suppresses the profile.
`StreamElevationProfile` from `/ui` renders it separately if needed.

## Cruise plot layouts

`cruiseGrid` lays plots on a grid over timber types and `cruiseLine` spaces them along lines, both in metres:

```ts
import { cruiseGrid, cruiseLine } from '@pgmaps/geo-toolkit/analysis'
import { trueNorthAt } from '@pgmaps/geo-toolkit/bc-albers'

const { plots, types, origin } = cruiseGrid(blocks, {
  typeField: 'TYPE_ID',
  spacing: [100, 100],
  north: trueNorthAt(x, y),
})
const along = cruiseLine(roads, { distance: 50, perHectare: 2 })
```

A plot up to `edge` metres (5) outside its type counts unless another type holds it. A type with too few plots has
its own spacing brought in by `step` (10 m) down to `closest` (10 m); `types[].short` marks those that still have too
few. These lay plots out; they do not check a layout against a cruise standard.

## ArcGIS Pro projects, maps and layers

`/arcgis-project` reads the files ArcGIS Pro saves and shares: projects (`.aprx`), maps (`.mapx`), layers (`.lyrx`),
layouts (`.pagx`) and packages of them (`.ppkx`, `.mpkx`, `.lpkx`), from 2.x and 3.x. It needs no DOM and no network, so
it can run in a worker, which is best for packages: unpacking takes about a second for 5 MB.

```ts
import { filesOfSource, plainLook, readArcgisProject, sourcesNeeded } from '@pgmaps/geo-toolkit/arcgis-project'

const project = await readArcgisProject(file.name, file, { signal, onProgress: (done, total) => {} })
const map = project.maps.find(({ id }) => id === project.activeMap) ?? project.maps[0]
for (const source of sourcesNeeded([...map.layers, ...map.tables])) {
  // A package brings its data in `files`; for an .aprx alone, ask for the folder and pass its files instead.
  const files = filesOfSource(source, project.files)
}
```

- **A map** has its coordinate system, view, bookmarks, tables and layers. Layers come from the top down with groups
  as `layers` inside a layer; each has its `source`, `joins`, `fields` (alias, hidden), `queries` and `activeQuery`,
  scale range, `transparency` (0 to 100), `blend`, `featureBlend`, `labels` and `renderer`. Basemap layers have `basemap: true`.
- **A scene** (`kind: 'scene'`) has `scene` with its `ground` (sources, exaggeration), `sun` and whether it is `global`. Its
  layers have `heights` (surface, field or expression, offset, unit) and `extrusion`. Units are numbers: 9001 is the metre.
- **A renderer** is `simple`, `unique`, `breaks` (by colour or size), `unclassed` or `heat`, and for rasters `stretch`,
  `rasterBreaks`, `rasterUnique`, `rgb` or `relief`. Others are `{ type: 'other', name }`.
- **A symbol** lists its strokes, fills, hatches, pictures and markers from the top down, in points and with sRGB
  colours. `plainLook(symbol)` gives one fill, line, dash, casing, size and shape for maps that draw simple symbols, the
  marker's outlines for those that are no simple shape, and in `lost` the names of what it leaves out.
- `layeredLook(symbol)` gives the same symbol layer by layer for `MapSymbolLayers` of `/map` and `symbolLayerMarks` of
  `/layout`, with the sizes of its effects, line ends, corners, dashes and marker placements, and again what is `lost`.
- **A layout** is measured in points from the page's upper left corner, its elements from the lowest up and its guides as lines at an `x` or `y`.
- **Paths**: `source.workspace` starts at the package's root, or at the folder of a file that came alone. `filesOfSource`
  looks there first and then for the same geodatabase or file name anywhere.
- Toolboxes that hold tools, notebooks and tasks are named in `items`, documents that cannot be read in `damaged`.
  ArcMap's `.mxd` and `.lyr` are not read. CMYK colours are turned by formula, not by a press profile.

- **A pop-up** (`popup`) has its title, text, fields and Arcade expressions as plain text. A layer without one has the usual pop-up.

`/arcgis-online` finds the public items of ArcGIS Online, without an account or a key, and reads web maps and layers as
the same plain description, so that what opens a map of ArcGIS Pro opens them too:

```ts
import { layerAddress, readItem, readItemData, readWebMap, searchItems } from '@pgmaps/geo-toolkit/arcgis-online'
import { loadLayer, measureLayer } from '@pgmaps/geo-toolkit/catalogue'

const { items } = await searchItems('wildfire', { in: 'living-atlas', types: ['Web Map'], signal })
const item = await readItem(items[0].id, { signal }) // .owner, .credit, .terms, .needs, .page
const { project, credits, left } = await readWebMap(item, await readItemData(item.id, { signal }), { signal })
for (const { name, source } of project.maps[0].layers) {
  const url = source && layerAddress(source) // of a layer with features: undefined for pictures of a map
  if (url) await measureLayer(url, { signal }) // .fields, .count, .extent
  if (url) await loadLayer({ kind: 'arcgis', url }, { epsg: 4326, signal }) // without a box: all of it, up to maxFeatures
}
```

- Look, labels, filter, scales and pop-up come from the web map, else from the layer's item, else from its service.
- `left` names what is not in the description, by layer: layers that need a sign-in, KML and vector tiles, effects,
  clusters. Sizes that grow evenly with a value come out as five classes, and `left` says so.
- Tiles, map images, imagery and WMS layers have `tiles`: a template for `{z}/{x}/{y}` or `{bbox-epsg-3857}`. Esri's own
  basemaps have none, since their terms ask for an account: those under the map only give their names.
- Features inside the web map come as GeoJSON in `project.files`. Show `credit` and `terms` beside an item.
- `refresh` of a layer is how many minutes its map waits before reading it again. `abouts` of what `readWebMap` gives
  holds what each service said of a layer, by its address: pass it to `describeLayer` or `createLiveLayer`, which then don't ask again.
- `needs` says that an item takes a subscription, credits or a sign-in. Nothing here signs in.

To read a layer as a map looks at it rather than copy it, use `createLiveLayer` of `/catalogue`:

```ts
import { createLiveLayer, describeLayer } from '@pgmaps/geo-toolkit/catalogue'

const said = await describeLayer(url, { signal }) // its fields, extent and credit, without counting or reading features
if (said.unreadable) throw said.unreadable
const layer = createLiveLayer({
  url,
  about: said.about,
  dimension: said.dimension,
  key: said.key,
  epsg: 4326,
  where: 'HA > 10',
  onChange: ({ features, whole, count, reading, cut, problem }) => draw(features),
})
layer.look('main map', { box: [-124, 53, -122, 54], zoom: 9 }) // on every move; null once the map doesn't show it
layer.ask('HA > 20') // another query
layer.refresh() // reads again what is in view
layer.dispose()
```

- A layer of up to 5,000 points, 2,000 lines or areas, or 20,000 rows is read once, `whole` and with every corner. A
  larger one is read in squares of the web map grid, with the corners that show at that zoom: don't measure those.
- What is drawn stays until its successor is here, through moves, zooms, `refresh` and failures. A request that no view
  needs any more is stopped, and one site gets at most six at a time.
- `cut` says that there is more in view than was read: a square gives up to 12,000 points or 8,000 lines or areas,
  and fewer where each has a very long row. A square of a WFS or an OGC API with more than that is read in its four parts;
  with more than 3.5 times as many it is counted and not read, as its first few thousand would be a strip that means
  nothing, and what was read from closer by stays under it. `limits` changes these numbers.
- `fields` (and `need(fields)` later) are the only fields that are of use now, for a layer with very many: DataBC's forest
  inventory (VRI) has 190, and a square of it comes ten times sooner without them. A state's `fields` are those that all of
  its features are sure to have. Give the number of the layer's fields as `width`.
- `problem` is why something is not here; it is asked again after 20 seconds.
- A layer of a WFS goes the same way: pass its `LayerSource` to `describeLayer`, and `url`, `typeName` and, where its list
  gave one, `extent` to `createLiveLayer`. With `extent`, a square that must hold far more than can be read is not asked for
  at all: it is `cut` until the map is closer. A WFS sends every corner at any zoom, of which very many are thinned here, and
  dates as days. One without an `OBJECTID` is read whole, up to 20,000 features. A collection of an OGC API goes by `url`
  and `collection`.
- `where` is SQL for either kind. For a WFS `filterOf` writes it as a filter of the standard (FES 2.0, or the older one of WFS 1.1.0 and 1.0.0): comparisons of a
  field with a value, `LIKE`, `IN`, `BETWEEN`, `IS NULL`, `AND`, `OR`, `NOT`. It throws a `RangeError` for anything else,
  such as arithmetic or `UPPER()`; leave `where` out then and filter what was read. Do that too for an OGC API whose
  `about.filters` is false: it can't be asked by a clause, and throws the same.
- Call `look` through `createViewWindowScheduler` of `/map` (or something like it), so that a drag asks some times a second and not on every frame.

`/archives` holds the 7z reader on its own:

```ts
import { unpackSevenZip } from '@pgmaps/geo-toolkit/archives'

const files = await unpackSevenZip(blob, { wanted: (name) => name.endsWith('.csv'), limits: { bytes: 100e6 } })
```

It refuses names that lead out of the archive and more than `limits` (2 GB, 100,000 files), and says so by name when an
archive is encrypted or packed with a method it lacks (PPMd, BZip2, BCJ2).

## Reading GIS files in the browser

`/vector-files` reads what `ui/picked-files` picks up, without a server. The application supplies GDAL,
because it serves GDAL's files; with Vite and gdal3.js:

```ts
import { createVectorFiles, detectDatasets, expandZips } from '@pgmaps/geo-toolkit/vector-files'

const gis = createVectorFiles(async () => {
  const [{ default: init }, js, data, wasm] = await Promise.all([
    import('gdal3.js'),
    import('gdal3.js/dist/package/gdal3.js?url'),
    import('gdal3.js/dist/package/gdal3WebAssembly.data?url'),
    import('gdal3.js/dist/package/gdal3WebAssembly.wasm?url'),
  ])
  return init({ paths: { js: js.default, data: data.default, wasm: wasm.default } })
})
const datasets = await expandZips(detectDatasets(files, 'input'))
const layers = await gis.listLayers(datasets, datasets[0])
const blocks = await gis.readLayer(datasets, datasets[0], layers[0].name, { fields: [] })
```

Layers come back in BC Albers metres (`targetEpsg` for another system), ready for the overlays above; true curves
become short straight segments. `LayerInfo.hasZ` says that a layer's shapes can have heights: they are left out unless
`heights: true` asks for them. `writeGeodatabase` writes the heights that are there, or an empty feature class for them
with `heights: true`.

A GeoJSON or KML layer can mix points, lines and polygons. `LayerInfo.kinds` then says how many of each it holds;
polygons and multipolygons together are one kind, and `geometryType` says so. Read a truly mixed layer one kind at a
time with `readLayer(…, { fields: [], dimension: 2 })`. `listRasters(dataset)` names the rasters of a File Geodatabase;
`describeRaster` says what one is, and `rasterGeoTiff` gives it whole as a GeoTIFF. `listUnread(dataset)` names the
layers that `listLayers` leaves out, such as compressed ones, and says why.

`LayerInfo.extent` is the extent the file gives for the layer in the layer's own coordinates: enough to choose
`targetEpsg` by before reading it.

File Geodatabases are read by the toolkit's own reader, so `load` is not called for them unless the layer needs
something it leaves to GDAL: a change of datum (it knows NAD83 and WGS84 in degrees, UTM, BC Albers and web
Mercator), a 3D surface, or a shape it cannot decode. Other formats and `writeGeodatabase` always use GDAL.
Binary and raster attributes of a layer are left out.

Annotation (ArcGIS Pro's, not ArcMap's) is a layer of polygons, one round each text, with `annotation` in its
`LayerInfo`: the `referenceScale` at which `FontSize` is the size in points, and the `symbols` that `SymbolID` names. Its
features' `Element` is the JSON of an `AnnotationElement`: the angle, colour, halo and leading that no attribute has and,
for text along a curve, the `path` it stands on, in the same coordinates as the polygons. `gdb.read(name, { annotation:
true })` gives the same.

`/file-geodatabase` is that reader on its own, for heights, progress, a finer or coarser curve deviation, or
coordinates exactly as stored:

```ts
import { blobSource, FileGeodatabase } from '@pgmaps/geo-toolkit/file-geodatabase'

const gdb = new FileGeodatabase(new Map(files.map((file) => [file.name, blobSource(file)])))
const { wkid, featureCount } = await gdb.layer('Blocks')
const { features, unreadable } = await gdb.read('Blocks', { fields: ['NAME'], boxes: [box], heights: true })
```

Raster datasets are read too, cell for cell as stored:

```ts
const dem = await gdb.raster('slope') // size, pixel type, compression, place, wkid, wkt, attribute table
const { bands } = await gdb.readRaster('slope') // { bands: [2], level: 1 } for one band of a pyramid level
const { values, known } = bands[0] // row by row from the top; known is 0 where a cell has no value
```

Every pixel type is read, plain, LZ77, JPEG and JPEG 2000 (the last two with 8 bits to a cell, to within 1 of what other
decoders give where the compression loses detail). `gdb.rasterNames()` also names mosaics and raster catalogues, which
`raster` refuses with an `UnsupportedRaster` that says what they are, as it does an unknown compression. A colour map kept
inside the geodatabase is not read; colours in the attribute table (Red, Green, Blue) are.
Check `unreadable`: those features are returned without a shape. Tables the geodatabase does not list itself (a
network dataset's or a raster's internal ones) are not shown. Layers compressed in ArcGIS Pro (`.cdf`) must be
uncompressed there first; `UnsupportedGeodatabase` says so. Dates have no time zone, as stored.

Fields of a File Geodatabase also carry what the file says about them: `alias`, `length`, the type as `stored`
(a short integer from a long one), `domain`, the descriptions of its coded values, or `range`, the least and the most
allowed, `default`, what a new feature gets, and `required` where the field may not be empty. The layer itself carries,
where the geodatabase has them, `alias`, `subtypes` (the field, the default code and each subtype with the domains and
defaults it has instead of the fields' own), `tracking` (the editor tracking fields) and `rules` (attribute rules with
their Arcade expressions, which nothing here runs). `domains` lists every domain of the geodatabase, used or not:
`gdb.domains()` with the reader itself, `LayerInfo.domains` with `/vector-files`. `metadata` is the item description
(title, tags, summary, description, credits, use limits) as plain text; `readItemMetadata(xml)` reads it from a
`.shp.xml` too.

### Text files and Excel tables

`/table-files` reads tables without shapes: text split by commas, tabs, semicolons or bars, and `.xlsx` or `.xlsm`
workbooks. The first row names the fields, as a geodatabase would (`2010 pop` becomes `F2010_pop`, with the
heading kept as `alias`).

```ts
import { decodeText, openWorkbook, readTextTable } from '@pgmaps/geo-toolkit/table-files'

const { fields, rows } = readTextTable(decodeText(new Uint8Array(await file.arrayBuffer())))
const workbook = await openWorkbook(file)
const sheet = await workbook.read(workbook.sheets[0])
```

Every value counts towards a field's type. Numbers with leading zeros or over 16 digits stay text, and so do dates
written with slashes when the day and the month cannot be told apart. In a workbook, mixed columns are text and
formulas give the values Excel saved. `coordinateFields(fields)` suggests which fields hold x, y and z.

### Lidar point clouds

`/point-clouds` reads LAS 1.0 to 1.4, point formats 0 to 10, and LAZ without waveforms (a COPC file is a LAZ file), into
columns of numbers. Unpacking takes [laz-perf](https://github.com/hobuinc/laz-perf) (Apache 2.0), which the application's worker loads:

```ts
// las.worker.ts
import { servePointClouds, type LazPerf } from '@pgmaps/geo-toolkit/point-clouds'
import { createLazPerf } from 'laz-perf/lib/worker/index.js'
import wasm from 'laz-perf/lib/worker/laz-perf.wasm?url'

servePointClouds({ laz: () => createLazPerf({ locateFile: () => wasm }) as unknown as Promise<LazPerf> })
```

```ts
const read = createPointCloudReader(() => new Worker(new URL('./las.worker.ts', import.meta.url), { type: 'module' }))
```

- A point takes 17 bytes, 20 with colours, and `pointLimit` (40 million) is the most that open together. GPS time, scan
  angle, flight line, waveforms and extra bytes are not kept. Files read together go on the first one's scale and have to
  share its coordinate system, which is `cloud.system`: an EPSG code or WKT for `/coordinate-systems`, with the unit of heights.
- `filesOfLasd(bytes)` names the files that a LAS dataset lists. Esri doesn't publish the format, so it looks for the
  paths in it.
- `PointFilter` says which classes, returns, flags and heights count, as a LAS dataset layer's filter does. `presetFilters`
  has All Points, Ground, Non Ground and First Return. `pointTest(cloud, filter)` is the test for one point.
- `pointStatistics(cloud)` counts by class, return and flag, with heights and intensities.
- `writeLas(cloud, options)` writes LAS 1.4 or older, not LAZ.
- `pointSurface(cloud, { passes })` is a grid of mean heights to look at, and `surfaceAngles` its slope or aspect. For a
  raster to measure, run LAS Dataset To Raster of `/arcpy`.

`MapPointCloud` (from `/map`) draws one, thinned evenly past `limit` points in view. Each point is at its height: on a
tilted map the cloud stands up, with its lowest point on the ground. Over
terrain heights are above the sea; `offset` moves a cloud whose heights are not, and `exaggeration` stretches them.

```tsx
<MapPointCloud cloud={cloud} toLngLat={system.toLngLat} zMetres={1} paint={paint} passes={passes} size={2} />
```

`MapPointScene` (from `/map`) draws the scene of `PointScene` on a map, with the same renderer and the same props for
points, voxels, lines, triangles, edge shading and picking. Use it for a plot or a tile to be studied in place, and
`MapPointCloud` for a whole survey. `toLngLat` turns local metres into a place, and must be stable. With `aboveGround`
heights count from the map's own drawn terrain, so the scene follows a slope without another download; otherwise they
are above the sea. `lift` raises everything, in metres.

```tsx
<Map center={place.lngLat} maxPitch={80}>
  <MapTerrain id="plot" dem={MAPTERHORN_DEM} terrain />
  <MapPointScene
    positions={positions}
    colors={colors}
    bounds={bounds}
    toLngLat={place.toLngLat}
    aboveGround
    eyeDomeLighting
    camera={camera}
    onCameraChange={setCamera}
    onPick={setPicked}
  />
</Map>
```

`camera` is a `SceneCamera`, so one set of buttons can drive both views: the map goes to each new one and reports its
own moves through `onCameraChange`. The map's camera cannot go below the ground. `ref` is a `PointSceneHandle`
(`capture`, `project`, `scaleOf`), and `onError` tells when the layer cannot be drawn.

### Survey checks and COPC block indexes

`/point-clouds` provides read-only checks for a survey. Pass `groundCoverage` the
measured and interpolated cell counts and the observed footprint. A cell outside
the footprint contributes to none of the three categories. For an older product
with only a combined supported percentage, the missing count stays unknown.
`groundCoverageFromGrids(distance, terrain)` takes aligned arrays with no-data
mapped to NaN. A finite non-negative distance marks the observed footprint.
Zero distance and finite terrain indicate a measured cell. A positive distance
and finite terrain indicate interpolation. Missing terrain inside the footprint
is a gap, including when a distance was recorded there.

`surveyPlan(evidence, goal)` returns ordered checks and steps for `terrain`,
`canopy`, `buildings` or `streaming`. Give it only known evidence. `surveyClasses`
checks the full class histogram against the point count. A header or thinned
preview alone cannot establish which classes are absent.

`parseCopcIndex(json)` reads version 1 per-sheet and regional block manifests.
Each source has a SHA-256, point count, CRS and a complete set of disjoint
grid entries. Each entry identifies original points by source SHA-256 and
zero-based `original_row`. The reader checks names, totals, grid bounds and
identity declarations before opening any block. `matchCopcFiles(index, files)`
matches a local subset by relative path and size. `checkCopcBlock(block, header)`
checks COPC, count, size, extent and the declared EPSG codes. This bounded
check cannot authenticate the bytes or verify every row. Keep the source and
verify full checksums and point identity when publishing derivatives.

### Mesh export and 3D Tiles

`/model3d` contains a local, Z-up mesh model and binary glTF 2.0 writer.
`writeGlb(model, generator?)` returns bytes with Y up, one named node for
each part and origin, metre units, placement and notes in the root extras.
The model builder supplies sRGB colours. Textures and normals are optional.
Set a part's `opacity` between zero and one. It defaults to one. A texture's
`useAlpha` enables image transparency, and `tint` multiplies the texture by
the part colour in linear light. Parts can share the same image bytes.
`orient(axis, x, y, z)` returns local Z-up coordinates unchanged for `'Z'`
or rotates them to `[x, z, -y]` for `'Y'`. Apply it to normals as well as positions.
For a dependency on only the writer or mesh types, use `/model3d/glb` or
`/model3d/model`.

`cityJsonSolids(text, options)` reads CityJSON 2.0 sequences in a projected
metre CRS with a quantizing transform. Supply `name`, a grid `origin`, a
string `lod`, a surface `color` function and optionally `attributes` and a
`selected` set of feature IDs. Each selected feature must have a single-shell
Solid at that level with surface semantics. The reader triangulates holes,
checks directed edge pairs, and computes bounds from decoded coordinates.
Paired edges do not prove a real building or rule out self-intersections.

`modelTiles(model, options)` groups flat-shaded parts by `objectId` into a
single level of 3D Tiles 1.1. The caller supplies `cellMetres`, an `anchor`
and a `geographic(x, y, z, part)` transformation from local model coordinates
to WGS84 longitude, latitude and ellipsoid height. Document any display-only
offsets in `placement`. The result holds `tileset` for serialization as
`tileset.json` and a map of relative GLB filenames to byte-producing functions.
No reprojection or vertical datum conversion is assumed by the writer.

Import `MapModelTiles` from `/map/map-model-tiles` inside a toolkit map with
the optional deck.gl peers installed. Give it a unique `id`, the stable
`tiles` result and optional `enabled`, `onProgress(loaded, total)` and
`onError(message)`. Its deck.gl layer requests the local leaves in view.
The reader serves only the supplied manifest and its registered GLBs in memory.
The host owns downloads, persistent storage and any external publication.

### Coordinate systems

`coordinateSystem(epsgOrWkt)` from `/coordinate-systems` turns coordinates into and out of longitude and latitude,
for the codes in `knownSystems`, the State Plane zones of the United States, some national, provincial and state grids and continental
projections besides (by EPSG code or Esri's own), or the `wkt` of a layer. Its `definition` is for proj4. It makes no datum shift that needs a grid file.
`mapPositions(geometry, project)` moves a whole shape. `systemFromGeoKeys(keys)` works out the system of a GeoTIFF that
spells it out key by key in place of a code (Albers, Lambert, Transverse Mercator and the like, in metres or feet), or
null where it cannot.

## Joins, statistics and sizes in tables

All from `/analysis`, on plain rows:

```ts
import { geometryAttribute, matchTables, pointsFromTable, summaryStatistics } from '@pgmaps/geo-toolkit/analysis'

const { records, matched } = matchTables({ rows: blocks, field: 'ZONE' }, { rows: zones, field: 'CODE' })
const { names, rows } = summaryStatistics(blocks, { cases: ['ZONE'], fields: [{ field: 'HA', statistic: 'SUM' }] })
const hectares = geometryAttribute(shape, 'AREA_GEODESIC', { system: coordinateSystem(3005)!, unit: 'Hectares' })
const { features, empty, outside } = pointsFromTable(rows, {
  x: 'LONGITUDE',
  y: 'LATITUDE',
  system: coordinateSystem(4326)!,
})
```

- `matchTables` pairs rows as Add Join does: the first match whatever its capitals, or with `many` one record for
  each match, capitals counting. `transferFields` is Join Field, and `validateJoin` says what a join would do.
- `summaryStatistics` is Summary Statistics. Standard deviation and variance are those of a sample.
- `profileField(values, 'number' | 'text' | 'date')` is a row of ArcGIS Pro's Data Engineering statistics: nulls, mean,
  quartiles, mode, outliers, skewness and the bars of its chart preview. `pickedBy(profile, 'outliers')` tests whether
  a value is behind one of the numbers in `profilePicks`. Dates are given in milliseconds.
- `geometryAttribute` gives any of `geometryProperties` (ArcGIS's Calculate Geometry Attributes) in `lengthUnits`
  or `surfaceUnits`. `planarRefusal` says why a planar size is refused in degrees and on Web Mercator.
- `pointsFromTable` is XY Table To Point. Rows without coordinates stay, without a shape; longitudes or latitudes
  beyond 400 degrees are left out.

## Running QGIS plugins

`/qgis` runs QGIS plugins in the page, unmodified. A plugin is Python written against QGIS's and Qt's classes; here
those classes are answered by Python that draws Qt's windows with HTML and gets its map, data, files, projections and
geometry from the page. The plugin doesn't know or care where the data comes from: the application supplies it.

### In an application

Everything comes from this package: an application imports it, and needs no plugin code, Python or build step of its own.
`createQgisPlugins` holds the plugins, `useQgisProject` keeps them in step with a map and its layers, and
`QgisPluginsPanel` is the interface:

```tsx
import { createQgisPlugins } from '@pgmaps/geo-toolkit/qgis'
import { QgisPluginsPanel, useQgisProject } from '@pgmaps/geo-toolkit/qgis/react'
import '@pgmaps/geo-toolkit/qgis/qt.css'

const plugins = createQgisPlugins({ name: 'my-map' }) // once, outside the components

// Beside the map: plugins stop when this goes.
useQgisProject(plugins, {
  map, // a MapLibre map, or null until it has loaded
  layers: useMemo(() => [{ name: 'Roads', selected, layer: { geojson: roads, save: setRoads } }], [roads, selected]),
  active: 'Roads',
  onSelect: (layer, ids) => setSelected(ids),
})

// Anywhere, such as a sidebar:
<QgisPluginsPanel plugins={plugins} onKeep={(layer) => addLayer(layer.name, layer.geojson)} />
```

- **Layers** are yours: you go on drawing them, and features keep your ids. `geojson` is in longitude and latitude unless
  `crs` says otherwise. A function in place of `layer` or `raster`, with a `version` that changes with the content, is
  called only once a plugin runs. Without `save`, a plugin's edits stay with the plugin. An elevation raster is
  `{ name, raster: { width, height, extent, crs, bands, read } }`.
- **What plugins make** is listed in the panel. `onKeep` gets such a layer in longitude and latitude.
- **Plugins** come from a `.zip`, or by name from `offered` (default `knownPlugins`: the Forestry Road Planner, fetched
  from its author's repository at one commit and checked against a hash). They are kept in the browser under `name`, and
  never start by themselves.
- **Python** is Pyodide, fetched from its public server when the first plugin starts. To serve it yourself, install
  `pyodide`, add `pyodideFiles()` from `/qgis/vite` to Vite's plugins and pass `pyodideUrl: '/pyodide/'`. A content
  security policy must allow that address, `wasm-unsafe-eval` and, for plugins by name, `raw.githubusercontent.com`.
- **Your own interface** can use `useQgisPlugins(plugins)` for the state, the methods of `plugins`, and `QgisPlace` to put
  plugins' toolbars (`bars`) and docks (`right`, `bottom`) where you want them. Without React, `getState`, `subscribe`,
  `connect`, `share` and `places` do the same.

The example's `/plugins` page is all of this. The rest of this section is the layer below.

### One plugin at a time

The application loads [Pyodide](https://pyodide.org) (314 or later) and passes it in:

```ts
import { loadPyodide } from 'pyodide'
import { startQgis } from '@pgmaps/geo-toolkit/qgis'
import '@pgmaps/geo-toolkit/qgis/qt.css'

const qgis = await startQgis({
  pyodide: await loadPyodide({ indexURL: '/pyodide/' }),
  host: {
    places: { windows: main, bars, messages, status, docks: { right } }, // elements for windows, menus and panels
    map, // a MapLibre map
    openLayer: (uri, provider) => (uri === 'stands' ? { geojson: stands, crs: 'EPSG:3005' } : null),
    error: (message, traceback) => report(message, traceback),
  },
})
await qgis.addLayer('Stands', { geojson: stands, save: (rows) => keep(rows) })
const facts = await qgis.addPlugin(zip) // name, version, licence, compiled libraries it carries
await qgis.startPlugin(facts.id)
```

`QgisHost` lists everything an application can supply; only `places` is required. Layers go in with `addLayer` and
`addRaster`, or are found by `openLayer` and `openRaster` when a plugin opens an address of its own. GeoPackage,
shapefile, GeoJSON, CSV, KML and GeoTIFF files that the person picks or a plugin writes are read and written here,
through `qgis.core` and through `osgeo.ogr`, `osr` and `gdal`. Files a plugin saves are downloaded unless `saved`
takes them, and settings last for the visit unless `settings` keeps them.

**Trust.** Plugins are not sandboxed: they run with the page's rights and can reach whatever its scripts can. Start only
plugins the person chose, never from a link alone, and don't run them on a page that holds credentials they shouldn't
see.

**Licences.** This package contains no QGIS or Qt code, icons or help text, and no plugins. Most QGIS plugins are GPL:
let people bring their own copy, or read the licence (`facts.licence`) before passing one on.

**What it can't do.** A call that isn't there fails with `NotInBrowser` and its exact name, and `qgis.missing()` counts
them. Programs a plugin starts, compiled libraries, databases and print layouts don't work. Servers must allow requests
from other sites (CORS). A plugin that opens a dialog and waits for it needs a browser with WebAssembly stack switching
(`qgis.canWait`). NumPy and the like come from Pyodide when a plugin imports them, and a few pure Python packages from
PyPI, unless `packages` is `false`. QGIS's icons are GPL, so give your own through `themeIcon` or buttons show their text.

`src/qgis/conformance.test.ts` compares the answers with those of QGIS 3.44 and GDAL; it also lists the differences.

## Reading ArcGIS Pro add-ins

`@pgmaps/geo-toolkit/addins` reads an add-in without ArcGIS Pro or .NET. Nothing of it is run.

```ts
import { addInCode, readDaml } from '@pgmaps/geo-toolkit/addins'

const daml = readDaml(new DOMParser().parseFromString(config, 'text/xml').documentElement)
const panes = new Map(daml.panes.map((p) => [p.className, p.id]))
const code = addInCode(sources, { panes }) // the text of the .cs files

for (const control of daml.controls.values()) {
  const read = code.button(control) // { steps, unread }, or undefined without its class
  if (read && !read.unread.length) offer(control, read.steps)
}
```

`readDaml(root)` gives `tabs`, `groups` (each with its `items` in order: an id, a kind, a size), `controls` by id,
`panes`, `insertions` into ArcGIS Pro's own tabs, groups and menus, `pages` of Options and of the Project menu,
`conditions` as tests of states, and `others`: what else the file declares, by element name, so an application can say
what it leaves out. An item can name one of ArcGIS Pro's own controls (`esri_...`), which `controls` does not have.

`addInCode(sources, options)` reads the C# files; `failed` counts those whose brackets do not match. `button`, `tool` (a
map tool, with the shape that it draws as `sketch`) and `choice` (a combo box or an edit box, `{value}` standing for what
was chosen) give a `CommandReading`: `steps` in order and `unread`, the names of what was not understood. A command is
understood as a whole only when `unread` is empty: do nothing with half of one. The steps (`AddInStep`) are: one of
ArcGIS Pro's commands by its id, a geoprocessing tool with its values (`null` for one that could not be read), a message,
a web page, a zoom, a selection, a definition query, a layer shown or hidden, a table, a pane, a window, a page of
Options, a basemap and a state. `{lat}` and `{lng}` stand for where the map was clicked. `{viewLat}`, `{viewLng}` and `{scale}` stand for the view,
and `{=(…)}` for a sum with any of these: `fillAddInText(text, values)` puts in what is known when the command is used. `list` gives what a combo box
or gallery is filled with: its `items`, or `from` the map's layers, bookmarks or maps.

It follows calls to the add-in's own methods, properties and constants, `QueuedTask.Run` and simple loops, and takes the
way that a command works: a layer that is looked up is there. A command with its own data behind it stays unread.

## Reading and running ArcGIS toolboxes

`/arcpy` opens the toolboxes of ArcGIS Pro and ArcMap (`.atbx`, `.pyt`, `.tbx`), says which calls each tool makes, and
runs its script or model in the page. The scripts are not changed: their `import arcpy` finds a stand-in written for this
package, which works on the application's own layers with Shapely, pyproj, SciPy and rasterio. ArcGIS isn't needed.

```ts
import {
  createToolRunner,
  pythonFiles,
  readToolbox,
  scan,
  sourceCollector,
  supportedBy,
} from '@pgmaps/geo-toolkit/arcpy'

// `files` is what the person chose, by path: a toolbox and the scripts beside it, or a whole folder or ZIP.
// `files` lets a Python toolbox have its tools in modules beside it.
const box = await readToolbox(await files.get(path)!(), path, files) // title, sections of tools with their fields, problems
const tool = box.sections[0].tools[0]

// The script it runs with the modules that imports and the small text files they name, found again by name where the toolbox points to an office drive.
const python = sourceCollector(files)
const code = await python.resolve(path, tool.code!)

// Read, not run: each arcpy call with its lines and whether it is here, and what stands in the way.
const { uses, problems, rasters } = scan(code, python.sources, supportedBy(await pythonFiles()), 'Atlas')

const runner = createToolRunner({
  app: 'Atlas', // what messages call the application
  worker: () => new Worker(new URL('./tools.worker.ts', import.meta.url), { type: 'module' }),
})
const { ok, outputs, files: written, messages, missing } = await runner.run(job, signal, { message, step })
```

The worker is the application's own file, so that its bundler finds it and Pyodide (314 or later) comes from where the
application has it:

```ts
import { serveTools } from '@pgmaps/geo-toolkit/arcpy/worker'

serveTools({
  pyodide: async () => (await import(/* @vite-ignore */ location.origin + '/pyodide/pyodide.mjs')).loadPyodide(),
  wheels: location.origin + '/python/', // openpyxl and XlsxWriter, which Pyodide lacks: toolPackages() of /arcpy/vite
})
```

- **A job** (`Job`) is the tool's `code` and `sources`, a value per parameter in the script's order, and the layers it may
  use (GeoJSON features with their EPSG number) or files. Layers a script would change or delete are kept; what it made
  or changed comes back as new layers (`outputs`). Stopping a run ends its worker. The run works in the system `epsg`, or
  in `wkt` for one without a number; an output in longitude and latitude says in its own `wkt` what it was made in.
  A layer with `hasZ` keeps the heights of its corners, and an output with them says `hasZ`; other layers are flat.
- **A tool by its name.** `systemTools` declares the common tools of ArcGIS Pro (`SystemTool`): toolbox and toolset, and for
  each parameter its name in Python, its label, type, default, choices, the parameters its fields come from, when it counts,
  and why a choice is not here (`missing`). One form can draw them all. `toolDefaults(tool)` is what it holds at first;
  `toolJob(tool, values, settings)` gives the parts of a job that run it, and `toolPython(…)` the same run as Python for
  ArcGIS. Values are plain JSON. `systemSettings` declares the environments in the same way, and `fieldMapFor` fills in a
  field map. For the Raster Calculator, `rastersIn(expression)` finds the names in quotes, whose rasters go with the job,
  and `calculatorParts` lists the operators and tools to put in. Weighted Overlay and Topo to Raster keep a table of layers as
  text: `readWeightedTable`, `writeWeightedTable`, `readTopoInputs` and `writeTopoInputs` turn it into rows and back, and
  `layersIn(parameter, value)` names the layers in any such text. A new tool is one more declaration in
  `src/arcpy/system-tools`; the tests run every tool with every choice its form offers. A tool with `host` is not in the
  stand-in: the app runs it, as Validate Topology with `checkTopology` of `/editing`, or Evaluate Rules.
  Two parameters keep their settings as text, too: `readTransformation` and `transformationText` for the function of
  Rescale by Function (`transformations` lists them), "VARIABLE 12 500" or "FIXED 500 3" for a search radius, and
  "Spherical 100 2500 40 3" for a semivariogram (lag size, range, partial sill, nugget; `#` where it is worked out).
- **Lidar.** A job's `clouds` are point clouds of `/point-clouds`, each with its layer's filter, and a run gives back those
  it made or changed. The tools for LAS datasets of ArcGIS Pro read them: LAS Dataset To Raster, LAS Point Statistics As
  Raster, LAS Dataset Statistics, Point File Information, LAS To Multipoint, Extract LAS, Convert LAS, and those that
  classify ground, heights and codes. Binning takes Average, Minimum, Maximum, Nearest or IDW with Simple, Linear or no
  void fill; triangulation is linear. Natural neighbours, breaklines and compressed output are not here. Classify LAS
  Ground finds the ground with a simple morphological filter (SMRF), not Esri's method, so its classes differ a little.
- **What the raster and shape tools leave out.** Hydrology, distance, density, IDW, Kriging, zonal, local, cluster and sampling tools have
  ArcGIS Pro's names, parameters and output fields. Where they do less, the choice says why: Distance Accumulation has no
  surface, vertical, horizontal or source characteristics; Kernel Density and IDW have no barriers; Density-based Clustering
  has DBSCAN and HDBSCAN, not OPTICS; Generate Tessellation has no H3. Esri doesn't publish the default search radius of
  Kernel Density for lines, so that one is the package's own.
- **Kriging** solves the usual equations for each cell, checked against PyKrige. Esri doesn't say how it fits the curve: here
  it is least squares on the semivariances up to half the way across the points, each lag counting by its pairs, and for
  universal kriging on what a plane or a second-degree surface leaves over. The messages give the numbers it found.
- **Optimal Region Connections** (and Cost Connectivity) goes by Distance Allocation: the cheapest crossing between every two
  regions whose allocations touch, then the least costly network of them. Inside a region the paths meet where the one
  nearest to their middle enters, along the shortest way; Esri doesn't say where its do.
- **3D Analyst.** Interpolate Shape, Feature To 3D By Attribute, Surface Volume, Cut Fill, Stack Profile, Add Surface
  Information, Add Z Information, Construct Sight Lines and Line Of Sight work on rasters. The ground is flat triangles
  between the centres of four cells, as ArcGIS makes them; which way it cuts a square is not published, so figures over
  rough ground can differ a little. Tools that measure stop at a raster in degrees. There are no TINs, terrain datasets or
  multipatches here, and LAS datasets are for the lidar tools only.
- **Routes and tables.** Create Routes, Make Route Event Layer, XY To Line, Bearing Distance To Line, Table To Ellipse and
  Generate Points Along Lines. The measures (M) of a route last as long as the run: layers of a project don't keep them, and
  the run says so. Lines are geodesic or planar, not great circles, rhumb lines or normal sections.
- **Image classification.** Segment Mean Shift, the five Train tools, Classify Raster, Iso Cluster, Create Signatures, Maximum
  Likelihood Classification and the accuracy tools. Training samples have Esri's fields Classvalue and Classname, with Red,
  Green and Blue where they have colours. A classifier definition (`.ecd`) is a file of this package: it holds the
  samples and settings, from which the same classifier is made again, and can't be read by ArcGIS Pro, nor the other way
  round. Signature files (`.gsg`) have Esri's form. The random trees, support vectors (radial kernel, C = 10) and segments
  are own code, and Esri doesn't publish its settings, so results differ from ArcGIS Pro's. A parameter of the type `File`
  has the name of a file; `filesOf(tool, values)` says which ones to give the job in `files`. Deep learning isn't here.
- **Raster functions.** `rasterFunctionList` is ArcGIS Pro's Raster Functions pane: headings with the functions to open (`call`)
  and those that aren't here with the reason (`missing`). `rasterFunction(call)` declares one like a tool without an output, so
  the same form draws it. A chain is plain JSON (`FunctionStep`): a function, its values, a pixel type, and in `inputs` what
  stands behind the names of its rasters (another step, or `{ layer }`). `functionLayers(step)` names the layers it reads,
  and `functionJob(step, output)` gives the parts of a job that works all of it out; the arithmetic is the tools' own.
  `bandOrder` says which bands an index of Band Arithmetic asks for. `readFunctionTemplate(xml)` reads a `.rft.xml` with the rasters
  it `asks` for: Aspect, Arithmetic, Attribute Table, Band Arithmetic, Calculator, Composite Bands, Convolution, Curvature,
  Extract Bands, Hillshade, Remap, Slope, Statistics, and the functions of Math, Con, Is Null and Set Null. It names any
  other function it finds. `writeFunctionTemplate({ name, description, step })` writes a chain as such a file, asking for
  its layers by name (`withoutLayers(step)`). `own` in what it gives names the functions that only this package reads
  again, as Esri's way to write them isn't known. `renameInput(step, from, to)` gives a raster of a step another name.
- **Several bands.** A raster goes in and comes out with all its bands (`Raster.bandCount`, `getRasterBands`, "raster/Band_3").
  Clip, Copy Raster, Resample, Project Raster, Extract by Mask and the raster functions keep them; the other tools work on
  the first and say so.
- **Topo to Raster** is an own method, not Esri's ANUDEM, whose program isn't published. It finds the surface that bends least
  through the heights (a thin plate with a little tension, solved on ever coarser grids), opens the sinks along the way over
  the lowest pass within the two tolerances, makes the ground fall along streams, keeps lakes flat and breaks at cliffs.
  Contours at 20 m of a real 25 m elevation model came back within 1.4 m (RMSE; 2.3 m by triangles), without steps at the
  contours or sinks. It takes up to 2 million cells. Roughness penalties and the diagnostic outputs aren't here.
- **A geodatabase a script makes.** `withGeodatabases(files, made, write)` puts the feature classes a run made into the
  geodatabase, or the ZIP of one, that it left among its files. The application writes the geodatabase itself.
- **A live job.** With `live`, the run is meant for the project itself: `changes` says by row what became of each layer
  (values, shapes, selection, joins, deleted), for the application to apply, and nothing is said about copies. `values`
  has results that are not data, such as a count.
- **A prompt.** `lines` runs Python typed at a prompt. Names stay for the next lines of the same worker, and a value alone is
  shown, as in ArcGIS Pro's Python window.
- **Databases.** A script's own connection (`.sde`) is never made and its login is not used. `databaseTables(code)` lists the
  tables it names, as `SCHEMA.TABLE`. What the application reads of them goes in the job's `tables`, and the script finds it
  through any connection file. A layer of the project with a table's name takes its place otherwise.
- **A toolbox made here.** `writeToolbox({ name, alias, tools })` gives the `.atbx` file of tools a person made (`MadeTool`: name,
  label, description, parameters, script and validation code), with the parts that ArcGIS Pro 3 writes, and `readToolbox` reads
  it back. `parameterTypes` lists the data types, `newScript` and `newValidation` are code to start from, `parameterName(label)`
  makes a name from a label, and `madeToolProblem(tool)` says what is wrong with one. A range as a filter isn't written.
- **Code completion.** `complete(textBeforeTheCaret, pythonCalls(await pythonFiles(), systemTools), { layers, settings })` gives
  what can follow in a script (modules, tools, functions, names used before; layer names in quotes), where the word starts,
  and the function whose brackets the caret is in with its parameters.
- **Validation.** A script tool's `ToolValidator` (`code.validation`) and a Python toolbox's `updateParameters` and
  `updateMessages` run once, before the script. A parameter with an error stops the run, a warning is a message, and a value
  they set is said. Validation code that fails is left out with a warning. For a form that is still being filled in, a `Job`
  with `check` (the names of the parameters that changed since the last time; `altered` has all the person entered) runs that
  code alone: `outcome.form` has, for each parameter, whether it is on, its message, the choices of its filter, and its value
  where the code set one, with `wrong` where the code stopped. `checksForm(code, sources)` says whether a tool has such code.
- **What a box goes by.** A field's `depends` is the id of the parameter whose layer has the fields.
- **Problems.** A file that is no toolbox throws an error with the reason; tools that can't be read are named in `problems` while the others still open. What a hidden field holds, such as a password, is not returned; a script's own text is.
- **Models.** A `ModelDraft` is a model as ModelBuilder shows it: tools and variables with their places. `emptyModel()` starts
  one and `editModel(model, edits)` changes it (`tool`, `connect`, `value`, `fill`, `move`…); the edits are plain data, and one
  that cannot be made throws. `modelFromCode` makes a draft of a model that `readToolbox` read, and a `MadeTool` with a `model`
  is written as a model. `modelLines` says what is joined, `lacksOf` why a tool cannot run yet, and `modelRun(model, { done,
until, tools })` gives the steps still to run as the `model` of a `Job`. `modelReport` lists what is in it.
  `toolsForModels` has the tools that can be steps, with ModelBuilder's own iterators, utilities and logical tools under the
  names ArcGIS keeps (`mb.IterateCount`, `mb.Stop`); `missingModelTools` those that cannot, and why. A step does not run when a
  precondition is false, 0 or empty, nor do the steps that need its results; Merge Branch, Collect Values, If Data Exists and
  If Value Is always do.
- **Models in models.** A step can be a tool of a toolbox: `own` of a box says where it is (`path`) and what its form asks for,
  which `ownForm(params, code.params)` works out. `readToolbox(bytes, path, files)` finds those tools in the same toolbox and in
  the others of an import, so `model.steps[].tool` has their code. For a draft, give `modelRun` the tools by path.
  `ownOfMade` describes a `MadeTool` as a step, the `refresh` edit follows a tool that changed, and `copyModel` makes tools to
  edit of a model with all that it runs.
- **Models as Python.** `modelPython(model, name, { models })` writes a script that runs. Iterators become loops, If tools and
  preconditions `if`, and the models in `models` functions of the same file. Other tools of a toolbox are called through
  `arcpy.ImportToolbox`. ArcGIS Pro's own export leaves all of that out.
- **Environments.** `environments` of a `Job` holds the project's settings by the names of `systemSettings`. Those of a tool or
  a step go before them. `readArcgisProject` gives those of a project.
- **Repair.** `repairedToolboxes` gives back `.atbx` files whose links to scripts were made relative again, so they open in
  ArcGIS Pro without "ERROR 000576".

**What it can't do.** A call that isn't here ends the run with its exact name, unless the script can do without it; then
the result says what was left out. SQL sent to a database (`ArcSDESQLExecute`), windows of the script's own
(tkinter) and compiled extensions don't work. Where ArcGIS doesn't publish its method, such as PAEK smoothing, the run
says that the numbers can differ a little.

**Trust.** Scripts run in a worker with the page's origin: they can't reach the page itself, but can fetch what it can.
Run only toolboxes the person chose.

**Licences.** No Esri code, text or data is in this package. The three wheels in `dist/arcpy/wheels` are unmodified (MIT and
BSD; `provenance.json` has their sources and hashes) and `toolPackages` serves their licences with them. A toolbox belongs
to its author: read its terms before passing it on.

`src/arcpy/checks` compares every tool with numbers worked out by hand: `python3 src/arcpy/checks/checks.py`, or in Pyodide
as part of `npm test`.

## Finding and loading British Columbia's public layers

`/catalogue` searches the [BC Data Catalogue](https://catalogue.data.gov.bc.ca) and reads a layer straight from the
service that publishes it. It has no key and no server of its own:

```ts
import { searchCatalogue, serviceLayers, loadLayer } from '@pgmaps/geo-toolkit/catalogue'

const { records, total } = await searchCatalogue('cutblock', { layersOnly: true, signal })
const record = records[0] // .licence, .audience, .access, .accessNote, .modified, .resources
if (record.access === 'open') {
  const [layer] = await serviceLayers(record.resources[0].source!, { signal })
  const read = await loadLayer(layer.source, { box: [1200000, 1000000, 1205000, 1005000], boxEpsg: 3005, signal })
  read.features // GeoJSON features in BC Albers metres (`epsg: 4326` for longitude and latitude)
  if (read.truncated) console.log(`${read.features.features.length} of ${read.matched ?? 'more'}`)
}
```

- Show `licence` and `accessNote` beside a layer. "Access Only" is not an open licence: the publisher allows looking at
  the data, not copying it.
- `access` follows the record's audience, not what a server answers. `restricted` and `not-downloadable` records say
  who may have the data; `order-only` ones are prepared and emailed by the catalogue; `files` are direct downloads,
  whose hosts mostly do not let a page read them, so link to them. A `restricted` resource keeps its `source` for people
  who can sign in to it.
- `loadLayer` reads 1,000 features at a time up to `maxFeatures` (5,000), or for an ArcGIS layer to the page that
  brings its shapes to `maxPoints`, and says when there were more. A longitude and
  latitude box is widened to the BC Albers box around it, because DataBC's WFS does not finish the other kind. Only an
  ArcGIS service that is asked for `epsg: 4326` gets it as it is. Both kinds take a `where` clause of SQL and need no
  box; an ArcGIS service gives the rows of a table with `rows: true`. `measureLayer` tells its fields, count and extent beforehand.
- A WFS is never asked to sort: DataBC's times out on a large table such as the forest inventory (VRI), even for a small
  box. What does not fit one answer is read by dividing the box, so a read that stops at `maxFeatures` holds the
  features of part of the area rather than some from all over it.
- Features are told apart by `OBJECTID`: the ids DataBC's WFS writes change with every request. A layer without one is
  read in a single page. An answer in another coordinate system, or lying elsewhere, is an error.
- DataBC's servers let a page read them by its `Referer`. The requests here send the page's origin even when the page's
  own policy is `no-referrer`; a browser set to send none is refused, and that comes out as `unreachable`.
- `loadLayer` takes `fields` for some of the fields only, `shapes: false` for none of the shapes (with `rows: true`, a
  table of up to tens of thousands comes in seconds), and `detail` for shapes no finer than that.
- `browseServer` lists what any WFS, OGC API – Features or ArcGIS Server address offers, a level at a time, for a connection
  a person types. A WFS source with a `version` is asked in that one (`WFS_VERSIONS`), 2.0.0 otherwise.
- `browseWms(url)` lists the layers of a WMS in their groups, with their `styles`, the address of each style's `legend` and
  the scales they are drawn at. `wmsTiles(url, layer, style)` gives the template, zooms and bounds for a map's raster source.
  Both take a version (`WMS_VERSIONS`). `wmsInfo(template, { lng, lat, zoom })` asks what the picture shows at a place, for a
  pop-up: its features, or the server's own words.
- `browseWmts(url)` lists the layers of a WMTS with the same kind of `tiles` for each style, and says with `problem` why a
  web map can't show one, such as a grid in another coordinate system.
- `browseWcs(url)` lists the rasters of a WCS 2.0, and `readCoverage(url, name, { box, most })` gives the cells of a box in
  degrees as a GeoTIFF, with larger cells where there would be more than `most` along a side.
- Failures are a `ServiceError` with a `code` (`sign-in`, `forbidden`, `unreachable`, `timeout`, `service`,
  `unsupported`); a stopped request is an `AbortError`.

## Services that need signing in

`/credentials` holds what a person types, for as long as the page is open, and adds it to requests for that service's
exact origin only:

```ts
import { arcgisSignIn, createCredentials } from '@pgmaps/geo-toolkit/credentials'

const credentials = createCredentials()
await credentials.set('https://maps.example.org/geo/wfs', { kind: 'basic', username, password })
const server = 'https://gis.example.org/arcgis/rest/services'
await credentials.set(server, await arcgisSignIn(server, { username, password })) // a token, not the password
await loadLayer(source, { box, boxEpsg: 3005, access: credentials })
await credentials.forget(server) // also stops requests still using it
```

- A request with a credential goes over https (or to this computer), with no cookies and no cache, and does not follow
  redirects. The credential is a header, never part of an address.
- `list()`, `JSON.stringify`, `String` and every error name the service and never the secret. `redact(text)` takes stored
  secrets out of other text, such as what a server echoes. Keep the credential out of your own state and commands: pass
  the store, or the service's address.
- Nothing is saved. `persistence` hands the secrets to storage the application chooses and protects; `restore()` brings
  them back.
- The service must allow the page and the header by CORS. For one that does not, and for sign-ins a page cannot take
  part in (IDIR and BCeID), pass `gateway: { origins, fetch }`: the application's own server signs the person in, and
  this store then refuses to hold a credential for those origins.
- An OAuth sign-in window needs a client id registered to the application, so it is the application's to run; store the
  access token it returns as `arcgis-token` or `bearer`, with its `expires`.

## Hydrology analysis

### Whitebox terrain and drainage

`@pgmaps/geo-toolkit/analysis/whitebox` has no runtime dependency on Whitebox.
Supply a `WhiteboxCommand` callback that maps each input flag to its working
file, applies the requested options and writes the output as `<id>.tif`.
Keep the original square-cell, projected elevation grid in `dem.tif` and the
aligned outlet raster in `pour.tif`. The host chooses the runner, checks
units and grid alignment, handles errors and records the arguments.

```ts
import { terrainDerivatives, drainageNetwork, drainageBasin } from '@pgmaps/geo-toolkit/analysis/whitebox'

await terrainDerivatives(run) // slope in degrees, aspect, two curvatures and hillshade
await drainageNetwork(run, Math.ceil((areaHa * 10000) / cellM ** 2))
await drainageBasin(run)
```

The drainage sequence fills depressions with flat correction, computes the
default Whitebox D8 pointers and accumulation in cells, extracts streams
and assigns Strahler orders. `whiteboxDirections(pointer, dem)` translates
these pointers for `/analysis/flow`. Use NaN for missing DEM and accumulation
cells. `streamThresholdCounts(grid, accumulation, streams, thresholdCells, areasHa)`
checks the stream mask against accumulation and returns counts for each area.
Check upstream coverage at edges and gaps before interpreting any watershed.

### Local grid calculations

The pure calculations take local metres. Supply square cells in row-major order with x increasing to the right and y down. Index zero is the top left cell. Its centre is half a cell in each direction from the origin. Project all assets into that same frame. The host owns the projection, validity checks against the site, data licences and workload limits.

```ts
import {
  extractDrainage,
  delineateWatershed,
  drainageLines,
  annualPeakFrequency,
  steadyInundation,
  screenInfrastructure,
} from '@pgmaps/geo-toolkit/hydrology-analysis'

const grid = { width, height, cellM, elevationM }
const flow = extractDrainage(grid, thresholdM2)
const basin = delineateWatershed(flow, outletCellIndex)
const streams = drainageLines(flow)
const crossings = screenInfrastructure(flow, assets)
const fit = annualPeakFrequency(peaks, [2, 10, 50])
// Only when this series represents this reach and the grid meets the section assumptions.
const scenario = steadyInundation({ grid, channel, roughness, tailwaterM, dischargeM3s: fit.estimates[1].dischargeM3s })
const exposure = screenInfrastructure(flow, assets, scenario.depthM)
```

- Priority-Flood fills depressions without changing the input. Outer cells and cells beside NaN voids seed the fill. D8 chooses the steepest positive drop per metre. Flats use the flood parent. A boundary cell can drain inward. Check `edgeAffected`, fill depths and known culverts before trusting drainage divides. Each cell contributes its own area. `next` holds downstream indices, −1 for outlets and −2 for voids. Network initiation uses square metres and Strahler order. The watershed is a grid mask.
- Supply independent annual instantaneous maxima as `{year, dischargeM3s}` at a single site. The screen requires ten distinct years and flags fewer than thirty, missing years and periods exceeding sample length. Gumbel maximum by sample moments, Weibull plotting positions and 500 deterministic resamples give an illustrative 5th–95th percentile band. This measures sampling variability conditional on the model. Review station history, extreme observations, regulation, distribution fit and changing conditions before using an estimate.
- The steady solver requires surveyed bed and banks across a single reach. Each row is a complete transverse section, evenly spaced downstream by one cell. Supply a low-point column (or one per row), downstream water elevation in the same datum, constant positive discharge and a single Manning roughness. It integrates connected panels and marches upstream using the energy equation with average conveyance, unit kinetic correction and zero local losses. Uncontained, supercritical and unresolved profiles throw. Wet area counts connected wet cell centres, including the channel, times cell area. Depth differences within 1e-8 m of zero are dry. Grid resolution limits precision. There is no structure control, unsteady routing or two-dimensional floodplain flow.
- Assets are `{id, path: [[x,y], ...]}` in local metres. One coordinate denotes a point. Intersections include touches and collapse shared vertices. Check `followsStream` for ambiguous overlaps. Line lengths use the portion inside each wet cell. A point has no wet length. Unmodelled or outside depths are null. An overlap indicates potential exposure of terrain below an asset. Deck heights, failure, losses and safety require separate evidence.

References include [Priority-Flood](https://arxiv.org/abs/1511.04463), [TauDEM contributing area](https://hydrology.usu.edu/taudem/taudem5/help53/D8ContributingArea.html), [NIST extreme values](https://www.itl.nist.gov/div898/handbook/eda/section3/eda366g.htm) and [USACE steady profiles](https://www.hec.usace.army.mil/confluence/rasdocs/ras1dtechref/latest/theoretical-basis-for-one-dimensional-and-two-dimensional-hydrodynamic-calculations/1d-steady-flow-water-surface-profiles/equations-for-basic-profile-calculations). These are screening calculations. Independent survey, calibration and professional review are required for design and hazard mapping.

## Calculate, then resolve display semantics

`buildBasemapStyle` and `BasemapAppearance`, exported from `/map` and
`/map/map-styles`, apply explicit colors/visibility to a copy of a supplied
Carto/OpenMapTiles style. They preserve sources, filters and zoom constraints.
The host provides tile transport and named presets.

Calculation normalization determines scores. Display classification determines
which colors represent scores. Persist those configurations separately so a
palette update cannot change a calculation.

```ts
import { scoreRecords, type ScoreRecord } from '@pgmaps/geo-toolkit/calculations'
import { createScaleLegend, resolvePaletteScale } from '@pgmaps/geo-toolkit/scales'
import { renderDonutSvg } from '@pgmaps/geo-toolkit/visualizations'
import { GRID_UNCERTAIN, reconstructImageClassGrid } from '@pgmaps/geo-toolkit/grids'

type Metric = 'access'
const records: ScoreRecord<Metric>[] = [
  { id: 'north', values: { access: 25 } },
  { id: 'south', values: { access: 75 } },
]
const results = scoreRecords(records, {
  metrics: [{ key: 'access', weight: 1, normalization: { method: 'minMax', min: 0, max: 100 } }],
  aggregation: { method: 'additive' },
})
const scale = resolvePaletteScale({
  colors: ['#eff6ff', '#1d4ed8'],
  domain: [0, 1],
  classes: 3,
  classification: 'manual',
  breaks: [0.2, 0.8],
  missingColor: '#94a3b8',
})
const legend = createScaleLegend(scale, { title: 'Access index', unit: '0–1' })
const rows = results.map((result) => ({ id: result.record.id, fill: scale.colorForValue(result.score) }))
const donut = renderDonutSvg({ counts: [2, 3, 5], colors: scale.colors, showCount: true })
const grid = reconstructImageClassGrid(
  new Uint8ClampedArray([255, 0, 0, 255]),
  1,
  1,
  [{ value: 1, rgb: [255, 0, 0] }],
  { cellPixels: 1, preserveSourcePixels: true },
)
const uncertain = grid.cells[0].value === GRID_UNCERTAIN
// legend is serializable; resolver functions are intentionally not saved.
export { results, scale, legend, rows, donut, grid, uncertain }
```

The generic scorer returns scores in `[0, 1]`. Index Lab's policy returns scores
in `[0, 100]` and deliberately preserves its historical normalization, tie and
coverage behavior. Choose an engine explicitly; they are not interchangeable.
Hosts supply metric catalogs, data availability, domain methods, units and
storage. A value filled with zero cannot prove that its source had coverage.

### Index Lab interface and state

The pure `/index-lab` entry exports `IndexLabMetric`, `IndexLabRecord`,
`IndexLabSettings`, `IndexLabState`, `createIndexLabState`, `indexLabReducer` and
`computeIndexLabResults`. Low-level `calculateIndexRows`, normalization/coverage
helpers, `computePointMetricRecipe` and `computeDerivedExpressionMetric` support
custom pipelines. Spatial recipes accept caller-supplied records and boundaries;
the package does not discover or fetch a geographic catalog.

`/index-lab/react` supplies the complete standard interface and its parts.
Provide a metric catalog and records to `IndexLab`; defaults are percentile
normalization, additive aggregation and neutral missing data. Provide explicit
coverage flags when a finite placeholder value does not represent a measurement.

```tsx
import type { IndexLabMetric, IndexLabRecord } from '@pgmaps/geo-toolkit/index-lab'
import { IndexLab } from '@pgmaps/geo-toolkit/index-lab/react'
import { WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import '@pgmaps/geo-toolkit/styles.css'

const metrics: IndexLabMetric<'access'>[] = [
  {
    key: 'access',
    label: 'Access',
    shortLabel: 'Access',
    description: 'Measured service access',
    category: 'services',
    format: 'number',
    defaultWeight: 1,
  },
]
const records: IndexLabRecord<'access'>[] = [
  { id: 'north', label: 'North', values: { access: 25 }, coverage: { access: true } },
  { id: 'south', label: 'South', values: { access: 75 }, coverage: { access: true } },
]

export function AccessLab() {
  return (
    <WorkspaceProvider theme="light">
      <IndexLab metrics={metrics} records={records} />
    </WorkspaceProvider>
  )
}
```

Use `useIndexLabController` plus `IndexLabControls`/`IndexLabResults` for a
custom layout. Its `compute` callback receives weights and settings; querying
and selecting results never redefine the normalization universe. Specialized
domain methods supply a custom callback and method controls. Initial props
apply on mount; use `replaceState` for an explicit reset or loading a saved
configuration. Updated catalogs change available metrics without silently
discarding the user's existing weight state. Hosts own URL/history/storage
adapters and source availability messages.

Controls use a stacked layout by default for narrow panels; compose
`IndexLabControls` with `layout="columns"` for wider views. Sparse absent
weights are zero. The calculation engine rejects nonfinite supplied weights;
the controller ignores invalid edits and sanitizes its initial state. A
negative weight expresses preference for lower metric values.

### Numeric scales and legends

`PaletteSampling` controls authored colors, unequal source positions, palette
`range` within `[0, 1]`, reversal and RGB/Lab interpolation. `PaletteScaleOptions`
adds numeric `domain`, requested `classes`, classification and `missingColor`.
`ResolvedPaletteScale` describes the shared renderer/legend result.
Palette ranges never crop the numeric domain.

- Equal intervals divide the supplied domain. Manual `breaks` must increase
  strictly inside it and determine the effective class count.
- Quantiles use finite observations inside the domain, deduplicate thresholds,
  and can produce fewer classes than requested. Constant domains have one bin.
- Exact break values enter the upper bin. Finite out-of-domain values clamp to
  the end colors. `null`, `undefined`, `NaN` and infinities are missing; zero is
  a valid observation.
- Use the same resolved scale for marks and `createScaleLegend`. The legend
  snapshots exact breaks, colors, unequal numeric bin widths and missing-data
  treatment. `ScaleLegend` accepts it with an optional `formatValue` callback.
- Keep comparison domains/breaks fixed across dates. Hosts retain published
  category identities, thresholds and semantic colors; no global palette
  substitution or automatic theme inversion is applied.

Categorical data can use explicit color registries and `colorForKey` for stable
fallback colors. Generic numeric classification should not be used to invent
new category thresholds.

### Classes by upper value

Desktop GIS lists a class by its upper value, inclusive, which is the opposite of
the palette scale's boundaries. For such a class list, `/scales` has:

- `upperClassBreaks(values, { method, classes, interval, deviations })`: ascending
  upper values, the last one the maximum. `method` is `natural-breaks` (the same
  Jenks partition as `naturalBreaks`), `quantile`, `equal-interval`,
  `defined-interval` (classes end on multiples of `interval`), `geometric-interval`
  (widths in a geometric series that may turn once, evening out the counts; zero
  and negative values are fine) or `standard-deviation` (`deviations` wide, the
  middle class straddling the mean, to three deviations either side). Missing
  values are ignored; tied values can leave fewer classes than asked for.
- `upperClassOf(value, upper)`: the class a value falls in, or `-1` for a missing
  value and one past the last upper value.
- `normalizeColumn(values, normalization)`: `{ by: 'values', divisors }`,
  `{ by: 'percent-of-total' }` or `{ by: 'log' }` (base 10). What has no answer is
  `null`, never zero.

### Spatial category colors

Use `spatialCategorySlots(positions, labels, slots, stride = 3)` from `/scales` for
a categorical scene. Supply planar XY or XYZ coordinates (stride 2 or 3) and one
numeric label per point. The returned map associates each non-negative safe integer
label, including zero, with an index in a palette of 1–256 colours. It prefers
different slots for Delaunay neighbours of the XY centroids and for coincident
groups. Reuse the mapping across filters and in legends. Labels and measured colour
channels remain unchanged. Colours can repeat and do not establish group identity.
Negative or invalid labels and non-finite XY observations are skipped.

```ts
import { spatialCategorySlots } from '@pgmaps/geo-toolkit/scales'

const xy = new Float32Array([0, 0, 2, 0, 1, 3, 0, 1])
const labels = new Int32Array([0, 17, 29, -1])
const palette = ['#225ea8', '#00a676', '#ef8354']
const slots = spatialCategorySlots(xy, labels, palette.length, 2)
const colors = Array.from(labels, (id) => {
  const slot = slots.get(id)
  return slot === undefined ? '#94a3b8' : palette[slot]
})
```

### Continuous color and packed RGB

Use `numericDomain(values)` from `/scales` to get the finite minimum and maximum
of an array or typed array. It returns `null` when there are no finite numbers.
For a display range less sensitive to extremes, supply two ordered probabilities
in [0, 1], such as `[0.02, 0.98]`. This computes exact linearly interpolated
quantiles (R-7) on a copy. Neither choice changes the observations.

```ts
import { numericDomain, resolveContinuousScale } from '@pgmaps/geo-toolkit/scales'

const readings = [0, 2, null, 4, 80]
const domain = numericDomain(readings, [0, 0.75])
if (domain) {
  const scale = resolveContinuousScale({ domain, colors: ['#124e76', '#38baa6', '#ffe498'] })
  const rgb = new Uint8Array(readings.length * 3)
  readings.forEach((value, i) => scale.writeRgb(rgb, 3 * i, value))
  // Apply scale.gradient as a CSS background and label its ends with scale.domain.
  // The missing sample uses scale.missingColor and needs a separate legend swatch.
}
```

`resolveContinuousScale(options: ContinuousScaleOptions)` returns a
`ContinuousScale`. Provide a finite, ordered domain and at least one opaque
color. Stops are evenly spaced in sRGB. `reverse` reverses the palette.
`colorForValue(value)` returns a hex color from the same lookup table as
`writeRgb(target, byteOffset, value)`, which requires three available bytes
at a nonnegative integer offset. Reuse the scale across a whole buffer.
Finite values clamp at the ends. A constant domain uses the middle color.
`null`, `undefined`, `NaN` and infinities use `missingColor` (default
`#94a3b8`). Changing the display range preserves all samples and their statistics.

### Proportional symbols and joins

`areaRadiusScale(values, { maxRadius, minRadius })` returns `{ maximum, radius }`
where circle area is proportional to the absolute value: `radius(maximum)` is
`maxRadius`, zero and missing values get no circle, and `minRadius` only lifts
nonzero values (it distorts area below that size). Compute `values` from a
comparison cohort, not from the filtered rows: `cohortRows(all, shown,
scopeFields)` keeps every row sharing a scope (for example a period and measure
definition) with a shown row, so hiding comparators never enlarges what remains.

Join helpers keep geographic aggregation explicit. Hosts keep their own
crosswalk data and decide which metrics are additive.

- `crosswalkResolver({ links, native })` resolves a source key through reviewed
  links, then native codes; blank or unknown keys are unmatched (`null`).
- `groupByJoin(rows, joinOf)` groups rows by code in first-seen order.
- `groupValue(values, { allowsSum })` shows a single finite value, sums several
  only when `allowsSum`, and withholds (`null`) when any input is missing or
  nonfinite.
- `joinDiagnostics(rows, { joinOf, valueOf, available, allowsSum })` counts
  matched, missing, unmatched (no code, or absent from loaded geometry) and
  ambiguous (shared code without `allowsSum`) rows.
- `canEncodeAsArea(values)` is false when any value is negative; circle area
  cannot show a signed change.

### Donuts and grids

`renderDonutSvg` returns `{ svg, size, total }` without a DOM. Provide
nonnegative category counts in the same order as `colors`. Omitted category
counts are zero. `total` can preserve a known aggregate; otherwise counts are
summed. It controls the historical count-based marker sizing. `showCount` and
`centerStyle: 'white' | 'transparent'` preserve the original presentation.
`centerColor`, `textColor`, `textHaloColor` and `shadow` allow host styling while
leaving category colors unchanged. The default colors and shadow reproduce
existing markers. SVG attributes are escaped; this is a small donut renderer,
not an arbitrary SVG sanitization or rich-content API.

For a marker whose size or centre text encodes something other than a count,
pass `radius` (outer px), optional `innerRatio`, `label` and `fontSize`; the
wedges always divide the drawn bands, so fractional values (concentrations)
close the ring. `emphasizedBand` fades the other bands to `fadedOpacity` for
legend hover, and `title` adds an accessible name. `MapDonutMarker` pins the
same SVG to a coordinate; put a `MarkerLabel` in `content` (inside the marker
element) and `MarkerTooltip`/`MarkerPopup` in `children`. `markerTooltipContent(marker)`
returns the element a marker's `MarkerTooltip` fills, for a host that carries the map elsewhere.

`GRID_NO_DATA` means transparent source evidence; `GRID_UNCERTAIN` means the
classification was ambiguous or outside its thresholds. `cellPixels` describes
globally aligned source-pixel boxes, not a new measurement resolution. Lossless
`rgba` evidence is retained only with `cellPixels: 1` and
`preserveSourcePixels: true`. Larger boxes use the documented agreement rules.
`decodePngPixels` accepts 8-bit RGBA PNGs and checks CRCs.

The optional `createRasterGridLayer` accepts `RasterGridLayerOptions` with a `tileUrl` callback, source zoom
bounds, palette and `colorForValue`, with optional hover/pick/error callbacks.
It fetches 256×256 XYZ source tiles and retains tile/cell metadata when picked.
Preserved source RGBA takes precedence over restyling; disable source-pixel
preservation explicitly when classification colors should be rendered. Styling
or zooming never creates additional source detail.

### Georeference a scan, and band combinations

`fitTransformation(points, kind)` works out where a picture goes from control points, each with a `from` on the picture and a
`to` on the map. `kind` is one of `TRANSFORMATIONS`: `shift`, `similarity`, `affine`, `projective`, `polynomial2`,
`polynomial3` or `spline` (thin plate). It gives `{ forward, inverse, residuals, rms }`, or null where the points do not settle
it. `transformedPlace(place, fit, mostCells?)` finds the upright grid that holds the result and `transformGrid(bands, from,
fit, to)` fills it with the nearest cells, NaN outside. `readWorldFile(text)` reads a `.tfw`, `.jgw` or `.pgw`, turned ones
too; `readControlPoints` and `controlPointsText` read and write the text file ArcGIS uses.

`bandCombinations(names)` gives the combinations an image can be shown in, such as Natural Color and Color Infrared, from
the names of its bands. `toneAdjuster({ brightness, contrast, saturation })` (`/scales`) returns a function for one colour.

## Animate a globe and its routes

Import `@pgmaps/geo-toolkit/globe` independently of MapLibre. The component wraps
[COBE v2](https://github.com/shuding/cobe) and accepts its drawing options.
COBE coordinates are **[latitude, longitude]** in degrees. Reverse GeoJSON
positions before passing them in. Colors use RGB components from 0 to 1.

```tsx
import { GlobeMap, globeAnchorStyle, type GlobeArc } from '@pgmaps/geo-toolkit/globe'

const route: GlobeArc = { from: [51.47, -0.45], to: [40.64, -73.78], id: 'demo-route' }

export function Crossing({ flatten = 0 }) {
  return (
    <GlobeMap
      label="London to New York"
      flatten={flatten}
      phi={-1}
      theta={0.5}
      markers={[
        { location: route.from, size: 0.025, id: 'demo-origin' },
        { location: route.to, size: 0.025 },
      ]}
      onFrame={(seconds) => ({ arcs: [{ ...route, progress: (seconds / 4) % 1 }] })}
    >
      <span style={{ ...globeAnchorStyle('demo-origin'), pointerEvents: 'none' }}>LHR</span>
    </GlobeMap>
  )
}
```

- Bind `flatten` to a slider or story progress from 0 (sphere) to 1 (flat).
  Set `style` for the viewport size. A resize observer manages the canvas and
  the default pixel ratio is capped at 2. `fallback` supplies content if WebGL fails.
- Drag or use the arrow keys to rotate. Set `interactive={false}` for a fixed view.
  Changing `phi` or `theta` resets the corresponding angle in radians. `autoRotate`
  takes a boolean or radians per second and slows to a stop as the map flattens.
- Pass `arcs` for static routes. Set an arc's `progress` to a fraction for a
  growing line or a pair of fractions for a moving segment. `onFrame` returns
  partial COBE updates using elapsed seconds. `paused` freezes that clock.
  Rotation is independent. Animation stops offscreen.
- Use `arcColor`, `arcWidth`, `arcHeight`, `markerElevation`, `markerSurface`
  and individual marker or arc colors to style connections. The theme supplies
  defaults. Explicit COBE options override them.
- For HTML overlays use `globeAnchorStyle(id)` or `globeAnchorStyle(id, 'arc')`
  on children. Use trusted, document-wide unique CSS-safe IDs. COBE uses
  document-level visibility variables. Overlays require CSS anchor positioning.
  Keep important information available separately on unsupported browsers.

See `/projects/flight-paths` in the standalone example for a working project.

## Point grids and interactive 3D scenes

Use `aggregatePointGrid` from `/grids` with a packed `Float32Array` of XYZ
triples. Subtract a local origin from large projected coordinates **before**
converting to Float32. Keep the transform in the host for reporting source
coordinates. All axes, the grid origin and cell size must share a unit.

```ts
import { aggregatePointGrid } from '@pgmaps/geo-toolkit/grids'

const xyz = new Float32Array([0.2, 0.1, 0.4, 0.3, 0.1, 1.2, 0.3, 0.1, -0.1])
const cells = { origin: [0, 0, 0], size: 1 } as const
const surface = aggregatePointGrid(xyz, { ...cells, dimensions: 2 })
const voxels = aggregatePointGrid(xyz, { ...cells, dimensions: 3 })
// surface.counts is [3]. voxels.assignments is [0, 1, -1].
```

Cells start at the finite XYZ `origin` and extend by multiples of a positive
finite `size`. The lower edge belongs to the cell, the upper edge to the next.
X and Y can extend below the origin. In 2D each occupied square has its centre
at the origin Z and includes all finite heights. In 3D voxels begin at the
origin Z and have centres half a cell above their lower faces.

The returned `PointGrid` stores only occupied cells in first-observation order.

- `centers` contains packed XYZ triples. `counts`, `minZ`, `maxZ` and `meanZ`
  describe the contributing samples in the input coordinate frame.
- `assignments[i]` gives the cell for input point `i`, or `-1` for an excluded
  point. `firstIndices[cell]` gives a representative input point. Both use
  zero-based point indices, so multiply by three to address an XYZ buffer.
- `negative` counts finite points below the Z origin in both modes. `excluded`
  counts nonfinite triples plus those below the Z origin in 3D. If the input
  is a display sample, the counts and statistics describe that sample.

### Render and inspect

`PointScene` in `/visualizations/react` renders a 3D scene in a
browser with WebGL 2. Give the parent a height. The host controls the camera
and selection. React and React DOM are the only peer dependencies for this
entry point. The renderer accepts local Cartesian metres, with X east, Y north
and Z up. Supply one RGB byte triple per vertex and replace changed buffers
so the renderer knows which data to upload.

```tsx
import { useState } from 'react'
import { PointScene, type SceneCamera } from '@pgmaps/geo-toolkit/visualizations/react'

const positions = new Float32Array([0, 0, 0, 4, 2, 3, 6, 1, 2])
const colors = new Uint8Array([18, 78, 118, 56, 186, 166, 255, 228, 152])

export function Samples() {
  const [camera, setCamera] = useState<SceneCamera>({
    azimuth: -30,
    elevation: 28,
    zoom: 1,
    panX: 0,
    panY: 0,
  })
  const [pick, setPick] = useState<number | null>(null)
  return (
    <div style={{ height: 360 }}>
      <PointScene
        label="Three survey samples"
        positions={positions}
        colors={colors}
        bounds={[0, 0, 0, 6, 2, 3]}
        camera={camera}
        onCameraChange={setCamera}
        pointSize={12}
        selected={pick}
        onPick={setPick}
      />
    </div>
  )
}
```

`PointSceneProps` describes these options.

- `bounds` is `[minX, minY, minZ, maxX, maxY, maxZ]` for the scene and its
  overlays. Camera azimuth and elevation are degrees, zoom is a multiplier,
  and pan offsets are CSS pixels. Drag or use arrows to orbit. Add Shift to
  pan. Scroll, pinch or use + and − to zoom. Home resets the camera.
  Set `requireZoomModifier` on small previews to keep plain scrolling on the
  page. Hold Control or Command while scrolling to zoom inside the scene.
- The default projection is orthographic. With points, lines or meshes, set
  `fieldOfView={60}` for a 60° vertical perspective at zoom 1. Values from 10°
  to 100° are supported. A value of 0 restores orthographic projection.
  In perspective, size refers to the centre of the scene and nearby points
  appear larger. Labels, eye-dome shading and picking follow the same
  projection. Voxels and columns require orthographic projection.
- `background` sets the canvas colour. Add `backgroundTop` for a vertical
  gradient fading into that colour. PNG captures include both colours.
- For points, choose `shape="circle"` or `"square"` and optionally set the
  diameter `pointSize` in CSS pixels. For cubes, pass occupied voxel centres
  as `positions` and the grid size as `voxelSize`. For columns, also supply a
  `Float32Array` of positive `columnHeights` and set each centre Z to
  `base + height / 2`. Include bases and tops in the Z bounds.
- `fillGaps` lets every point grow until it meets its neighbours, by the density
  of points around it, up to 36 CSS pixels. Grown points are drawn as balls, and
  where they overlap each pixel goes to the nearest one, so a sparse crown reads
  as a solid shape. With `fillGaps="flat"` they stay flat tiles in one colour.
  `fillScale` makes them larger or smaller, and `pointSize` is the least
  diameter. Real gaps in the cloud can be covered.
- `edlStyle="outline"` with `eyeDomeLighting` draws dark lines round whatever
  stands in front of something farther away, in place of soft shading. Lines and
  guides get none of their own.
- `tiles` draws more points in pieces, such as the parts of a large file that
  were read for the current view. Each `SceneTile` has `positions`, `colors` and
  the `firstIndex` that its picks count from. Keep the identity of a tile's
  arrays: its buffers stay on the GPU until the array is gone from the list, so
  adding one piece does not upload the others again. Let the numbers that
  tiles pick start after every index of the scene's own geometry.
- `overlayPoints`, `lines` and `triangles` each accept a `SceneGeometry` with
  matching XYZ and RGB buffers. Overlay points stay as points even when the
  primary geometry is cubes or columns. They use the same `pointSize`, `shape`
  and depth buffer, so a surface can hide samples behind it. Consecutive
  vertex pairs form segments and triples form double-sided triangles.
- To make overlays selectable, pass `pickIndices`, an `Int32Array` with one
  index per overlay point, segment or triangle. Use `-1` for a visible
  primitive that cannot be picked. All picks share an index space. For
  example, with 100 columns, reserve 0–99 for column picks and start the
  overlay indices at 100.
- A click, tap or Enter at the centre invokes `onPick` with an index. A miss
  or Escape returns `null`. `selected` highlights a primary point, cube or
  column. Use the overlay color buffers to highlight overlay picks.
  `pickRadius` controls the search radius in CSS pixels, from 0 to 12.
  Defaults are 4 for mouse and keyboard, and 10 for touch. Use zero for
  exact surface inspection. In this mode a missing cell remains a miss
  and guide lines without `pickIndices` allow picking the surface below.
- `gesturePreview` can temporarily draw fewer centres while moving.
  `eyeDomeLighting` enhances depth edges. `edlStrength` ranges from 0 to 4
  (default 1) and `edlRadius` from 0.5 to 5 CSS pixels (default 1.4).
- A React ref typed as `PointSceneHandle` exposes `capture(): Promise<Blob>`
  for a PNG of the canvas, including the background and selection. Host HTML
  controls are separate. Handle a rejected capture if the view is unavailable.
  `project([x, y, z])` gives scene-relative CSS pixels or `null` outside the
  view or while unavailable. It does not test for occlusion. With a second
  argument of `true` it also answers for places past the edges, so a line that
  leaves the view can still be drawn. Only a place behind the eye is then `null`.
  `scaleOf(box)` gives the CSS pixels per metre at the nearest part of a box, or
  `null` out of view, to decide which pieces are worth reading.

Run `npm run example` and visit `/scene` to compare the same picked point
across raw samples, occupied voxels and columns.

### Terrain displays and elevation profiles

`/grids` accepts an `ElevationSource` with `elevationAt(longitude, latitude)` in
metres. Return `NaN` for missing ground. The host supplies the geographic
extent, data transport, vertical reference and original resolution.

`buildTerrainDisplay(source, [west, south, east, north], resolution?, options?)`
samples one north-up preview. The longer side defaults to 160 cells and is
bounded to 32–384. It returns elevation, slope, aspect and hillshade PNG URLs
with corners for `MapImageLayer`, plus stitched GeoJSON contours. Supply
`encodeImage(rgba, width, height)` to run without a browser canvas. The same
data is available as row-major `grid.values` in metres and `pixels` RGBA buffers.
Unknown cells remain transparent. `coveredCells` and `totalCells` describe
preview coverage. Check `coveredCells` before reading `elevationRange`.
`resolutionM` describes the coarser preview axis at the centre of the extent.

- `sunAzimuth` runs clockwise from north and `sunElevation` runs from 0° to
  90°. Defaults are 315° and 45°. Illumination affects only the hillshade.
- `contourInterval` defaults to 1 m and doubles as needed to stay within
  60,000 segments. Use the returned interval in legends. If the zero contour
  alone exceeds the budget, `contoursOmitted` is true.
- `waterLevel` adds a mask of measured cells at or below the given elevation
  and a `submergedCells` count. This threshold does not model flow or flooding.

`sampleElevationProfile(source, coordinates, stepMeters, maxSamples = 1200)`
samples the original source along a local polyline of longitude/latitude pairs.
It uses great-circle segment lengths and straight geographic interpolation,
preserving both endpoints and each bend that fits the sample budget (2–65,536).
Map each point's `distance` and `elevation` to `x` and `y` in a `LineBandChart`.
A missing elevation is `null`. `coverage` is the fraction of finite samples.
`coveredDistance`, `ascent` and `descent` include only adjacent valid samples,
in metres.

### Terrain position and storage

- `terrainPositionIndex(grid, radiusM)` uses the metre spacing of a `DrainageSurface`. Each finite result is the elevation at a cell centre minus the mean of the other centres within a circular neighbourhood. A missing sample, incomplete edge or radius too small for a two-dimensional comparison leaves `NaN`. The result is a row-major `Float64Array`.
- `classifyTerrainPosition(indexM, thresholdM)` assigns `ridge` at or above a positive threshold and `hollow` at or below its negative. Other finite cells are `neutral`. Missing values return `no-data`.
- `depressionStorage(grid)` returns `depthM`, `coveredCells`, `areaM2`, `volumeM3` and `maxDepthM`. It fills closed depressions to their spill level with no artificial downhill gradient. The grid edges and gaps drain freely. A static volume is sensitive to the surveyed extent, vertical accuracy and grid spacing.
- `encodeTerrainPng(pixels, width, height)` uses the terrain preview’s browser encoder to turn RGBA samples into a PNG data URL. A caller can compute or classify a grid without a DOM.

### Surface drainage

Use the pure `@pgmaps/geo-toolkit/grids` exports with a north-up `DrainageSurface`. The origin is the centre of the first cell in local ground metres, `cellM` is its width and optional `cellHeightM` its height. Omit the height for square cells. The `Float64Array` stores elevations in metres, west to east then north to south. Use `NaN` for unsupported cells. Projections are caller-supplied and the calculations need no browser or network access.

```ts
import {
  fillDepressions,
  flowDirections,
  flowAccumulation,
  extractStreams,
  delineateCatchment,
  delineateWatersheds,
  type DrainageSurface,
} from '@pgmaps/geo-toolkit/grids'

// surface is a DrainageSurface. toGrid and toLonLat convert between
// [longitude, latitude] and [east, north] in local ground metres.
const { filled, depth } = fillDepressions(surface)
const directions = flowDirections(filled)
const areaM2 = flowAccumulation(directions, surface)
const paths = extractStreams(areaM2, directions, surface, toLonLat, { thresholdM2: 1000 })
const selected = delineateCatchment(
  surface,
  directions,
  areaM2,
  { coordinate: point, snapRadiusM: 0, surface: 'existing' },
  toGrid,
  toLonLat,
)
const basins = delineateWatersheds(surface, directions, toLonLat, { minAreaHa: 0.1, surface: 'existing' })
```

- `fillDepressions` uses Priority-Flood and a default 0.00001 m gradient per cell to route flats. The returned depth is the numerical adjustment to the original surface. It does not estimate flood depth. Edges and cells adjacent to gaps seed the fill. They can still drain towards a lower supported cell.
- `flowDirections` chooses one steepest downhill neighbour. Indices 0–7 run clockwise from east. `OUTLET` (−1) means no lower supported neighbour and `MISSING` (−2) means no data. `downstream` returns −1 for either. `flowAccumulation` includes each cell's own area and returns zero for missing cells. Handle those cells using the direction mask.
- `extractStreams` creates GeoJSON lines split at confluences, reporting `areaHa` at the downstream end and `lengthM`. By default it omits first-order stubs shorter than five times the larger cell spacing when ending at a confluence. Set `minLengthM: 0` to include them.
- `snapPourPoint` uses the containing cell at zero radius. Within a positive radius of at most 2,000 m it chooses the greatest contributing area, breaking ties by distance then cell ID. `upstreamMask` and `catchmentPolygon` are the lower-level operations behind `delineateCatchment`. Returned polygons retain holes and separate diagonal components. `delineateWatersheds` partitions by terminal outlet and filters by minimum area. A catchment or basin touching a grid edge or gap has `truncated: true`, signalling possible missing upstream area.
- `drainageCellCentre`, `drainageCellIndexAt` and `cloneDrainageSurface` provide grid transforms and copying. Limits remain 4,194,304 cells, 200,000 raw polygon boundary edges per basin, 200,000 combined watershed vertices and 1,000 qualifying outlet basins.
- Surface routes are sensitive to sampling, interpolation, flat areas and clipping. They do not account for rain, storm drains, infiltration or storage.

### Local polygon geometry

`/calculations` exports `PolygonGeometry` (GeoJSON Polygon or MultiPolygon),
`GeoPoint` (`{ lng, lat }`) and `polygonParts` for iterating components in
source order. Every component starts with an exterior ring followed by its
holes. Supply valid, local WGS84 geometries. Split antimeridian crossings first.

- `polygonBounds(geometry)` returns `[west, south, east, north]` and rejects
  nonfinite coordinates, longitudes outside ±180° and latitudes outside ±85°.
  Empty input has no finite extrema. Use `geometryBounds` for a nullable result
  across mixed geometry types.
- `metersPerDegree(latitude)` uses the mean Earth radius of 6,371,008.8 m
  (`MEAN_EARTH_RADIUS_METERS`). `polygonAreaMeters(geometry)` applies this scale
  at the mid-latitude of the bounds and subtracts holes regardless of winding.
  For area shares, pass the same `referenceLatitude` in decimal degrees as
  the second argument to each call. It must be finite and within ±85°.
  The result is approximate square metres for neighbourhood-scale geometry.
- `polygonEdgesIntersect(polygon)` checks closed rings for crossings, touches
  and collinear overlaps, including contacts between rings. Adjacent edges may
  share a corner. Reversing direction along the same edge counts as an overlap.
  Check containment and area separately.
- `polygonInteriorsMayOverlap(a, b)` rules out positive-area overlap between
  valid polygons when it returns `false`. A `true` result can include boundary
  contacts. Measure the intersection before concluding the interiors overlap.
- `distanceToPolygon(point, geometry, metric = 'local')` measures metres to
  occupied polygon area. It projects onto finite edges in a local frame at the
  query latitude, including hole edges. Use `'haversine'` for spherical distance
  to the projected point. Inside or on the boundary, the distance is zero.
- `nearestFeature(point, source)` returns `{ feature, metres }` for the nearest
  point or polygon, or `null` for no result. Supply a list or an index callback
  returning all candidates intersecting each requested west/south/east/north
  bounding box. Supply query points as `{ lng, lat }`.
- `guessField(fields, guesses)` selects a column name from a host-supplied
  alias list or returns `null`. It checks all exact matches before trying
  case-insensitive matches. The source field's spelling is preserved.
- `pointInPolygon(geometry, longitude, latitude)` uses a half-open crossing
  rule. `polygonInteriorPoint(geometry)` finds an interior scanline point
  avoiding holes and gaps, or returns `null` for an empty or degenerate polygon.

### Drawing measurements

`/calculations` accepts GeoJSON-order `[longitude, latitude]` pairs. Use
`lineLengthKm(points)` for a path, `lineLengthKm(closeRing(points))` for its perimeter
and `measurementCanClose(points)` to enable finishing at three vertices. The last
helper checks the count only. Validate coordinates and polygon topology separately.
`closeRing` leaves an already closed path and the original draft intact.

`circleMeasurementStats(center, edge)` returns `null` until both points exist.
Its `radius` and `perimeter` are kilometres and its approximate planar `area` is in m².
`circleCoordinates(center, radiusKm, steps = 96)` produces a closed clockwise
ring starting north on a sphere of radius 6,371.0088 km. The length helpers retain
the existing `distanceKm` convention of 6,371 km. Nonpositive or nonfinite radii
give an empty ring. Pass at least three whole steps. Longitudes wrap to
[-180°, 180°), so split date-line crossings before planar operations.

## Site planning

The `@pgmaps/geo-toolkit/planning` entry point works in Node and in browsers.
Supply local, non-wrapping WGS84 positions in longitude, latitude order. The
host chooses data, polygon intersection engine, source resolution and assumptions.

### Sites and scenarios

- `localPoint(origin, position)` returns east and north offsets in metres.
  `offsetPoint(origin, eastM, northM)` reverses this equirectangular projection
  at the same origin. Both use the origin latitude for longitude scaling.
- `siteRectangle(center, widthM, heightM, bearingDeg = 0)` returns a closed
  GeoJSON polygon. Positive bearings rotate clockwise from north.
- A `SiteBuilding` has a stable string `id`, `name`, `source`, Polygon or
  MultiPolygon `geometry`, nullable `heightM`, `floors` and `use`, and optional
  `groundM` and `year`. `buildingChange(before, after)` compares records paired
  by ID, including source attributes and exact coordinate order. Omit either
  record to mark an addition or removal.
- `clipFootprints(buildings, site, intersectionAreaM2)` tests bounds first.
  Supply a `FootprintArea` function taking a building geometry, the site polygon
  and the bounding box of the site. Return
  finite, nonnegative square metres. The result contains `StudyBuilding` records
  with positive `footprintM2` intersections and their original whole geometries.
- `createFootprintClipper(intersectionAreaM2)` returns a function of
  `(buildings, site)` for repeated edits. Keep one instance per area policy.
  It reuses areas by site and geometry identity and records by inventory identity.
  Treat the inputs and results as immutable. Replace the inventory on edits and
  replace a changed geometry or boundary with a new object.
- `polygonBoxCoverage(polygon, box)` from `/calculations` returns `inside` or
  `outside` for whole boxes with no possible boundary contact. Pass `unknown`
  cases to a clipping engine. A hole or island inside a box needs clipping too.
- `buildingHeightM(building, floorHeightM)` prefers a supplied positive height.
  Otherwise it multiplies a positive whole floor count by the supplied metres
  per floor. It returns `null` when neither is usable.
- `streetBandPolygons(start, end, bands)` follows a straight centreline with
  contiguous, positive-width polygons in band order from left to right looking
  toward the endpoint. The occupied width is centred on the line. Extra land
  in the right-of-way stays unallocated.

### Plans, transforms and sections

For a valid, non-wrapping WGS84 polygon or multipolygon, `footprintPlan(geometry)`
projects rings into metres east and north of their common bounding-box centre.
It returns `origin`, `polygons`, `west`, `south`, `width` and `depth`. Pass
`sectionSpans(plan.polygons, northing)` a cut in those local metres. It returns
west-to-east pairs of interior eastings, preserving holes and gaps between
parts. At a vertex, a crossing includes its lower endpoint only.
`transformFootprint(geometry, clockwiseDeg, destination?)` rotates about that
centre and optionally relocates it to a longitude/latitude pair. Local dimensions
and extra ordinates survive the move. The caller validates rings, topology and
site containment. These local projections are for neighbourhood-scale design.

### Building and network metrics

`buildingFloorCount(building, floorHeightM)` uses a positive whole floor count when supplied. Otherwise it rounds a positive height divided by the host’s floor height to the nearest whole floor, with a minimum of one. Missing or invalid inputs yield `null`. It leaves the source record unchanged.

`summarizeBuildings(buildings, areaM2, floorHeightM)` accepts `StudyBuilding` records with their in-site footprint areas. It returns a `BuildingSummary`. Every positive finite intersection counts once. `coverage` is the sum of those areas divided by site area, so overlapping inputs can exceed 1. `floorAreaM2` sums footprints times floors for the records with supplied or estimated floors. Check `knownFloors`, `estimatedFloors` and `missingFloors` before presenting this subtotal or comparing scenarios. `far` divides it by site area. Both ratios require a positive finite site area. An empty inventory gives a floor area ratio of zero, while an inventory entirely missing usable floors gives `null`. `layers` is the footprint-weighted mean over supported records. Height statistics include supplied positive heights only.

`byUse` returns `BuildingUseSummary` groups sorted by decreasing footprint, matching trimmed use labels without regard to case and retaining an unlabelled group. `mix` is the Shannon entropy of supported floor space normalized by the logarithm of the number of represented named uses. It is 0 for one use, 1 for equal shares among multiple uses and `null` if no use has floor space. A new category changes the denominator.

Optional `SiteBuilding.floorUses` are ordered, disjoint `FloorUse` records with inclusive `first`, `last` and a nonempty `use`. The ground floor is 1. Call `validateFloorUses(floors, ranges)` to check bounds and ordering. Invalid assignments throw a `RangeError`. A range requires an explicit count, so changing an assumed floor height cannot move its levels. Unassigned floors retain the building use. For a four-storey residential block with `[{ first: 1, last: 1, use: 'Shop' }]`, `groundUse(building)` returns `Shop`, the shop receives the footprint and one floor of space, and housing receives three floors of space. Each use counts the record once. The overall building count, floor area and footprint still count it once.

`buildingTimeline(records)` groups positive clipped footprint areas by source year from 1 through 9999. It returns ordered `cohorts` with individual and cumulative counts and areas, `undatedCount`, total `footprintM2` and `datedShare`. The share uses area including overlaps. It is `null` without valid footprints. Missing or invalid years remain undated. Hosts choose the coverage threshold and explain what the dates mean.

`siteLineLengthM(site, lines)` sums WGS84 LineString and MultiLineString feature lengths within a local polygon in metres. It cuts each segment at exterior and hole crossings, includes ring edges, and measures each retained interval by great-circle distance. Repeated or coincident features contribute separately. Use valid closed rings in a non-wrapping extent.

### Street cross-sections

Import from `@pgmaps/geo-toolkit/planning`. The functions accept one consistent
linear unit throughout. Supply your own limits, utility footprints and margins.
They make no code-compliance assumptions.

- `layoutStreetBands(bands, targetWidth?)` preserves order and widths, returning
  the occupied `width`, signed `remaining` space and `positions`. The `start`,
  `center` and `end` of each band are measured from the left. Its `offset` is
  measured from the occupied centreline, negative on the left looking forward.
- `fitStreetBands(bands, targetWidth, step?)` respects each `StreetBand`'s
  `minWidth`, `maxWidth` and `locked` settings. It allocates changes proportionally
  to current width and redistributes unmet changes at bounds. Supplying a step
  uses whole increments and largest remainders. Inputs must then lie on the same
  step grid. Check `fits` before accepting the returned `widths`. Infeasible
  targets leave a positive surplus or negative shortfall in `remaining`.
- `moveStreetDivider(bands, leftIndex, delta)` returns new widths. Positive
  movement widens the left band and narrows the right one equally. Either
  band's limits can stop the divider.
- `findStreetSlot(width, radius, reserved)` returns the centre of the widest
  available horizontal gap, or `null` if none fits. `streetClearance(width,
candidate, reserved)` gives the smallest signed gap to an edge or reserved
  interval. A `StreetReservation` is a `center` and `radius` including any
  margins. Negative clearance indicates overlap. Depth and vertical separation
  are outside this one-dimensional check.

```ts
import { fitStreetBands, layoutStreetBands } from '@pgmaps/geo-toolkit/planning'

const section = [{ width: 2 }, { width: 3, locked: true }, { width: 2 }]
const fit = fitStreetBands(section, 8, 0.01)
const layout = layoutStreetBands(
  fit.widths.map((width) => ({ width })),
  8,
)
```

### Sightline geometry in `/planning`

`sightlineSection(observer, target)` accepts two distinct, local WGS84 `[longitude, latitude]` positions. It returns `lengthM`, `headingDeg` clockwise from north, `pointAt(metres)`, and `spans(geometry)` for a Polygon or MultiPolygon. The straight segment uses local metres at the midpoint latitude. Distances run from the observer, bounded by the segment endpoints. Use closed, valid rings away from the antimeridian.

Each `SightlineSpan` has `fromM`, `toM` and `boundary`. The section rotates the rings to the ray axes and reuses `sectionSpans` to intersect their edges analytically. Courtyards and gaps between parts stay open. Runs along a boundary have an explicit flag. Isolated point contacts have no length and are omitted.

### Sun and shade

- `dateTimeInZone(isoDate, minutesIntoDay, timeZone)` resolves an IANA wall clock to a UTC instant using the browser’s timezone data. Nonexistent dates, daylight saving gaps and minutes outside 0–1439 return null.
- `solarPosition(date, { lng, lat })` returns the geometric solar centre in degrees. Azimuth is clockwise from true north. Altitude is elevation above the geometric horizon. It is `sunPosition` from `/calculations` (NOAA's equations, good to about 0.01°) without refraction.
- `solarDay(isoDate, timeZone, { lng, lat })` returns five-minute `samples` across the local civil day, including shorter and longer days at clock changes. Each sample retains `utcMs`, `wallMinutes`, `azimuth` and `altitude`. The first geometric `rise` and `set` are rounded to the minute and can be `null`. `peak` is the highest sample. `daylightMinutes` counts positive-altitude minute midpoints. Invalid inputs and skipped civil dates return `null`.
- `shadowSweep(geometry, heightM, { azimuth, altitude })` accepts local WGS84 polygons and multipolygons. It returns the horizontal roof-edge displacement in metres and a list of projected down-sun wall faces, each in polygon coordinate format. Displacement is height divided by the tangent of elevation, directed away from the sun. Ring winding determines which edges to project, including courtyard edges. Faces may overlap. Consumers should dissolve them and subtract occupied ground before measuring area.

### Independent example

The standalone consumer’s `/planning` route allows the reader to change a building’s width and floor count, compare a 2D plan with a pitched 3D model on the same map, and inspect coverage, height, floor area and floor area ratio. The surrounding buildings belong to the synthetic map only. The host supplies its own site dimensions and assumption of 3 m per storey.

```tsx
import { MapExtrusionLayer } from '@pgmaps/geo-toolkit/map'
import { buildingHeightM, siteRectangle, summarizeBuildings, type StudyBuilding } from '@pgmaps/geo-toolkit/planning'

const building: StudyBuilding = {
  id: 'proposal',
  name: 'Orchard Lane',
  source: 'Example',
  use: 'Housing',
  geometry: siteRectangle([-2.75, 50.95], 24, 20),
  footprintM2: 24 * 20,
  floors: 4,
  heightM: null,
}
const summary = summarizeBuildings([building], 60 * 40, 3)
const height = buildingHeightM(building, 3)

export function Proposal() {
  if (height === null) return null
  return (
    <MapExtrusionLayer
      data={{
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: building.geometry, properties: { id: building.id } }],
      }}
      color="#048575"
      height={height}
    />
  )
}
```

Use `Proposal` inside a toolkit `Map` with a nonzero pitch. The example footprint lies entirely within the site. For arbitrary geometry, supply the intersected area in square metres before calling `summarizeBuildings`. The proposed footprint covers 20% of the parcel, its floor area is 1,920 m², and the floor area ratio is 0.8. The estimated height is 12 m. The Playwright case in `examples/toolkit-consumer/tests/planning.spec.ts` inspects the evaluated MapLibre extrusion height.

## Embed a responsive workspace

### Interface motion and selection framing

`/ui` exports `MOTION_DURATION`, `MOTION_EASING`, `useReducedMotion`, and
`useMotionPresence`. Programmatic sheet/panel changes use 350 ms; small feedback
uses 150 ms. Direct pointer movement has no easing. Presence keeps closing
content mounted while its transition finishes and cancels stale work when
reopened; callers must make closed content inert immediately. Reduced-motion
presentation reaches the same final state without spatial travel or an exit
delay. Import the stylesheet for the actual animations; no animation plugin is
required.

`useFlyToSelection` (`/map`) accepts `mode: 'fly' | 'ease'`, extra `padding`,
and `keepVisible` (default true), in addition to target, zoom, duration, and
`focusKey`. Its default duration is now 350 ms. It frames selections in the
visible part of the owning workspace, accounting for mobile controls and
feature cards without leaving persistent MapLibre padding behind. Discrete
sheet targets start one native camera movement; direct panel manipulation
defers reframing until release. User map gestures stop following until a new
selection or `focusKey` requests it again. Desktop layout resizes are batched
into a settled correction rather than restarting a flight on each frame.

Controls and feature-card handles support pointer/touch dragging, velocity
settling, interruption at the current rendered position, and keyboard detents.
A touch on a sheet's or card's body drags it too: below the full detent any
vertical swipe moves it, and at full a downward swipe moves it once its content
is scrolled to the top, so the content scrolls otherwise. Taps, horizontal
swipes and form fields stay with the content. A collapsed card shows its body
as soon as it is dragged open. Hidden bodies are inert; exposed stack controls
remain operable. Desktop
sidebars retain their state while hidden. `MapSectionLayout.bottomPane` retains
its last content only through a desktop closing transition; set
`bottomPaneResizing` during direct divider dragging to avoid eased resizing.

### Mobile sheet stack

On phones, `MapSectionLayout`'s controls sheet and every `MobileFeatureCard` in
the same workspace form one stack, like Felt's stacked sheets. The workspace's
sheet store holds the order; nothing else decides which sheet is in front.

How a stack looks:

- The front card is interactive at its own detent (compact, full or collapsed).
- Each card behind it is drawn at the front card's height, raised 10 px per
  step (`MOBILE_CARD_STACK_PEEK`), inset 8 px per step and a shade darker. Its
  body is inert; only its top strip shows.
- Cards three or more steps back are hidden
  (`MOBILE_CARD_STACK_MAX_VISIBLE_DEPTH`).
- The controls sheet is the rearmost strip. Tapping it brings it to the front,
  and the front card docks behind it at the controls' height.

Swapping: tapping any visible part of a rear sheet brings it to the front. It
opens at its own detent, and the previous front card lines up behind it.

Dismissing: the map stays usable beside a sheet at its compact detent. Above
it, the controls sheet dims the map, fully at the full detent, and tapping the
dimmed map dismisses the sheet: with a card docked behind the controls, that
card comes back to the front; otherwise the controls collapse to their peek.
Tapping the map beside a front card closes the card (`closeOnBlankMapClick`).

#### Add a sheet

1. Render a `MobileFeatureCard` inside the layout's workspace, usually through
   `ResponsiveFeatureDetail` so desktop gets the popup instead:

   ```tsx
   <ResponsiveFeatureDetail
     popup={<MapPopup …>{details}</MapPopup>}
     card={
       <MobileFeatureCard
         stackId="parcel"
         title={parcel.name}
         subtitle="Parcels"
         cardKey={parcel.id}
         onClose={() => setParcel(null)}
       >
         {details}
       </MobileFeatureCard>
     }
   />
   ```

2. Pick `stackId` by identity, not by content. Cards with the same `stackId` are
   one sheet: selecting another parcel updates the `parcel` sheet in place.
   Different ids stack, e.g. a parcel card in front of the feature table. The
   default is `feature`.

3. Signal new content so the sheet comes forward, as Felt does on a new
   selection:
   - `cardKey`: a new selection. The card comes to the front and resets to its
     compact detent.
   - `focusKey`: the same sheet, asked for again (e.g. a table switched to
     another layer from the controls). The card comes to the front and keeps its
     detent.

4. Size it with `height` (the full detent) and `initialVisibleHeight` (the
   compact one). Cards behind the front card follow the front card's height
   whatever their own sizes. `headerAction` puts a small control, such as an (i),
   beside the close button.

Do not build a separate fixed bottom sheet for map content: it would sit outside
the stack and cover or be covered by the others unpredictably. Modal dialogs
(`DialogContent variant="sheet"`) are a separate, blocking layer and are fine.

#### Test a stack

Each card panel has `data-map-feature-card-panel="true"` and
`data-stack-role`: `primary` (front), `secondary` (behind another card) or
`docked` (behind the controls sheet). A docked card is `aria-hidden`, so find
cards by panel and header text rather than by role, and tap the top strip of a
rear card to swap it:

```ts
const card = (name: string) =>
  page
    .locator('[data-map-feature-card-panel="true"]')
    .filter({ has: page.locator(':scope > header').getByText(name, { exact: true }) })
const box = (await card('Parcel 12').boundingBox())!
await page.touchscreen.tap(box.x + box.width / 2, box.y + 4)
await expect(card('Parcel 12')).toHaveAttribute('data-stack-role', 'primary')
```

The rear card follows the front card's reported height a frame later, so poll
geometry assertions instead of reading once.

These are observable behavior changes at the existing private 0.1.0 extraction
boundary; no registry release or new peer dependency is introduced.

On desktop, `bottomPane` covers the bottom of the map area the way Felt's data
table covers its map, instead of shrinking the map. The main `Map` (one that
fills the content area to its bottom edge) extends its canvas under the pane by
the pane's animated height, so the canvas never changes size while the pane
opens, closes, expands to full screen or is dragged, and the picture stays
still. Map controls and children stay in the visible part above the pane. The
pane's settled height is added to the map's persistent bottom padding, so
`getCenter`, `flyTo`, `easeTo`, `fitBounds` and `useFlyToSelection` frame the
visible area; `onMoveEnd` bounds and `readMapViewport` exclude the covered
strip. A bottom padding the host sets itself is preserved.

Maps that still resize (sidebar transitions, window resizes, persistent map
hosts) are redrawn in the same frame. Changing a canvas's size clears its WebGL
buffer, and a bare `map.resize()` only paints on the next animation frame, which
shows as a blank flash. Hosts that own a raw MapLibre map should call
`resizeMap(map)` from `/map` in their `ResizeObserver` callback instead of
`map.resize()`; do not defer it to `requestAnimationFrame`.

`DialogContent variant="sheet"` is a bottom sheet while the workspace is phone
width (below its `sm` width) and a centred modal above it. `sheetWide="end"`
makes it a full-height drawer against the right edge above phone width instead,
sliding in from that edge, for settings worked on beside the view; the content
carries `data-sheet-wide` for host styling.

`DialogShell` starts its visual close immediately, then invokes `onClose` and
`onOpenChange(false)` after exit (immediately with reduced motion). Opening
`onOpenChange(true)` remains immediate. Controlled reopening cancels pending
closure. `RecordDialog` closes from the title row like any `DialogShell`; its footer
holds only the attribution, source link and actions, and is left out when there are
none. Keep this callback
timing in mind when a host conditionally mounts dialogs.

`RecordEntry` (`ui/record-dialog`) is one dated entry in a record's history: a
title, a line of facts, an optional marker and `aside`. Given `children` it opens
in place (`defaultOpen` to start open); without them it is a plain row.

`MAP_CHROME_SURFACE` (`ui/map-overlay`) holds the two surfaces map chrome is
drawn on: `control` (zoom, scale, status, chips) and `panel` (legend, timeline).
Use it for a host's own chrome so corners, borders and shadows match.

`DialogShell expandable` (and `PanelDialog`) adds a _Full screen_ button beside
the close button. The panel then fills the window, or the embedding workspace,
whatever height and width classes the host passed; each opening starts at the
dialog's own size.

When filtering removes the keyboard-focused item in `VirtualResultList`, it
cancels the previous keyboard scroll target and resets the results viewport to
the top. An older virtualizer reconciliation cannot scroll the filtered list
back to the former end. Retained focused items preserve their position.

`revealKey` scrolls that row into view when the key changes, measuring it first
so a row that grew to show its detail ends up fully visible. Render a selection's
detail under its row in `children`, not above the list: rows are re-measured, and
the clicked row stays where it is. `ResultRowDetail` continues the row's selected
tint and left bar under it, so the two read as one item. The default
`accent="theme"` reads the `selected` tokens, so a host theme recolours it; a named
palette (`sky`, `teal`, `green`, …) stays that colour whatever the theme. Scrolling to a row allows for a sticky
`ListHeader` placed directly above the list.

Import the toolkit stylesheet once. Give the workspace a definite height and
one provider per independent map experience. Supply initial camera coordinates
and your tile styles; the toolkit does not infer an application's region.

```tsx
import type { FeatureCollection, Geometry } from 'geojson'
import { Map, MapFillLayer } from '@pgmaps/geo-toolkit/map'
import { MapSectionLayout, WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import { MapSidebarShell, ScaleLegend } from '@pgmaps/geo-toolkit/ui'
import { createScaleLegend, resolvePaletteScale } from '@pgmaps/geo-toolkit/scales'
import '@pgmaps/geo-toolkit/styles.css'

const scale = resolvePaletteScale({
  colors: ['#eff6ff', '#1d4ed8'],
  domain: [0, 100],
  classes: 5,
  missingColor: '#94a3b8',
})
const legend = createScaleLegend(scale, { title: 'Access', unit: '%' })

export function EmbeddedMap({ features }: { features: FeatureCollection<Geometry> }) {
  return (
    <div style={{ height: 520 }}>
      <WorkspaceProvider theme="light" className="my-map">
        <MapSectionLayout
          sidebar={
            <MapSidebarShell title="Places">
              <ScaleLegend legend={legend} />
            </MapSidebarShell>
          }
        >
          <Map center={[0, 0]} zoom={2} theme="light">
            <MapFillLayer data={features} fillColor="#38bdf8" />
          </Map>
        </MapSectionLayout>
      </WorkspaceProvider>
    </div>
  )
}
```

The example uses a constant polygon fill to keep its layer input minimal. For a
classified view, supply the layer's property expression or per-feature color
from the same scale used for its legend. The host owns data loading and units.

A choropleth whose values change (a story step, a filter, a year) should keep
its shapes and change only its values. Every new `data` object is copied to
MapLibre's worker and re-tiled; for detailed boundaries that is megabytes of
work, and it lands just as the camera starts to move. Keep `data` the same
object, or pass the file's URL so the worker fetches it itself, and give the
values as `featureState`, keyed by `idProperty`:

```tsx
<MapFillLayer
  data={boundariesUrl}
  idProperty="code"
  featureState={valuesByCode} // { [code]: { value: 12.5, focused: true } }
  fillColor={['interpolate', ['linear'], ['coalesce', ['feature-state', 'value'], 0], 0, '#eff6ff', 100, '#1d4ed8']}
/>
```

Only features whose values changed are updated, and keys that are no longer
given are cleared. Feature state can drive paint, not filters or layout, so show
an outline by opacity rather than by filtering it in. `syncFeatureState` applies
the same update to a source a host manages itself.

`Map` accepts MapLibre options other than `container`, `style` and `trackResize`,
plus toolkit `styles`, `theme`, loading, controls and viewport props. `center`
and `zoom` establish the initial camera. Supply both `viewport` and
`onViewportChange` for controlled camera state. Default basemaps are Carto
light/dark URLs; custom `styles` can be URLs or MapLibre style specifications.
Use `controls={null}` for a bare canvas or supply custom controls. Map children
can access the instance and load status through `useMap`.

`MapSectionLayout` owns sidebar/bottom-panel layout and sheet interaction.
`WorkspaceProvider` owns event scope, card stack, theme and bounds. Container
placement is the embedding default; choose `placement="viewport"` only for a
full-page experience. Share a provider only when the maps are intentionally
part of the same interaction workspace. The persistent-map entry point retains
one canvas above changing views; its lifetime is a host architecture decision.

Responsive presentation defaults to `responsive="container"`: workspace width
below `breakpoint` (768 pixels by default) uses mobile sheets, even on a wide
desktop page. `responsive="viewport"` retains page-wide breakpoint behavior.
Placement and responsiveness are independent controls. `toolbar` accepts an
explicit host toolbar element; `rootElement` supports host-owned sibling
content. Routine embedded maps should let the provider measure its own root.
Dialog portals inherit workspace theme/bounds; `onDialogOpenChange` lets the
host coordinate its own chrome without the toolkit searching the document. It
(and `DialogContent`'s `onOpenEffect`) reports `false` when the close starts,
not after the exit animation, so hidden chrome returns while the dialog fades
and is there for focus to return to; a reopen during the exit reports `true`.
Editorial and scene reading layouts follow the nearest provider's responsive
mode too. Their existing story-specific thresholds remain independent of the
configurable sheet breakpoint; a nested viewport workspace keeps page-wide
reading layouts inside a container-responsive parent.

Typed layers use `MapStyleValue<T>` for literals or MapLibre expressions,
`MapFeatureId` for string/numeric selection IDs and `MapFeatureClickHandler` for
typed selection callbacks. `selectedIds` accepts readonly lists; `filter={null}`
clears a layer filter. Focused supported layer subpaths under `/map/layers/`
are `fill`, `circle`, `line`, `extrusion`, `label`, `geojson`, `canvas`, `raster`, `heatmap`, `pie-cluster` and `pmtiles-fill`.
Use `PieClusterPointProperties` to describe category counts in point GeoJSON.
For point tiles, pass `data={{ pmtilesUrl: absoluteUrl, sourceLayer: 'points' }}`
to `MapCircleLayer`. Both circles and the selected ring use that vector layer.
Include the ID and popup properties in the tiles. `sourceKey` applies to GeoJSON only.

`MapCircleLayer` accepts `hoverEnabled={false}` to dismiss hover cards during
external interactions such as marker dragging; cards also dismiss while the
map moves or a pointer button is held.

Use `CollapsibleSection` from `/ui/map-panels` for optional controls. Pass an
icon component through `icon` to put a decorative symbol before its label.
The accessible label, keyboard handling and controlled open state stay the same.

## Theme and styling

Component CSS is scoped to `.geo-toolkit`; consumers do not need PG Maps'
Tailwind configuration. `WorkspaceProvider` adds that class and its explicit
`data-theme`. Override CSS variables on the provider using `className` plus CSS
loaded after the toolkit stylesheet, or using its `style` prop.

```css
.geo-toolkit.my-map {
  --primary: 215 80% 35%;
  --primary-foreground: 0 0% 100%;
  --ring: 215 80% 35%;
  --radius: 0.75rem;
}
.geo-toolkit.my-map[data-theme='dark'] {
  --primary: 215 80% 70%;
  --primary-foreground: 215 50% 10%;
}
```

Theme color variables use **space-separated HSL channels**, not complete
`hsl(...)` strings. Supported UI roles are `--background`, `--foreground`,
`--card`, `--card-foreground`, `--popover`, `--popover-foreground`, `--primary`,
`--primary-foreground`, `--secondary`, `--secondary-foreground`, `--muted`,
`--muted-foreground`, `--accent`, `--accent-foreground`, `--destructive`,
`--destructive-foreground`, `--border`, `--input`, `--ring` and `--radius`.
Chart roles `--chart-1` through `--chart-5` are theme presentation colors and
must not serve as stable category identities.

Status colours `warning`, `danger`, `success` and `info` each have four roles:
`--warning` for text and icons on the page background, and
`--warning-foreground`, `--warning-surface` and `--warning-border` for the text,
fill and edge of a tinted box. `InlineAlert`, `MapLegendNote`, notifications,
status `Badge` tones, `StatGroup` and `TextButton tone="danger"` read them.
`--destructive` stays the fill of a destructive action button.

UI-state tokens let a host theme recolour what used to be fixed sky and
slate: `--selected`, `--selected-border` and `--selected-focus` are a selected
result row's fill, edge and focus ring (`ResultRow` and `ResultRowDetail` with
the default `accent="theme"`), with `--selected-alpha` as the fill's opacity
(1 in light, 0.3 in dark, so the dark tint shows the surface under it);
`--link` and `--link-hover` colour `TextButton tone="accent"`; and
`--map-surround` is the band `MapSectionLayout` shows round its map. Their
defaults are Tailwind's sky and slate, the colours these parts had before.

Every corner derives from `--radius`: `rounded-sm` and `rounded` are 4 px less,
`rounded-md` 2 px less, `rounded-lg` equal, `rounded-xl` and `rounded-2xl` 4 and
8 px more. `rounded-full` stays a pill. Setting `--radius: 0` squares them all.

A host using Tailwind extends the same token names from
`@pgmaps/geo-toolkit/tailwind-theme.mjs`, so its markup and the package's agree:

```js
import { toolkitTheme, touchVariant } from '@pgmaps/geo-toolkit/tailwind-theme.mjs'

export default {
  theme: { extend: toolkitTheme },
  plugins: [touchVariant],
}
```

`Button` sizes `xs` (28 px), `2xs` (24 px), `icon-xs` and `icon-2xs` give dense
tool panels their controls without height overrides; `field` (32 px) matches a
dense form field, for a button that shares a row with one.

Responsive and dark variants use CSS `@scope` to stop at nested workspace
boundaries. Plan for Chromium/Edge 118+, Firefox 146+, and Safari/iOS Safari
26.4+ for that feature. Safari 17.4–18.x also implements it, but Safari
26.0–26.3 has an input/textarea styling regression. These are CSS feature
requirements, not a claim that every browser version has been tested. See
[MDN compatibility data](https://github.com/mdn/browser-compat-data/blob/main/css/at-rules/scope.json).

Map fill/outline colors and donuts are controlled by data/props, independently
of UI tokens. Changing the UI theme does not automatically replace a palette.
Keep reviewed light/dark palette variants under host control. Editorial stories
use their own scoped `--editorial-*` roles and stylesheet; see
[story integration](src/stories/README.md).

## Project and story boundaries

The project entry point exports structural scene/layer types plus reusable
codec/repository interfaces and adapters. `createProjectCodec` takes a host
parser, ID function and optional transport preparation function.
`parseProjectJson` and `exportProjectJson` validate both imported content and
exported transport forms. `createMemoryProjectRepository` supplies an in-memory
adapter; `createWebStorageProjectRepository` accepts a host storage port and
explicit key. Repository `list/get/save/remove` operations are asynchronous and
accept optional cancellation. The synchronous `createProjectCollectionStore`
adapter supports apps with existing synchronous lists. Its `inspect()` method
returns `{ projects, invalidCount }` without changing storage. Set
`skipInvalid: false` to reject a read, save or removal that would discard an
unreadable entry. Inspection still recovers valid siblings. An unreadable
collection envelope fails inspection. An explicit `write` replaces the list.

`importProjectFile` accepts any object with an asynchronous `text()` method.
`exportProject` and `shareProject` require host-provided export/share ports;
there is no default upload endpoint. `downloadProjectJson` is an opt-in browser
download adapter. Parsers, catalog normalization, storage namespaces, retention
limits and network authentication remain host configuration.

Native editorial JSON can be validated outside React using
`/stories/model/validate.mjs`.
`parseEditorialDocument` throws for invalid content;
`validateEditorialDocument` returns `string[]` errors (empty means valid).
Story layer contracts include GeoJSON line geometry and provider-rendered
`format: 'raster'` tile templates. Raster options specify tile size (256/512),
zoom range (0–22), and optional geographic bounds. Hosts own tile transport;
the validator rejects raster feature categories/joins and point PMTiles.
`MapPmtilesFillLayer` accepts `geometry: 'line'` for streamed linear networks;
its default polygon mode is unchanged. Line mode attaches hover and picking to
the stroke and supports expression-driven stroke opacity without replacing the
vector source when styles change.
`resolveLayer` supplies category-aware line strokes and optional
`lineFeatureOpacity` for highlighted lines without changing polygon outlines.

`EditorialDocumentRenderer` provides native editorial content, actions,
category selection, tours and chapter presentation around host-supplied
`renderMap`, optional comparison and shell adapters. `SceneStoryRenderer`
provides scene reading layouts with a host `renderMap` callback and optional
chrome. Both keep data transports outside the renderer. The host retains its
tile policies, loading, selection details, catalog and URL/storage integration.
Supply stable map nodes instead of recreating the map instance at every step.

Starting a map is GPU set-up (a WebGL context, its canvas and shaders) that
blocks the page for tens to hundreds of milliseconds, and a map that resizes
draws a blank frame. Network loading is rarely the cost once the style, tiles
and boundaries are cached. So, for a reader that moves between map views:

- Change values, focus and camera on one map rather than replacing it (see
  `featureState` above).
- Keep a view mounted once it has been shown, and when a different kind of view
  takes over, hide it at full size (`visibility: hidden`, absolutely positioned
  underneath) rather than unmounting it or using `display: none`. The same holds
  for tabs that switch between maps.
- Start the views a step will need before it is reached, one per idle moment
  (`requestIdleCallback`), after the current step's camera move has finished,
  nearest step first.
- Do not animate a map container's size. Move surrounding chrome by scrolling
  or transforming it so the map keeps its size.
- In a swipe comparison, raise the hover card above the clipped map and show
  both sides' values, since the pointer may be over either.

`/stories/storyScene`, `/stories/sceneController` and
`/stories/diagrams/storyDiagrams` are supported pure helper entry points for
camera fitting, category/legend resolution, scene-state transitions and diagram
layout. `/stories` also exports their functions for React consumers. The
current extraction provides validated JSON authoring and reusable rendering;
a visual project editor remains a separate capability. ArcGIS source-graph
adapters and PG Maps' full catalog orchestration stay host-owned.

### Edit history

`editHistory(initial)` from `/projects` starts an independent `EditHistory<T>`.
Call `commitEdit(history, next)` for the first change in a gesture, then
`commitEdit(history, next, { coalesce: true })` for its remaining changes.
This keeps the state from before the gesture as the undo target. A new change
clears redo. Commits retain up to 50 previous snapshots by default. Pass a
non-negative integer `limit` on each commit to set a different budget.

`undoEdit(history)` and `redoEdit(history)` return the updated history. Use
`history.current` for the editor and the lengths of `past` and `future` to
enable its controls. An unavailable action or a commit of the same value
(`Object.is`) returns the original history. Snapshots are shared by reference,
so update their contents immutably. Start fresh with `editHistory` when opening
a different project.

### Scroll through measured views

Use `@pgmaps/geo-toolkit/stories/scrollTrack` for a page with any number of stops.
`storyProgress(y, stops, transitions?)` returns a fractional index with smooth
interpolation in either direction. Positions must increase strictly. Each optional
pair sets the start and end of motion as fractions of that interval. The host
measures the page and supplies localized controls and its reduced-motion alternative.

```ts
import { bindStoryScroll } from '@pgmaps/geo-toolkit/stories/scrollTrack'

const track = bindStoryScroll({
  observe: [chapter, bar],
  measure: () => [chapterStart(), comparisonCentre(), chapterEnd()],
  transitions: [
    [0.08, 0.76],
    [0.22, 0.82],
  ],
  update: (position) => view.seek([plan, comparison, stack], position),
})
track.follow()
/* A button can call track.go(1). Use track.go(2, 'instant') for a deep link.
   On unmount call track.dispose(). */
```

## Generated area patterns

`/patterns` generates the organic hatch: short cubic strokes following waving
contour bands, as on a hand-hatched illustrated map. It is a pure function of
position and seed. Two windows that share the field's origin draw the same
strokes where they overlap, so map chunks, neighbouring polygons and the pieces
of a print meet without seams.

- **Recipe.** `OrganicHatchRecipe` is the saved contract: `type`, `version`,
  seed, spacing, band height, stroke width, curvature, colour, opacity, the
  field's `origin` and `scale` (output units per pattern unit).
  `parseOrganicHatchRecipe` refuses unknown versions and out-of-range values
  instead of substituting defaults. `ORGANIC_HATCH_PRESETS` holds art-directed
  starting points such as `northern-bc-reference`.
- **Where paint goes.** The pattern field, the chosen coverage and the land mask
  are separate inputs; the painted area is coverage ∩ land.
  `organicHatchSvgLayer` writes coverage shapes as sibling paths of one clip,
  so overlapping coverage is inked once, and puts the even-odd land clip
  outside it, so islands are painted and lakes are not. The coastline clips the
  strokes; it does not steer them.
- **Density.** `organicHatchStrokes` keeps the recipe's spacing for any window
  and throws a `RangeError` past `maxStrokes` rather than thinning silently.
  Only the legacy artboard writer `organicHatchSvgGroup` widens its spacing to
  stay under 30,000 strokes, and it reports that in `data-budget-limited`.
- **Patch style.** `patchHatchStrokes` draws the field patch by patch, as the
  page 8 reference is hatched: stacked waving ribbons, strokes square to them,
  each patch leaning its own way, strokes cut where patches meet. Every patch is
  generated on its own, so any window anywhere costs the same and agrees with
  its neighbours. A recipe with `style: 'patch'` is version 2;
  `ORGANIC_HATCH_PRESETS['page-8-reference']` is fitted to page 8 by measurement.
- **Screens.** `organicHatchTile` draws a seamless repeating tile for
  `fill-pattern`. The field is blended with itself to repeat, so its waves are
  calmer than an export's. `organicHatchChunk` draws a window of the open field
  exactly. Use it for cached chunks that reveal more of the same field as the
  map pans. Exports should draw the curves, not either image.

`MapHatchLayer` (from `/map`) draws a recipe on a live map as raster tiles of
the open field through a `pgmaps-hatch://` protocol, drawn in a worker and masked
to `areas` (`land` even-odd, `coverage` a union of polygons, in longitude and
latitude). Tiles meet without seams, a pan shows more of the same field, and an
aborted tile is dropped before it is drawn. The field is anchored at `anchor`
(default: the land's north-west corner) and drawn in CSS pixels of each tile's
zoom up to `maxFieldZoom`, past which the map enlarges the last level's tiles.
`renderHatchTile` and `prepareHatchAreas` (from `/patterns`) are the pure
tile maths.

A worker that fails (an error outside a job, a message the page cannot read, a
crash) does not leave tiles waiting: the renderer rejects the tiles it held,
starts a new worker and sends it the areas again, up to
`HATCH_WORKER_MAX_RESTARTS` times, then draws on the page's thread. The layer
then asks for its tiles again (MapLibre does not retry a failed tile), keeping
what is on screen meanwhile. `onStatus` reports the layer's tile work
(`MapHatchStatus`: tiles being drawn, the last failure, worker or page), so a
host's "updating" note can follow the tiles rather than its own settings.

`MapGrowingInkLayer` (from `/map`) draws marks that grow with the zoom on the
GPU, instead of swapping one level's picture for the next. A tile of level n
holds each mark twice, as the level starts (zoom n − 1) and as it ends (zoom n),
and the shader draws it in between, so a scroll re-renders nothing and asks for
no tile until a new level begins. A tile at its end is its four children at
their start.

- `marks: 'strokes'` takes tiles of `growingHatchTile(prepareInkAreas(areas),
recipe, id, { edge, shade })` (`/patterns`, no DOM, for a worker): each stroke
  parts in two as the map comes closer and new ones grow in between, so the
  recipe's spacing holds at every zoom. `shade` weighs strokes by a value over the
  ground. It is the same recipe drawn by other rules, not the field
  `MapHatchLayer` draws: the two do not match stroke for stroke.
- `marks: 'stamps'` takes records of `GROWING_STAMP_BYTES` (16, little-endian):
  four Int16 (x, y, and size at start and end, in 1/`GROWING_INK_UNITS` CSS pixel),
  then cell of the `sheet`, timing (0–255), mirrored (0 or 1), and the mark's place in the
  tile, x and y (1/256 of a side), and three spare. Write them north to south: later ones are drawn over
  earlier ones. Size 0 at the start is a mark that is new in the level.
- `load(tile)` returns the tile, or null where it holds nothing. Change `version`
  when the marks change: the old ones stay until each tile is replaced. A failed
  tile is asked for again, up to three times.
- While a tile is being made, its nearest ancestor stands in for it, cut to the
  tile, or its children do, so the layer never blanks. New tiles ease in unless the
  reader asks for reduced motion.
- `onStatus` reports `{ drawing, error }` as `MapHatchLayer`'s does. The layer takes
  no pointer and draws flat: use `MapHatchLayer` on terrain or a globe.

`MapFillLayer` takes `fillPattern` (a `MapStyleImage`: id, size, RGBA,
`pixelRatio`) in place of `fillColor`. `retainMapImage` from `/map` is the lease
it uses: it adds the image, re-adds it after `styleimagemissing` and removes it
when the last layer releases it. Change the image's id whenever its pixels
change.

## Print layouts

`/layout` draws a page of map frames and map surrounds. Everything is in points from the top left corner of the page.
Each builder returns `Mark`s for a box of its own, and `placeMarks` puts them on the page:

```ts
import { legendMarks, pagePdf, pagePoints, PAGE_SIZES, placeMarks, scaleBarMarks } from '@pgmaps/geo-toolkit/layout'

const page = pagePoints(PAGE_SIZES[0], true) // Letter, landscape
const marks = [
  { type: 'image' as const, x: 36, y: 36, width: 540, height: 540, jpeg, pixelWidth: 2250, pixelHeight: 2250 },
  ...placeMarks(legendMarks({ width: 180, height: 300 }, items, { title: 'Legend' }).marks, 594, 36),
  ...placeMarks(scaleBarMarks({ width: 180, height: 30 }, { scale: 50_000 }).marks, 594, 546),
]
const file = pagePdf(page, marks, { title: 'Study area' })
```

- `pageSvg` and `pagePdf` take the same marks, so what is on the screen is what is printed. Text is measured with
  Helvetica's own widths (`textWidth`), without a browser.
- `textMarks` takes a text, or parts of one with a style of their own; `align: 'justify'` fills every line but the last
  of a paragraph, and `vertical` puts the text at the top, the middle or the bottom of its box. `textExtent` says how much
  room a text takes and `fittedText` how small it has to be for its box.
- A text style is `size`, `color`, `font`, `bold`, `italic`, `underline`, `strike` and `textCase` (`upper`, `lower` or
  `small` for small capitals). Tables, grids and scale bars take one as `text`, a legend one for each of its kinds of
  text. The widths of Helvetica, Times and Courier are built in, with those of Arial, Times New Roman, Courier New and
  Liberation's fonts, which are the same; for others give `measureTextWith` a function that measures, such as with a
  canvas.
- A PDF has real lines and letters, and a map frame as the JPEG it is given. Its built-in fonts, the three
  above, cover Western European languages; `pdfCanWrite` says when a page has other letters or fonts, and then the host
  draws the SVG into one picture.
- `scaleBarMarks` takes the widest round division that fits.
- `legendMarks` lays out items of a name, a heading and classes. What does not fit its box goes as `fitting` says:
  `columns-size` (the default) goes on in the next column when one is full and then makes the letters smaller, down to
  `least`; `size` only does the second and `columns` only the first; `frame` keeps the letters and tells in `box` how
  large the box has to be; with `manual` a column starts at the items with `newColumn`. Its answer has the `size` the
  letters came to and whether everything `fits`. `wrap` breaks labels at a width, `texts` styles the title, names,
  headings and labels, and an item can have `texts`, a `patch` size, `labelFirst` and `together` of its own.
- `printHtml(page, marks, { paper, tiling, title })` is a document that prints the page in a browser with nothing cut
  off, scaled or spilt onto a blank sheet: on paper of its own size, or of another at its own size (`actual`), made to
  fit (`fit`) or over several sheets (`tile`); `printSheets` has the sums. `printDocument(html)` opens the browser's
  print window for it, where the printer and the copies are chosen.
- `pagesPdf([{ page, marks }, …])` writes several pages into one PDF. A picture that pages share, as the same
  `Uint8Array`, is in it once.
- A `path` and an `image` take a `clip`, the corners of an area outside which nothing shows, and a `text` a `turn`.

### Map frames, grids and map series

A map frame is a box on the page and a camera, `{ lng, lat, zoom }`, of a Web Mercator map with a world of 512 pixels at
zoom 0, drawn at 96 pixels for an inch of paper. All of this is computed without a map or a browser:

```ts
const camera = cameraOnBounds([-123.4, 48.9, -122.3, 49.6], frame, 250_000) // or without the scale, to fit
const { marks, interval } = gridMarks(camera, frame) // a graticule
const utm = gridMarks(camera, frame, { system: coordinateSystem(26910)!, parts: ['lines', 'labels', 'corners'] })
const locator = extentInFrame({ ...frame, camera }, { ...small, camera: wide }) // an extent indicator's corners
```

- `cameraScale` and `zoomAtScale` go between a zoom and a scale at a latitude; `frameView(camera, frame)` between
  longitude and latitude and points of the frame. `frameRing` is the outline of a rectangular or an elliptical frame.
- `gridMarks` draws `lines`, `ticks`, `labels`, `corners` (the coordinates of the corners), `interior` labels and
  `crosses`. The interval follows the scale unless it is given, and comes back with the marks. Labels lie outside the box.
- A map series has a page for each feature of an index layer: `seriesOrder(values, descending)` sorts them,
  `seriesCamera(bounds, frame, fit)` fits each with a margin (percent, inches or millimetres of the page, or metres) and a
  rounded scale, or at one scale, and `pageRange('9, 5-7, 2', count)` reads which pages to export.
- `tableMarks(box, fields, rows, options)` lays a table out: one column as wide as the box, or several beside each other
  when the rows are too many. Its answer says how many rows and fields there was room for.
- `alignBoxes`, `distributeBoxes`, `boxAround`, `linesOf` and `snapTo` place elements; `guidePlaces` and `rulerTicks` are
  for guides and rulers.

## Exports and display formatting

`/export` serializes tables and saves files. `toCsv(columns, rows, options)`
writes a header and one line per record; a string column reads that field (or
array position), and `{ header, key }` or `{ header, value(row, index) }`
relabels or derives a cell. `csvRows` writes rows as given for report layouts
with blank or ragged lines. Every cell is quoted and lines end in CRLF unless
`quote: 'needed'`, `delimiter` or `newline` say otherwise. `guardFormulas`
(default on) prefixes text a spreadsheet would run as a formula with `'`;
numbers and numeric text such as `-122.7` are left alone. `bom: true` prepends
a UTF-8 byte order mark for Excel. `downloadBlob` and `downloadText` save
through a temporary link and release the object URL after
`DOWNLOAD_URL_LIFETIME_MS`, because WebKit cancels downloads whose URL is
revoked synchronously. Hosts choose filenames, MIME types and which fields leave
the application.

```ts
import { downloadText, toCsv } from '@pgmaps/geo-toolkit/export'

const csv = toCsv(['id', { header: 'Population', key: 'population' }], rows, { bom: true })
downloadText(csv, 'regions.csv', 'text/csv;charset=utf-8')
```

`/format` pins `DEFAULT_LOCALE` (`en-CA`) so output does not change with the
viewer's browser settings; the toolkit's own counts and default chart labels use
it too. Formatters take a `fallback` for missing values where they have one. `formatMeasure(value,
unit, options)` attaches `%`/`percent` without a space, formats `CAD`/`$` as
Canadian dollars, and places any other unit after a space, rounding to one
decimal unless `Intl.NumberFormatOptions` say otherwise. Hosts own unit
vocabulary, such as which units are bare counts.

### DXF drawings and Wavefront OBJ geometry

`toDxf(entities, { comments })` writes ASCII AutoCAD 2000 DXF in local metres. Each `DxfEntity` supplies a layer and a flat polyline (`points` and optional `closed`), a polyline in space (`path`, with Z up) or a circle (`center` and `radius`). Supply one outline per ring. The writer normalizes layer names to uppercase and accepts ASCII letters, digits, underscores and hyphens. The host chooses the origin, projects the points and identifies hole layers.

`toWavefrontObj(objects, options)` writes named objects, polygon faces and
polylines as plain text. Supply a sequence of `ObjObject` values. Each
`ObjVertex` is a finite `[x, y, z]` tuple in the host's coordinate system.
Keep faces in winding order and omit the closing vertex. Repeat the starting
vertex to close a polyline. The host supplies units, elevation reference and
any triangulation.

```ts
import { toWavefrontObj, type ObjVertex } from '@pgmaps/geo-toolkit/export'

const a: ObjVertex = [0, 0, 3]
const b: ObjVertex = [4, 0, 3]
const c: ObjVertex = [4, 5, 3]
const obj = toWavefrontObj([{ name: 'Roof', faces: [[a, b, c]], lines: [[a, b, c, a]] }], {
  comments: ['Local metres, Z up'],
})
```

The writer assigns one-based indices across the file and reuses equal output
positions within each object. `reuseVertices: false` keeps each occurrence
separate. Set `precision` to a fixed number of decimal places (0–100) when
needed. The default keeps the original numeric precision. Pass file or object
`comments` without a leading `#`. The writer keeps each comment on one line
and converts object names to single tokens. Faces with missing coordinates,
coincident vertices or collinear vertices after rounding are rejected.

An object can also carry an indexed triangle `mesh` (`positions`, `indices` and
optional `normals`), written vertex for vertex. To colour objects, give each a
`material`, name the `.mtl` file in `materialLibrary` and write that file with
`toObjMaterials`. Readers look for it beside the `.obj`.

### Print sheets

`paperSizeMm(format, orientation)` returns a `SheetSize` with `widthMm` and
`heightMm`. `PaperFormat` accepts A1 through A4, Letter, Legal or Tabloid.
Use `'portrait'` or `'landscape'`.

`fitSheetDrawing({ widthM, heightM }, frame, denominator, maxBarMm = 50)`
centres an orthographic drawing at a scale of 1 to `denominator`. Pass the
printable frame after reserving space for margins and legends. Check `fits`
before using the offset, dimensions and scale bar in paper millimetres.
Oversized drawings keep the requested scale.

`printSheetHtml(title, paper, pages)` accepts complete SVG page strings with
the paper aspect ratio. It returns a standalone document with one image per
page, physical print dimensions and no scripts. Set the browser to 100%,
disable fitting and headers, and verify the printed bar before measuring.

## Versions and reuse

During local development, run `npm run toolkit:watch` from the host repository
alongside its dev server. The watch build updates package exports without
discarding the previous working build on a compilation failure; it does not
run PG Maps' dataset preparation. `npm run toolkit:watch:check` exercises that
recovery path. `npm run toolkit:pack:check` verifies the actual distributable
artifact, including pure entry-point imports and its dependency boundaries.

Pin a package version or reviewed artifact, build against its declarations and
exercise the standalone consumer before updating a production site. During
`0.x`, a minor release may change the supported API; patch releases should
preserve it. Keep host adapters at compatibility boundaries. Review changes to
calculation semantics, published thresholds and saved project formats explicitly
even when a TypeScript build succeeds. Other websites receive improvements when
they upgrade their dependency and rebuild.

The package carries the repository's existing MIT license with its contributor
notice. Modules adapted from [OpenIndoorMaps](NOTICE-OpenIndoorMaps.md) retain
their Apache 2.0 license. Dataset, tile-provider, imagery and third-party dependency licenses
remain those of their respective sources; package licensing does not grant
rights to external data.

## Charts and dashboard controls

Import charts from `/visualizations/react`; the pure `/visualizations` entry
still loads without React. Import `DashboardToolbar`, `RangeControls`,
`SeriesLegend`, `SelectedSeriesList` and `FullscreenPanel` from `/ui`, and include
`/styles.css`. The host chooses layout and supplies its theme variables.

Wrap a chart subtree in `ChartMarksProvider` from `/visualizations/react` to supply a shared drawing style. Time series, columns, line bands and scatter use the pinned GraphKit renderer. The provider accepts `axis` styling, a canvas `drawPoints` callback per projected series, a signed `Measure` for selectable and share bars and `Rect` and `Point` components for reports. Each omitted renderer uses the built-in drawing. Charts retain their interactions, labels and missing-data policy.

- `TimelinePlot` exposes single and dual value axes, mixed columns and lines,
  optional gradients and a numeric time window. Supply `onRange` for a navigator
  and `xAxis.time` for calendar ticks. Arrow keys inspect rows. Arrow keys on
  each range handle adjust the window. Double click to reset.
- `TimeSeriesChart` takes sorted wide rows `{ x, [seriesId]: number | null }`,
  descriptors `{ id, label, color }`, a controlled numeric `range` and `onRange`.
  Dragging or brushing emits `[min, max]`; selecting the whole navigator emits
  `null`. Hosts filter downstream inputs and exports using that range.
- `LineBandChart` takes series with sorted points `{ x, y, range? }`.
  `y: null` leaves a gap; optional `range: [low, high]` supplies the drawn band.
  The component never calculates means or interprets a band as uncertainty.
  Opt into `highlightOnHover` to emphasize the nearest line, dim the others and
  show only that line's original point in the tooltip. Null gaps are not bridged.
- `TimeSeriesChart` accepts an optional numeric `yDomain`; hosts can supply a
  baseline and rounded bounds with matching `yAxis.ticks`. Its Y label is vertical.
  `showPoints` adds colored markers to the plot and navigator for sparse or
  aggregated observations. Tooltips retain each descriptor's label and units.
  Chart tooltip cards wrap long content and stay within the measured chart slot.
- `TimeSeriesChart` also takes opt-in `references` (`{ id, value, label, color?,
dashed?, extendScale? }`: horizontal threshold lines such as an objective) and
  `bands` (`{ id, from, to, color, label?, opacity? }`: published classes drawn
  behind the lines; a `null` end runs to the plot edge). Bands never change the
  scale. A reference is drawn only where the automatic scale already reaches it,
  unless `extendScale` widens the scale to keep it in view: a threshold far above
  the readings would otherwise flatten them.
- `TimelineColumnChart` draws a regular series (one row per step, `{ x, y }`)
  as columns in host-supplied class colours (`colorFor(value)`), with a step
  that has no observation drawn as a full-height hatched column, so a missing
  hour never reads as a low value. It takes the same controlled `range` /
  `onRange`, drag and navigator as `TimeSeriesChart`, plus a fixed `yDomain`
  for an index. `regularColumns(observations, step)` builds the rows: every step
  from the first to the last, `null` where nothing was published, and an
  observation off the step grid dropped rather than moved. Neither classifies,
  aggregates nor interpolates.
- `ScatterPlot` takes colored point arrays `{ x, y, ...metadata }`.
  It draws all visible finite points on one high-DPI canvas; a nearest-point
  tooltip receives the original typed point. Radius, opacity, hit radius and
  an optional identity line are configurable.
- XY charts take finite, increasing `extent: [xmin, xmax, ymin, ymax]`, accessible
  `label`, numeric axis formatters/labels, configurable `yAxis.width` and a height. They keep zoom locally
  unless `zoom` / `onZoom` control it. Drag selects a rectangle, `+` zooms and
  `Home` resets. Zoom and fullscreen preserve the mounted chart instance.
- `ChartViewport` reports the available height of a host-styled slot, committed
  before paint, so a sibling opening or folding beside the chart never leaves it
  drawn at the old height; `SizedChart` observes width. For custom renderers, `XYPlot` and canvas points
  accept plot insets, including axis sizes, to align pointer and draw coordinates.
- `captureChartSvg(element, { title?, subtitle?, series?, includeOverlays? })` resolves theme CSS
  and captures SVG plots/axes and canvas observations in a standalone SVG Blob,
  with its pixel width/height. Canvas points are embedded as PNG. By default
  the snapshot omits GraphKit's temporary SVG overlays. Set `includeOverlays`
  to retain a controlled cursor and its active points, for example during playback.
  Controls and HTML hover cards are always excluded. `rasterizeChart(snapshot, mimeType, scale?)`
  returns PNG/JPEG (default scale 2). Hosts own filenames, downloads and PDF
  packaging. These are browser-only helpers in `/visualizations/react`.
- `FullscreenPanel` accepts opt-in `menuActions` (`id`, `label`, `disabled?`,
  async `onSelect(panelElement)`) and `help` for a compact options/help dialog.
  Action errors and progress remain in the dialog; closing it preserves
  fullscreen/zoom and returns focus to its trigger. `loading` shows a nonblocking
  spinner and marks the panel busy. No export formats or data policy are assumed.
  `dialogOptions` can inject a standalone host's theme and `onOpenEffect` chrome
  integration; otherwise the nearest workspace supplies them.
- `FullscreenPanel heading` replaces the visible title with the host's node, such
  as a view picker whose value already names the panel. `title` remains the
  panel's accessible name, a visually hidden `h2`, and the window/tab title.
- `FullscreenPanel detachable` adds a header chooser for **Open in new window**
  and **Open in new tab**. Each view is a React portal in the same live state
  tree, so controlled selections and edits update the host immediately.
  Outside a managed layout a compact **Show panel** / **Return to workspace**
  row replaces the panel. Closing or
  reloading the child returns the panel; unmounting or leaving the host closes
  its children. Keep the host open. Browser preferences ultimately choose the
  window/tab presentation, and blocked pop-ups show an inline retry message.
  Host styles, ancestor classes, theme variables and branding follow the panel;
  nested toolkit dialogs use its document. The view remounts on detach/return,
  so keep state that must survive above the panel and use `ownerDocument` for
  custom DOM listeners and portals. The render child's expanded flag is true
  while detached, so a view fills its window and hides workspace resize grips.
  `detachNote` says under the two choices what moving the panel costs (a map
  rebuilt in the new document, say). `detachUnavailable` says why it cannot move
  now: the choices stay listed, focusable and inert, with the reason under them,
  the panel offers no saved-layout reopening, and a panel that is out when the
  reason appears returns to the workspace. `PanelWindowButton` takes the same
  two as `note` and `unavailable`.
  `/ui` also exports `usePanelWindow(title)` and `PanelWindowButton` for custom
  frames: call `open(mode, sourceElement)` synchronously from the user's click,
  render a portal into `container` while non-null, and use `close`/`focus` for
  host controls. Each hook owns one child, independently of other panels.
- Wrap a reclaiming layout in `PanelWindowProvider`, and each stable pane in
  `PanelWindowSlot id="plan"`. `usePanelWindows()?.panels` reports the detached
  panels and their `slot` ids, so the layout excludes those slots from sizing
  and separators while keeping their React trees mounted. Managed panels render
  no placeholder. `PanelWindowControls` supplies one compact **Detached panels**
  button with Show/Return actions even if every pane is detached. Registries are
  independent per provider; detaching never changes saved layout preferences.
  Custom frames can join through `usePanelWindowRegistration` with `title`,
  `detached`, `focus` and `restore` from their window controller.
  Pass `open`, `mode`, `snapshot`, `place` and `error` too to support saved
  window arrangements. `snapshot()` on the registry returns serializable
  `PanelWindowLayout` entries (`slot`, `mode`, optional `width`/`height` and
  `left`/`top`). `parsePanelWindowLayouts` strictly validates them without a DOM.
  `applyLayout(entries, key?, force?)` reuses matching windows, requests their
  saved bounds, returns other panels, and queues missing ones in the shared
  controls. `PanelWindowLayoutRestore layout={entries} layoutKey="…"` restores
  once for that key and configuration, independently of a hidden picker.
  Missing panels open only from a button click, one per gesture; blocked attempts
  remain retryable. `openSaved(slot)` and `skipSaved(slot)` serve custom controls.
  The host owns persistence. Keys prevent rerenders or duplicate control mounts
  from reopening a panel the user closed; `force` explicitly reapplies a layout.
- `RangeControls` accepts two controlled string fields (date, number, time or
  datetime), field constraints, preset descriptors and reset/onChange callbacks.
  Hosts validate edits and calculate presets; no default date or domain policy
  is embedded in the component.
- `SeriesLegend` and `SelectedSeriesList` accept `{ id, label, color, visible,
detail? }` and controlled toggle/remove callbacks. The host owns color slots
  and selection limits. `DashboardToolbar` uses its own container width to
  switch between a single row and wrapped controls (`inlineAt`, default 1000px).

Numeric x can represent UTC timestamps, elapsed hours or another ordered measure.
Zero and negative values remain observations; nulls remain gaps. `numericExtent`
ignores missing/nonfinite values and pads constant domains. Pass complete inputs
for the timeline navigator; supply independently filtered inputs for other plots.
There is no implicit global coordination, fetching, aggregation or CSV transport.

```tsx
import { LineBandChart } from '@pgmaps/geo-toolkit/visualizations/react'
;<LineBandChart
  label="Energy output envelope"
  height={280}
  extent={[0, 24, -5, 15]}
  xAxis={{ format: (hour) => `${hour} h` }}
  yAxis={{ label: 'kWh' }}
  series={[
    {
      id: 'solar',
      label: 'Solar',
      color: '#d97706',
      points: [
        { x: 0, y: 0, range: [-1, 1] },
        { x: 12, y: 10, range: [8, 12] },
      ],
    },
  ]}
/>
```

`examples/toolkit-consumer/src/ChartExperience.tsx` demonstrates the full API with
non-water data. Its `/charts` browser suite verifies linked ranges, a missing
line segment, zero-point tooltip metadata, stable colors, canvas rendering,
fullscreen/zoom preservation, container resizing and independent workspace state.

## Bar charts and histograms of a table

`/visualizations/table-chart` turns rows `{ id, values }` into bars, and
`/visualizations/table-chart-layout` places them for SVG, canvas or print. Neither
draws anything, so a page keeps its own look. `tableSeries` hands the bars to
`CartesianPlot`, and `tableFigure` from `/visualizations/table-figure` to
`renderChartSvg` and the chart editor. The code and its tests are GraphKit's.

```ts
import { chartData, shareOf } from '@pgmaps/geo-toolkit/visualizations/table-chart'
import { layoutOf } from '@pgmaps/geo-toolkit/visualizations/table-chart-layout'

const data = chartData(chart, rows) // groups of { key, label, ids, values }
const layout = layoutOf(chart, data, 640, 320, (text, size) => measureText(text, size))
```

- Each group lists its records' ids, so pressing a bar can select them, and
  `shareOf` says how much of a bar the selected records make up.
- Records without a category are counted in `uncategorised`, or get a bar with
  `nulls`. Empty numbers are counted in `empty`, never read as 0. Past
  `mostGroups` (100) categories the rest are only counted, in `total`.
- A histogram takes `bins`, or Sturges' number up to 32. The last bin holds its
  upper edge.
- `scaleOf` always keeps 0 unless a minimum or maximum says otherwise.
- `sortRows` in `/calculations/table-rows` orders rows as an attribute table does.

## Line, pie and split charts of a table

`/visualizations/series-chart` and `/visualizations/series-chart-layout` go with the
two above: the first counts, the second places. They draw nothing either.

```ts
import { lineData, pieData, splitBars } from '@pgmaps/geo-toolkit/visualizations/series-chart'
import { lineLayout, pieLayout } from '@pgmaps/geo-toolkit/visualizations/series-chart-layout'
```

- `splitBars(chart, field, rows)` gives each value of `field` a series of its own.
  Past `mostSeries` (50) series the rest are only counted.
- `lineData` puts dates in intervals (`autoInterval` picks one), or numbers in
  their own order. Empty intervals are zero, a break or passed over; the first or
  last interval can be left out where the data does not fill it.
- `pieData` gives slices by count or by the sum of a field, with small ones under
  `threshold` percent put together. Negative sums have no slice.

## Steps of time

`/calculations/time-steps`: `parseTime` reads dates, date texts and years as UTC
milliseconds, and `addTime`, `snapTime`, `floorTime` and `timeBetween` work in
`timeUnits` from milliseconds to centuries. A month added to 31 January ends on the last
day of February. `timeUnitFor` picks a unit for a span and `timeText` writes a time as
exactly as that unit needs.

## Linked dashboard controls

`SelectableBarChart` from `/visualizations/react` takes an accessible `label`, ordered
`items` (`CategoricalBar`), `selectedId` and `onSelectionChange`. Give each category
a stable string `id`, `label`, `color`, numeric or null `value` and optional
`detail`, `ariaLabel` and `tooltip`. Signed values share a zero baseline.
`formatValue` formats finite numbers. Null and nonfinite values show
`missingLabel` (default —). Even a missing category can select records.
Activate a bar by click, Enter or Space, then activate it again to emit null.
Pass the same selection to sibling charts. Keep the input categories intact and
apply the filter to the map, list or export in the host.

`orientation="horizontal"` draws one row per category (label, bar, value)
against the largest value, for many categories or a narrow side panel; values
there must not be negative.

`PeriodStrip` from `/ui` is a row of periods, each a value tile in its class
colour: an observation and the forecasts after it, the years of a series, a set
of averaging windows. Items are `{ id, label, value, color?, detail?,
ariaLabel? }`; a `null` value shows `missingLabel` on a neutral tile, never a
guessed colour, and text on a tile follows `readableTextColor`. Without
`onSelect` it is a read-only list; with `selectedId` and `onSelect` it is a
radio group a map or chart can follow. The host supplies the published values
and labels; the strip never classifies, rounds or reorders them.

`ScaleLegend` takes opt-in `binLabel(bin, index)` to name a class (a published
category such as "Moderate risk") in place of its numeric range, and `marker`
(`{ value, label? }`) to point at one observation on the bar, placed by the same
numeric positions as the bins and clamped to the ends; a missing value draws no
pointer. `scaleLegendPosition(legend, value)` returns that position from 0 to 1
for a host's own marks.

`SearchableSelectField` from `/ui` takes a `label`, `allLabel`, nullable string
`value`, `onValueChange` and an ordered array of `SearchableOption` records.
Search matches the ID, label and optional detail. Enter accepts the first match.
Down moves into the virtual list where arrows, Home and End navigate.
The all-items row emits null. A parent selection can scope the options and reset
its dependent values together. Replacing options alone never clears a value.
Use `disabled` while loading and `dialogOptions` for the host's theme, portal
container or open effect.

```tsx
const [district, setDistrict] = useState<string | null>(null)
const [park, setPark] = useState<string | null>(null)
const changeDistrict = (id: string | null) => {
  setDistrict(id)
  setPark(null)
}
const choices = parks.filter((p) => district == null || p.district === district)
return (
  <>
    <SelectableBarChart label="Visits" items={districts} selectedId={district} onSelectionChange={changeDistrict} />
    <SearchableSelectField label="Park" allLabel="All parks" options={choices} value={park} onValueChange={setPark} />
  </>
)
```

### Zoom limits and polygon labels

`MapFillLayer`, `MapLineLayer`, `MapCircleLayer` and `MapGeoJsonLayer` accept
`minZoom` (inclusive) and `maxZoom` (exclusive). The renderer applies the same
limits to outlines, selections and feature picking. These are display limits.
They do not change source resolution. Use `inLayerZoomRange(zoom, range)` for
matching controls.

`MapPolygonLabels` from `/map` accepts the same limits and `visible`. It places
click-through HTML markers on settled views, including on raster styles without
glyphs. Supply filtered `items` in priority order and return an interior point
from `getAnchor`. A null anchor or label skips the record. Earlier labels win
collisions. Use `className`, `labelWidth(text)` and `labelHeight` to tune the
style and estimated footprint in pixels. Opt-in `getClassName(item)` and `getStyle(item)` style
one label, such as a value badge whose text follows its class colour.

```tsx
<MapCircleLayer data={dots} color="teal" maxZoom={9} />
<MapFillLayer data={polygons} fillColor="teal" minZoom={9} />
<MapPolygonLabels items={shown} minZoom={9} getId={p => p.id}
  getAnchor={p => p.anchor} getLabel={p => p.label} />
```

See the independent consumer's `/dashboard` route for a working example.

### Labels and markers drawn by the map

`MapSymbolLayer` from `/map` draws text and marker images from GeoJSON in WebGL, for a
map whose style has glyphs: hundreds of labels, labels along lines, and collisions
against each other. `text` is a literal or an expression (`['get', 'label']`; line
breaks are kept), `font` a glyph stack of the style, and `placement` `point`, `line`
(repeated every `spacing` pixels) or `line-center`. A point's label takes one
`textAnchor` with a `textOffset`, or tries the sides in `textVariableAnchor` in turn
at `textRadialOffset`. `icon` names one of `images` (`MapStyleImage`s). It is
click-through: pair icons with a `MapCircleLayer` to pick them.

A polygon label needs a point: `interiorPoint(geometry)` from `/calculations` is the
place inside farthest from the outline, holes respected, and `longestAxis(geometry)`
the direction the polygon lies in, for text along it (`textRotate` is clockwise, so
negate it). `roomAround(geometry, point, angle)` says how long a label can be there, along
and across. All are planar: pass projected or locally scaled coordinates where the angle
matters.

### Symbols of several layers

`MapTextLayer` from `/map` draws texts that belong to the ground, as annotation does: they keep their size in metres and
turn with the map, and none is left out for another. `text-box` geometry goes with it, in the map's own plane (`toPlane`,
`fromPlane`): `boxAt` puts a text's box at a point it is lined up with, `boxRing` and `boxOf` go between a box and its
polygon, and `lettersAlong` sets letters along a curve, for a text whose letters each go in as a `MapText`. `placeTexts` finds room for labels at one scale, each clear of
those before it: beside points, inside polygons and along lines, with the bent line under the letters where one bends.

```tsx
<MapTextLayer
  texts={[
    {
      at: [-123.1, 49.3],
      text: 'Howe Sound',
      size: 80,
      angle: 20,
      color: '#004da8',
      font: ['Georgia Italic', 'Georgia'],
    },
  ]}
/>
```

`MapSymbolLayers` from `/map` draws points, lines or areas with a list of symbol layers, the first on top: `stroke`
(width, dash, ends, corners), `fill`, `hatch` (angle, separation) and `marker` (at each point, along a line, at its ends,
corners or middle, in rows or at random in an area, or at its centre). Sizes are points of 1/72 inch. Strokes and fills
take the effects `offset`, `donut` (a band inside the edge), `buffer` and `move`.

```tsx
<MapSymbolLayers
  data={parks}
  geometry="polygon"
  layers={[
    { kind: 'stroke', color: '#6e6e6e', width: 0.7, join: 'round' },
    { kind: 'fill', color: '#828282', opacity: 0.6, effects: [{ type: 'donut', width: 6 }] },
  ]}
/>
```

`stops` (`[zoom, times][]`) grows it with the zoom, and `orderOf` puts one layer of the symbol among those of others, so
that crossing roads join. `symbolPlan` is the same as plain MapLibre layers. `symbolLayerMarks(box, geometry, layers)`
from `/layout` draws the patch for a legend from the same list, `symbolTile` a seamless piece of a hatching or of rows of
markers; `DrawMarker` lets the host draw shapes beyond `MARKER_SHAPES`. MapLibre draws one layer of all features before
the next, so each feature's own stack (ArcGIS Pro's No Join) is not possible, and a line cut into tiles may show the
ends of dashes.

`heatPeak(points, radius)` from `/map` is the highest density a `MapHeatmapLayer` of these
points reaches, from their places in pixels: an intensity of `1 / heatPeak(…)` gives the
densest spot the ramp's last colour, for all points or only those in view.

```tsx
<MapSymbolLayer
  data={anchors}
  text={['get', 'label']}
  font={['Noto Sans Regular']}
  haloColor="#fff"
  haloWidth={1.3}
  minZoom={9}
/>
```

## Clicks, draw order and host-painted rasters

`MapFillLayer` and `MapCircleLayer` support `interactive={false}` for background
polygons, markers and drawing tools. It leaves the data, styling and controlled
selection in place while releasing hover highlights, tooltips, click popups
and the pointer cursor. Fill layers also release zoom gestures. Interaction
defaults to enabled. On circles, `hoverEnabled={false}` only suspends hover
and preserves clicks.

`onFeatureClick` on `MapFillLayer`, `MapCircleLayer`, `MapExtrusionLayer` and `MapLineLayer`
receives the feature id, a `MapFeatureClickEvent` (modifier keys plus the
clicked `lngLat`, null for synthetic clicks) and the feature's properties. For a
plain HTML popup at the click, pass `clickHtml` instead; it mirrors `hoverHtml`
and, like it, inserts the returned string as HTML, so escape interpolated data
(`escapeHtml` from `/ui`). The click card draws its own frame and close button, so
give it unframed markup: `mapPopupHtml` from `/ui` takes the same title and rows as
`mapTooltipHtml`, which is the framed hover card. The button, Escape or a click
elsewhere on the map closes it, and while it is open the layer shows no hover card
for the same feature.

`onFeatureHover` on `MapFillLayer` is called when the feature under the pointer
changes, with its `idProperty` value and properties, and with `null` when the
pointer leaves the layer: once per change, not on every move. Pair it with
`featureState` to recolour the map relative to the hovered feature.

A click that does something (`clickHtml` or `onFeatureClick`) takes the layer's
hover card down. Where interactive layers overlap, the topmost one under the
pointer shows its hover card and every layer receives the click. `pickPriority`
(fill, circle, line, PMTiles fill and `MapGeoJsonLayer`; default 0) changes that
where a layer is outranked: the layer of higher priority shows its card and takes
the click, whatever the draw order, and a lower one under it neither shows a card
nor fires. Give a large area that holds smaller things (a study area) a negative
priority, so a point, line or block inside it answers first.

`layerOrder` places a layer's group among the other ordered layers (higher draws
on top) whatever order their data arrives in. Fill, circle, line, extrusion, raster,
heatmap, canvas and image layers all accept it; layers without it draw where
they were added. `MapLineLayer` also takes a `filter` and a URL for `data`.

`mapLayerCards(map, layerId)` returns the `hoverHtml` and `clickHtml` a layer has
now (`{ hover, click }`, null where it has none), for a host that carries the map
elsewhere, such as a saved page, and wants the same cards there.

`MapGeoJsonLayer` draws an arbitrary FeatureCollection — an uploaded overlay,
say — in one colour: polygons filled and outlined, lines stroked, points as
circles, all sharing `layerOrder`, `clickHtml` and `hoverHtml`.

`MapCanvasLayer` pins a canvas the host paints (an interpolated surface from a
worker) to four corners; build them with `boundsToQuad({ west, south, east,
north })`. Change `revision` after repainting so MapLibre uploads the new
pixels, or set `animate` for a canvas that changes every frame.
`MapImageLayer` does the same for an image URL, or for decoded pixels: pass `image` (an
`ImageBitmap`, `ImageData`, canvas or image element) in place of `url` for a picture made in the
browser, and MapLibre uploads it as it is, with no PNG encode, request or decode. That needs
MapLibre 6.18 or later; on an older one the layer encodes the pixels to a data URL itself. A new
`url`, `image` or `coordinates` replaces the picture in place: MapLibre keeps the old picture at its
old corners until the new one is there, so hand the layer a picture and its corners together and
never unmount it to change either. `attribution` puts a credit in the map's attribution while the
layer is on, which the style spec gives an image source no field for. Pass `id` when the host has
to look the source or layer up; otherwise one is generated.
A host running its own timed drawing, such as a crossfade, passes `onSource` to receive the
`CanvasSource` and calls `play` and `pause` itself; `revision` is then ignored. `id` names the
source and layer, and `beforeId` can be a function that finds a layer once the style is ready.

`MapRasterLayer` takes `fadeDuration`; use 0 for data rasters that must not blend while
tiles load.
`bounds` limits tile requests, `id` gives the source and layer a stable name, and
`addOnStyleLoad` adds the layer once the style is usable rather than after the map's first
full load, for imagery the map opens to show.
The layer follows two props without being added again, because adding it again drops every
loaded tile, blanks the layer until they return and asks the host for all of them once more.
A changed `beforeId` moves the layer (`moveLayer`; `MapTerrain`'s hillshade does the same). A
changed `tiles` reloads in place (`setTiles`): each tile on show stays until its replacement
arrives, so two versions show side by side meanwhile. Never remount it with a `key` to change
either. A layer whose source must change as a whole hands over instead (see **Tile layers that
change source**).

`MapTerrain` adds relief shading and 3D terrain from one elevation dataset, keeping the
separate sources MapLibre needs for the two. The host supplies `dem`, and optionally
`sky` and `terrainGroundColor` for the 3D view, so a workspace keeps its own look:

```tsx
<MapTerrain id="site" dem={{ tiles: [url], encoding: 'terrarium', maxZoom: 15 }} terrain={is3d} />
```

`Map` also supports a host that manages its own sources and layers, such as a point-cloud
viewer. `onMapCreate` runs once on construction and may return a release function;
`onCreateError` receives a constructor failure instead of it throwing; `containerProps`
sets attributes on the map's element. Pass one object as both `styles`, so a theme change
cannot replace the style. `draggableCompass` on `MapControls` turns and tilts by dragging.
While a panel in a `MapControls` stack is open (a `MapLayersControl` sets `data-state="open"`),
the stack takes `MAP_CONTROLS_OPEN_Z` (`/ui/map-overlay`): over the legend and MapLibre's
popups, under the overlays, so a long Layers panel is never drawn under the legend.

On 3D ground MapLibre paints the flat layers of every tile into a texture of its own, 2048 px
square and 21 MB with its mipmaps, and into one more for each label or custom layer that stands
between two of them. All of them stay until the map rests, so a tilted map can hold some 900 MB
while a phone zooms, and the phone may take its graphics context away. `movingTextureSize={1024}` draws the
ones made during a move at a quarter of that; the ground is full size again, tile by tile, 0.2 s
after the move ends. New ground starts light as well, for its first second. Pass it for touch screens (`(pointer: coarse)`), and keep labels above the flat
layers of the style. `lightenMovingGround(map, { size })` does the same for a map without `MapTerrain`.

`Map` and `PersistentMapProvider` come through the loss of the graphics context by themselves.
`isLoaded` turns false at the loss, before MapLibre destroys the style, so every layer comes off as
for a change of style, and true again on the new one; the view goes back to where it was. A layer
that builds shaders must not throw when `gl.isContextLost()`: the context can go while the layer is
being added. A host with a map of its own can use `watchContextLoss`.

`reliefOnly` on `MapTerrain` draws just the hillshade and leaves terrain and sky to whatever
owns them, and `beforeId` places it under a host's data. `captureMapImage` takes `overlays`,
a function resolving to copies of canvases drawn separately from the map. Take each copy in
that renderer's after-render callback, because a WebGL canvas reads back blank later.
`terrainOnly` is the reverse: 3D terrain with no hillshade, leaving the sky alone, which a
globe view relies on.

`MapGroundSurface` is the ground of a 3D map from height grids of the host's own
(`SurfaceGrid` of `/terrain`: values, bounds, the grid's coordinates and what turns its
heights into metres), the first on top, with public elevation tiles (`world`) where they have
no height. `exaggeration`, a `shade` by an azimuth and altitude, and `onStatus` with `failed`
when the tiles cannot be reached: the ground is flat there, and nothing is thrown.
`surfaceHeight(grids, lng, lat)` reads the same heights for analysis.

`MapSolidLayer` draws features that stand up from the ground: raised points, lines and areas,
and upright walls and blocks, which `fill-extrusion` cannot (it has no lines, no heights by
corner and one base for a feature):

```tsx
<MapSolidLayer
  solids={[{ id: 'a', geometry, lift: 0, extrude: 12, fill: '#c2701f', outline: '#5a3410' }]}
  base="ground"
  extrusion="max"
  layerOrder={8}
/>
```

`lift` is metres over the ground, or over the sea with `base="sea"`, one for the feature or one
for each corner. `extrusion` says where the top is: `base` keeps the slope of the ground,
`min` and `max` are level at the lowest or highest corner plus `extrude`, and `absolute` is at
that height. Heights over the sea are not multiplied by the terrain's exaggeration; multiply them where
they should be. The layer follows the terrain as its tiles load, a slice of features
at a time, works on a globe, and gives clicks before layers on the ground. A solid behind a hill
is hidden, but can still be clicked. Points are discs, or upright lines when extruded.
A layer that draws itself can do the same: `registerHoverLayer` takes `hit(point)`.

`WORKSPACE_MAP_CONTROLS` is `DEFAULT_MAP_CONTROLS` plus fullscreen, for a workspace whose
map is the main surface.

```tsx
<MapCanvasLayer canvas={canvas} coordinates={boundsToQuad(grid.bounds)} revision={grid} layerOrder={1} />
<MapCircleLayer data={sensors} color={['get', 'color']} layerOrder={2} clickHtml={sensorPopupHtml} />
```

### Point and line labels

`MapLabelLayer` places native MapLibre text on point or line features. A
matching `sourceKey` and identical data share a source with `MapCircleLayer`
for point labels, or with `MapLineLayer` for line labels. Match source tolerance
and identity settings. The default placement is `point`. Supply a literal or
expression for `textField`. Line spacing is in pixels.

```tsx
<MapLabelLayer
  data={roads}
  sourceKey="roads"
  placement="line"
  textField={['get', 'name']}
  font={['Arial', 'sans-serif']}
  minZoom={13}
  size={12}
  spacing={320}
  color="#264355"
  haloColor="#ffffff"
  haloWidth={1.5}
  layerOrder={16}
/>
```

Use a local style without a glyphs URL for system-font rendering in
MapLibre 5.16. Styles with a glyphs URL need matching font stacks at the
provider. Native labels appear in canvas captures.

### Extruded footprints

`MapExtrusionLayer` renders GeoJSON Polygon and MultiPolygon footprints in one
MapLibre layer. Supply `data` as a FeatureCollection or URL, a `color`, and a
`height` in metres above ground. `base` is the bottom elevation above the same
ground (default 0). Supply finite values with `0 ≤ base ≤ height`. The host
decides which heights are valid and how to show missing values.

```tsx
<MapExtrusionLayer
  data={footprints}
  idProperty="buildingId"
  color={['get', 'color']}
  height={['get', 'heightM']}
  filter={['>', ['get', 'heightM'], 0]}
  hoverColor="#78cbc4"
  selectedId={selection}
  onFeatureClick={(id) => setSelection(id)}
/>
```

`color`, `height` and `base` accept literals or MapLibre expressions.
`opacity` is layer-wide (default 1), because MapLibre ignores alpha in
extrusion colours. `verticalGradient` defaults to true. `filter={null}` restores
all footprints. `selectedId` and `selectedIds` select by `idProperty` (default
`id`) as strings, including numeric IDs. Selection takes precedence over
`hoverColor`. `interactive={false}` disables hit handling and
`hoverEnabled={false}` suspends hover while retaining clicks. Escape any
untrusted data in `hoverHtml` and `clickHtml`. `visible`, `layerOrder` and
`sourceKey` follow the vector layer conventions. Share a key only across
extrusion layers with identical data and ID properties.

## Illustrated maps and story playback

All of these optional exports live in `/map`. See the independent consumer's
`/drawing` route for an example using an inline style and a fictional trail.

- `createPlanarCoordinates([left, top, right, bottom], worldSize?)` places a
  drawing in a square Mercator world centred on the sheet. The origin can be
  anywhere. Positive y goes down. The default world size is the longer side.
  Pass a larger value for margins. Use `toLngLat` and `fromLngLat` for camera and
  route data, `zoom` and `scale` for pixels per sheet unit, and `fit` to fit a
  viewport. The resulting coordinates have no geographic meaning.
- `MapDrawingLayer` renders inside `Map`. Use a stable coordinates object.
  The canvas sits above the map by default. With `position="below"` use a
  transparent style. `draw` receives a cleared 2D context in CSS pixels,
  projection and inverse projection, timestamp, pixel ratio and view. Return
  true to animate or supply `subscribe(redraw)` returning an unsubscribe
  function. Flat north-up views can use `coordinates.screen(view, point)`.
  For bearing and pitch use the frame's `project` and `unproject`. The layer
  leaves pointer events to the map. Only the WebGL surface is in map exports.
- Start each frame with `createLabelLayout<T>({width, height, zoom, obstacles})`.
  Use one consistent unit for zoom and visibility thresholds. Minimum zoom
  is inclusive and maximum exclusive. `drawLabel` measures canvas text and
  tries anchors in order, moving all lines together. Call important labels
  first or use `placeAll` to sort box groups by descending priority.
  `place` accepts arbitrary groups of centred boxes, including rotated glyphs
  along curves. Collision checks use enclosing rectangles. Use the same
  layout's `hit([x,y], padding)` for clicks and hover. Only placements with a
  value participate in picking. Exact box hits precede padded touch targets.
- `useMapAssets(load)` calls a stable async loader with an abort signal.
  Show the returned resource as soon as available. Pass `onFirstPaint` to
  the last required drawing layer. While the phase is not ready, display
  `MapReveal` with `active={phase === 'revealing'}` and `onComplete={finish}`.
  Handle `error` with a button calling `retry`. The host positions the
  overlay and gates interaction. Choose fade, wipe, iris or a custom
  `paint(element, fraction)`. Reduced motion skips custom drawing and uses
  the optional reduced fade duration, zero by default.
- `playMapStory(map, {steps, onFrame, reducedMotion})` starts one sequence.
  Each step has a duration in milliseconds and optional destination camera
  and route progress. An omitted track holds its last value. Camera centres
  and zoom ease between keyframes in longitude, latitude and zoom space.
  This is intended for local routes within one world copy. Drive multiple
  travelers from the same progress with `storyPath(points, fraction)`, which
  interpolates by drawing distance. Its last point is the traveler's location.
  The player exposes `pause`, `play`, `seek(ms)`, `setRate`, `releaseCamera` and
  `cancel`. External navigation releases the camera permanently for that
  sequence. Call `cancel` on replacement and unmount to detach listeners.
  `storySequence(initialCamera, steps).sample(ms)` provides the same pure
  frame calculation for scrubbing and tests.

```tsx
const sheet = createPlanarCoordinates([0, 0, 800, 480], 2048)
const destination = sheet.toLngLat([420, 170])
const player = playMapStory(map, {
  steps: [
    { durationMs: 1200, camera: { center: destination, zoom: sheet.zoom(2) } },
    { durationMs: 2400, progress: 0.6 },
    { durationMs: 900 },
    { durationMs: 1600, progress: 1 },
  ],
  onFrame: ({ progress }) => updateTrail(storyPath(points, progress)),
  reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
})
// In the owning effect's cleanup
return player.cancel
```

## Map lifecycle helpers

`onMoveEnd` reports the settled camera with its visible `bounds` after load,
every pan or zoom, and container resizes. `onViewportChange` fires on every
frame instead; use `onMoveEnd` for work such as recomputing a viewport grid.

`fallbackStyles` (light/dark, like `styles`) replaces a basemap that fails to
load or has not loaded within `styleTimeoutMs` (8 s by default), so data layers
still draw offline; `onStyleFallback` reports the switch. A theme change tries
the requested style again.

Basemaps label places in their own script, and MapLibre needs its RTL text
plugin to join and order Arabic, Hebrew and other right-to-left labels. `Map`
registers it on first use from `DEFAULT_RTL_TEXT_PLUGIN_URL` (a pinned CDN copy
of `@mapbox/mapbox-gl-rtl-text`); it is fetched only once such a label is on
screen. Pass `rtlTextPlugin` a self-hosted URL where scripts must come from your
own origin, or `false` when the host registers the plugin itself. One
registration serves every map on the page; `ensureRtlTextPlugin(url?)` does the
same for a host that creates MapLibre maps without `Map`. If the plugin cannot
load, those labels draw as before and the map is unaffected.

`captureMapImage(map)` renders a fresh frame and encodes it (PNG by default)
without needing `preserveDrawingBuffer`; download the blob with `downloadBlob`
from `/export`. Only the WebGL canvas is captured, not HTML markers or panels.

`MapControls` `trackLocation` turns the locate button into a toggle that follows
the user's position with a marker.

`PlaybackControls` steps a host-owned frame index with play/pause,
previous/next and a scrubber, for time-lapse maps.

`mode="continuous"` seeks a continuous position instead — metres along a route,
seconds into a recording — and runs no timer: the host's animation loop
advances `value` while `playing`. It takes `value`, `min` (default 0), `max`,
`step` (the scrubber's granularity), `onValueChange`, `playing` and
`onPlayingChange`; `canPlay={false}` holds play while keeping pause. `skip`
adds ‹ › buttons that move by it and pause ("Back {skipLabel}" /
"Forward {skipLabel}"; hidden on `workspace-max-sm` unless `keepSkip`). `skipNames`,
`playLabel` and `pauseLabel` name the buttons for what they move ("Previous year",
"Play years"). `formatValue` formats the
default "value / max" label (the "/ max" hidden on narrow workspaces) and the
spoken "value of max"; `valueLabel` and `valueText` replace them. `seekLabel`
names the scrubber (default "Position"), `pauseOnScrub` (default true) pauses
on a drag, `playButton="labelled"` draws a primary Play/Pause button with its
word, and `actions` takes extra controls at the end of the row. `clampPlaybackValue`
is the pure clamp it uses.

```tsx
<PlaybackControls
  mode="continuous"
  value={metres}
  max={routeLength}
  step={5}
  onValueChange={seek}
  playing={playing}
  onPlayingChange={setPlaying}
  skip={10}
  skipLabel="10 m"
  formatValue={(m) => `${(m / 1000).toFixed(2)} km`}
  seekLabel="Route position"
  playButton="labelled"
  actions={<SpeedPicker />}
/>
```

### Map timeline

`MapTimeline` (`/ui`) is the timeline for time-based map data: transport
controls, the current window's label, and one track that is both the histogram
and the scrubber. Build its buckets with `buildTimelineBuckets` (`/calculations`)
and key your per-bucket values with `timelineBucketKey`, so the two agree.

```tsx
const buckets = buildTimelineBuckets({ start, end, granularity: 'month' })
const range = timelineWindow(buckets.length, value, size, 'end') // filter your data with this
<MapTimeline
  buckets={buckets}
  value={value}
  onValueChange={setValue}
  granularity="month"
  values={countsByBucketKey}
  window={{ size, onSizeChange: setSize, anchor: 'end', options: [{ value: 3, label: '3 mo' }, { value: 'cumulative', label: 'Cumul.' }] }}
  change={{ label: 'YoY', offset: 12 }}
  summary="1,204 visible"
  onClose={close}
/>
```

- **Value.** The value is the index of the bucket the window is anchored on:
  its first bucket for a start anchor, its last for an end anchor or a
  cumulative window. `timelineWindow` and `timelineWindowDates` give the
  buckets and dates the window covers. `formatTimelineWindow` gives its label.
- **Layout.** It lays itself out from its own width, not the viewport's:
  - one row at 880 px or more (960 px on a touch screen);
  - two rows with window and speed under an options button from 420 px;
  - a phone layout below that.

  A timeline drops a layout at these widths and takes it back only
  `TIMELINE_DENSITY_GAP_PX` (16 px) wider (`timelineDensityAfter`), so a width
  resting on a line does not switch layouts every frame.

  On short maps (a landscape phone) the track gets shorter. Touch screens get
  44 px controls. `density` fixes a layout. The options swap in for the track at
  the track's height, so chrome stacked above doesn't jump.

- **Few buckets.** With 12 or fewer (`isTimelinePicker`) every bucket is its own
  target, so the timeline becomes a picker: bars keep a bar's proportions, the
  selected ones stand in for the playhead, and the skip and speed controls go,
  as do the step buttons on a phone, where the arrow keys still step.
  It is capped at 36 rem wide and needs 520 px for one row (560 px on touch).
- **Axis labels.** With `onTickSelect` each label is a button that hands back
  its bucket's index (name it with `tickSelectLabel`, e.g. "Show 2019"): a page
  can open that period, giving the timeline that period's buckets, or jump to
  the bucket. Pressing one stops playback. Without it the labels stay text and
  the axis is hidden from assistive technology, as the slider names the value.
- **Window options.** `timelineWindowOptions` drops fixed windows as long as the
  data, which only repeat the end of the cumulative window, and offers nothing
  for a single bucket. The selected option always stays.
- **Change.** `change` compares one bucket with another, so it reads out only
  while the window is one bucket long.
- **Interaction.**
  - Press or drag anywhere on the track to scrub, and hover for a tooltip.
  - Holding a step button keeps stepping.
  - Pressing Play on the last bucket starts over.
  - The track is a `role="slider"` with the window label as `aria-valuetext`.
    Arrows step, PageUp/PageDown move a larger period, Home/End jump to the
    ends and Space plays.
- **Map chrome.** As a map overlay (the default; `placement="inline"` for a
  sidebar or dashboard) it floats above the phone sheet. It publishes its
  footprint as `--map-timeline-height` on every enclosing layout root, so
  legends, the attribution, controls and floating panels stack above it.
  Selection framing keeps features clear of it. On phones, opening it drops the
  sheet to its peek height.

The bottom-right corner of a map is shared, from the bottom up:

1. the timeline;
2. MapLibre's attribution, whose height `Map` publishes as
   `--map-bottom-right-controls-height`;
3. a `MapLegendPanel`, which publishes `--map-legend-panel-visible-height`, and
   `--map-legend-stack-height` with the attribution added, while it sits in that
   corner;
4. any bottom-corner controls or floating panels.

Opening a legend therefore moves nothing below it.

Zoom and compass default to the top right, below a floating phone toolbar,
whose height the workspace publishes as `--map-mobile-toolbar-height`.

`MapOverlay` sits at a fixed `top-3`/`bottom-3` inset by default. Pass
`clearChrome` to keep it clear of the same chrome instead: top positions clear
the phone toolbar (`max(0.75rem, toolbar + 0.25rem)`, so `top-3` when there is
none); bottom positions clear the phone sheet, the safe area and a mounted
timeline; the bottom corners also stack above MapLibre's corner controls, the
right one above the legend panel and, on phones, the left one above the legend
stack. `bottom-center` clears the sheet, safe area and timeline only. A
`className` inset still overrides it.

```tsx
<MapOverlay position="bottom-left" clearChrome className="max-w-[15rem]">
  …
</MapOverlay>
```

### Settled viewport observation

`/map` exports `MapViewportSnapshot`, `readMapViewport`, `observeMapViewport`,
`useObserveMapViewport` and `useMapViewport`. A snapshot contains
`bounds: [west, south, east, north]`, `zoom`, and canvas `width` / `height`.

```ts
const unsubscribe = observeMapViewport(
  map,
  ({ bounds, zoom }) => {
    updateVisibleArea(bounds, zoom)
  },
  { events: ['moveend', 'resize'], initial: 'loaded' },
)
// On teardown:
unsubscribe()
```

`events` defaults to `['load', 'moveend', 'zoomend', 'resize']`; duplicate event
names are subscribed once. `initial` is `'loaded'` by default, or `'always'` /
`'none'` when the host needs a different initial-publication policy.
`useObserveMapViewport(map, callback, options)` keeps callback changes separate
from event subscriptions. `useMapViewport(map, options)` returns the latest
snapshot or `null` before one is published for that map. Both hooks accept
`enabled` and `refreshKey`; changing the key republishes according to `initial`
even without a map gesture. These are settled-event helpers, not per-frame
camera or drawing controllers.

### Reading a map on every frame

Code that runs on every `render` or `move` takes the map's size from `mapSize(map)` (`/map/map-size`), not from the
container's or the canvas's `clientWidth`. The markers and labels have just been moved, so that read makes the
browser work the page's styles out again in the middle of the frame, for every reader that comes after a change.
`mapSize` gives the size MapLibre last drew at, which `project` and the WebGL canvas go by too, and measures the
container only where the map has none. A host that lays out HTML round the map still measures the element.

A layer that stands on the 3D ground reads its heights again at `idle`, because better terrain tiles may have come.
MapLibre is often idle twice after one move, and after any repaint. `groundChanges(map)` (`/map/map-ground`) returns a
function that answers whether the ground may have changed since it was last asked:

```ts
const changed = groundChanges(map)
map.on('idle', () => {
  if (changed()) readHeights()
})
```

Each reader makes its own. Ask it only where the heights are then read, because asking counts as having seen the
ground. It knows the ground and nothing else: a reader that also depends on the view, the zoom or its own data checks
those itself. With no terrain, or a MapLibre without `getCoverageIndex`, it always answers true. `MapSolidLayer` uses
it, and reads the ground again at `idle` only when the ground or the view has changed.

### deck.gl on MapLibre 6

`useDeckOverlay` (`/map/map-deck`) attaches `MapLibreOverlay` of `@deck.gl/maplibre` 9.4. Use the hook, not
`MapboxOverlay` of `@deck.gl/mapbox`: that one reads `map.transform` on every frame, which MapLibre 6.19 and later no
longer have, so each frame throws and no deck.gl layer draws.

### View windows

`useViewWindow(map, options)` gives a layer that draws one image a view, or reads one bounding
box a view, the window to read, following the map **while it moves**. `useMapViewport` above is
for settled-view figures; this is for what is drawn. The rule is `view-window.ts`, DOM-free
(`makeViewWindow`, `windowServes`, `createViewWindowScheduler`), and follows what OpenLayers'
`ImageWMS` and Leaflet's `GridLayer` do.

```ts
const { window, paused, moving } = useViewWindow(map, { enabled: shown, minZoom: 12, gridDeg: 0.01 })
useEffect(() => {
  if (!window) return
  const controller = new AbortController()
  read(window.bounds, controller.signal).then(show)
  return () => controller.abort() // a newer window supersedes this read
}, [window])
```

- Every rule option is optional; one left unset or passed as `undefined` keeps its default.
- The window is the view grown by `overscan` (1.5) and optionally snapped outward to `gridDeg`,
  so a small pan reads nothing. It is kept while the view stays inside it at the same resolution
  `level` (the host's: by default the whole zoom).
- When the view comes within `edgeShare` (0.1) of its size of the window's edge, or leaves it, the
  next window is published during the move, at most every `throttleMs` (250), and checked once more
  `settleMs` (100) after the move ends.
- The window object stays the same while it serves, so it goes straight into effect dependencies.
  The hook re-renders only when the window, `paused` or `moving` changes.
- Below `minZoom` the hook keeps the window and reports `paused`: a stated state a layer may hide
  for. Nothing here hides a picture because the camera moves, and the host must not either: keep
  what is drawn until the next picture is ready, then swap (`MapImageLayer` swaps in place).
- A figure read over the window covers more than the visible map. Say so where it is shown.

### Tile layers that change source

A raster tile layer whose source changes as a whole (a timeline's release, a year, a scenario)
hands over through `useMapLayerHandoff` and `MapRasterHandoff`: the layer on show stays until the
next has its tiles for the view, then the two swap in one frame.

```tsx
const handoff = useMapLayerHandoff('imagery', release ? { key: release.id, value: release } : null)
// …inside the <Map>:
<MapRasterHandoff handoff={handoff} opacity={0.8} layer={(release) => ({ tiles: [release.tiles] })} />
<MapHandoffNote handoff={handoff}>Loading the new layer. The map still shows the previous one.</MapHandoffNote>
```

- The incoming layer loads at opacity 0 and counts as ready once a tile of its own has landed and
  none is loading, or the map is idle. The swap has no opacity transition, and two layers are never
  drawn at once, so a translucent layer does not read darker. Pass `opacity` to `MapRasterHandoff`,
  not in `layer`.
- At most two layers are mounted, under the host's id and `${id}-handoff` in turn. Code that moves
  or reads the layer uses `handoff.shownLayerId`, and moves only that one.
- A request made while one is loading replaces it. Once the map has shown an old layer for
  `LAYER_HANDOFF_TIME_LIMIT_MS` (4 s, or `timeLimitMs`), newer requests wait for the loading one,
  so a timeline played faster than its tiles still moves a whole release at a time; a layer still
  loading after its own time limit is shown as it stands.
- Keep the request non-null across the change. A host that clears it while it checks or fetches
  something for the next value switches the hand-off off and blanks the map as a remount would.
- While the next loads the map shows the previous value (`handoff.shown`, `handoff.pending`).
  Where a legend or readout already names the new one, `MapHandoffNote` says so on the map, only
  once the hand-off has lasted `HANDOFF_NOTE_DELAY_MS` (400), and goes in the frame of the swap.
- The rule is `map-layer-handoff.ts`, DOM-free (`requestHandoff`, `promoteHandoff`, `holdHandoff`).

### Screen-point clustering

`clusterScreenPoints<T>(items, options)` clusters HTML-marker records in projected
screen pixels. Required options are `getId`, `getCoordinates` and `radius`.
`project` supplies the screen projection and optional `viewport: { width, height }`
plus `padding` rejects offscreen points. Optional `priority` sorts stably in
ascending order; each item joins the first cluster within the inclusive radius.
Cluster positions are incremental means. Results retain the original records as
`{ id, longitude, latitude, items }`; `idPrefix` defaults to `'cluster'`.
Without `project`, each input is a singleton in its original order.

`useScreenPointClusters(map, items, options)` supplies MapLibre projection and
settled viewport observation. A null map uses singleton fallback. The host owns
marker rendering, priority meaning, and cluster-click behavior. This API does not
replace the map-source clustering used by `MapClusterLayer`.

### Point clusters by zoom

`pointClusters(points, { radius, maxZoom })` from `/calculations` clusters `[longitude, latitude]` places for
every zoom without a map: `at(zoom)` returns `{ clusters, singles }`, where a cluster has its middle
(`longitude`, `latitude`) and `members`, and both lists name points by their place in the input. Use it where the
features of a cluster matter (their values, a selection, labels for the single ones), or to list clusters outside the
map; a map that only draws them can leave it to its GeoJSON source. `radius` is in screen pixels. The clusters of a
zoom are made of those one zoom closer, so zooming in only splits them, and panning changes nothing. Points at one
place stay a cluster at `maxZoom` (default 22) and closer. A zoom is worked out when first asked for: 100,000 points
take about a third of a second.

## Offline maps and site framing

`@pgmaps/geo-toolkit/map/raster-snapshot` exports `layoutRasterTileSnapshot` (pure)
and `renderRasterTileSnapshot` (browser Canvas2D). This separate entry imports no
React or MapLibre and does not need WebGL. The caller supplies XYZ tile URLs and
owns their access and attribution; there is no default tile provider.

```ts
import { renderRasterTileSnapshot } from '@pgmaps/geo-toolkit/map/raster-snapshot'

const picture = await renderRasterTileSnapshot(points, {
  width: 580,
  height: 220,
  scale: 2,
  minZoom: 3,
  maxZoom: 15,
  paddingRatio: { x: 0.72, y: 0.68 },
  tileUrl: ({ x, y, z }) => rasterProviderUrl(x, y, z),
  timeoutMs: 8000,
  signal,
})
const { x, y } = picture.project([longitude, latitude])
```

The returned PNG data URL has `width × scale` by `height × scale` output pixels,
rounded up. `project` returns logical pixels for host-owned SVG labels and
markers. The result also includes `zoom`, `tileCount`, `loadedTileCount`, and
`failedTileCount`. Missing or timed-out tiles leave the background fill visible;
report the partial result or retain an analytical figure when every tile fails.
An aborted signal rejects with `AbortError` and cancels outstanding image loads.
Raster providers must allow anonymous cross-origin image use for canvas export.

The layout helper takes the same dimensions and framing options without a tile
provider. It returns tile placements and projection coordinates without touching
the DOM. It ignores invalid coordinates, requires at least one valid point,
clamps valid polar latitudes to Web Mercator, and frames dateline-crossing points
using their shortest longitude interval. Defaults are scale 1, zoom 0–18, and
point occupancy 0.8 on each axis. `minZoom` is a hard lower bound and can clip a
larger network. Output is limited to 8192 pixels per axis, 16,777,216 pixels total,
scale 4, and 128 tile placements; tile deadlines are limited to 60 seconds.

`geojsonBasemapStyle({ land, water, landColor, borderColor, graticule })`
returns a complete MapLibre style built from one GeoJSON land layer, with no
tile server, glyphs or sprites. Pass it as both `styles.light` and
`styles.dark` (with theme colours) for static sites and exports. Without
glyphs, label places with markers rather than symbol layers.

`<MapOpenBasemap basemap="topographic" />` puts one of the world basemaps of
`OPEN_BASEMAPS` under the layers of a map that is open: satellite imagery with
or without names, streets by day or night, topographic, terrain, light gray and
dark gray. They come from OpenFreeMap (OpenStreetMap), the 2016 Sentinel-2
mosaic of EOX (CC BY 4.0) and AWS Terrain Tiles, which need no key and allow any
use with credit: show the `credits` of the chosen one wherever the map is seen.
`visible={{ base, reference }}` switches the ground and the place names, which
stand at `referenceOrder` above the data. The last basemap stays until the next
one has loaded. `onStatus` says `loading`, `ready` or `failed` (no network); it
is asked for again once there is one. `nearestOpenBasemap('World_Imagery')`
gives the id of the one most like a basemap of ArcGIS Pro, or null. The list and
this function are also at `@pgmaps/geo-toolkit/map/open-basemaps`, without MapLibre.

`glyphsFrom([{ url, ranges, fonts }, { url }])` makes the `glyphs` of a style
that reads letters from the host's own files first and from a service
(`OPEN_BASEMAP_GLYPHS`) for the rest.

`pointBounds(points, { trim, pad, minSpan })` frames finite `[lon, lat]` points;
`trim` drops a quantile from each end so a few overseas sites do not shrink the
rest. `fitMapToPoints(map, points, options)` applies it with `fitBounds`.

### Layer effects

`<MapLayerEffect orders={[2.99, 3.01]} blend="multiply" opacity={0.6} />` treats every layer with a
`layerOrder` between the two as one picture, and mixes it with what lies under it. `layers` takes
the ids of neighbouring layers instead. `LAYER_BLEND_MODES` has the 21 modes with their names and
groups: those of the W3C compositing specification, and the linear, pin and vivid ones of image
editors. `window` shows the picture in a part of the map only, and `windowRef` the same without a
render, for a swipe: change `ref.current` and call `map.triggerRepaint()`. `featureBlend` mixes the
features within the group with each other, by the modes in `FEATURE_BLEND_MODES`.

It works for vectors, rasters, heat maps, hillshades and labels, and in anything read from the
map's canvas. It copies the canvas twice a frame for each effect; a map without one draws as
before. It is not for a map with 3D terrain. `blendColors(mode, background, layer)` gives a colour
without a map, also at `@pgmaps/geo-toolkit/map/layer-blend`.

## Form fields and numeric ranges

`/ui` exports `FormField`, `NativeSelect`, `SelectField`, `CheckboxField`,
`NumberField`, `NullableNumberField`, `FORM_INPUT_CLASS` and their props.

- `CheckboxField` is a checkbox and its label for an option ("Hide edge
  candidates"): `checked` / `onCheckedChange(boolean)`, optional `description`
  (associated with the input) and `disabled`. Other input props, such as
  `aria-label`, reach the native checkbox. Use `ToggleRow` for a layer or data
  source switched on and off.

- `FormField` takes a `label`, children, optional `hint` / `description` / `error`,
  and label/content/wrapper classes. It associates direct native inputs and
  `NativeSelect` with their label and help text, preserving existing
  `aria-describedby` IDs. Compound controls can supply `htmlFor` and
  `descriptionId`. `group` names multiple controls; `hintAction` sits outside
  the label and `hideLabel` retains an accessible label.
- `NativeSelect` forwards native `SelectHTMLAttributes` and its ref. It supports
  multiple selection, option groups, native keyboard operation and all native
  change/focus events. If `className` is supplied it is used unchanged; only an
  omitted class gets `FORM_INPUT_CLASS`. `SelectField` combines it with a field
  wrapper: `className` styles the select and `fieldClassName` styles the wrapper.
- `NumberField` takes a finite numeric `value` / `onValueChange`;
  `NullableNumberField` also accepts/emits `null`. Both retain editing drafts,
  expose `min` / `max` / `step`, units (`unit` or `suffix`), help/error text and
  `onCommit`. `updateOn` defaults to `'change'`, with `'commit'` for blur/Enter
  updates. `clampOn` defaults to `'commit'`; `'change'` clamps immediately and
  `'never'` leaves typed bounds advisory. Required blank input restores by
  default; `blankValue="zero"` is explicit. Nullable blank input is `null`;
  `invalidValue="null"` also clears invalid nullable input when requested.
- Numeric source precision is retained by default. An untouched blur emits no
  change. Optional `precision` controls edit-display and keyboard-step rounding;
  a caller can request `precision={6}` for an existing dense editor. Rounded
  values drop trailing zeros (`283`); `fixedDecimals` keeps all of them
  (`283.00`) so a table column lines up at the decimal point, and
  `formatNumberFieldValue` is the pure formatter both use. Typed
  measurements are not globally snapped to `step`. `stepMode="native"` is the
  default and retains browser arrow-key alignment to the native step grid.
  `stepMode="increment"` uses `stepNumberFieldValue` (default rounding precision 6) to step a raw draft and then bound the result, preserving custom road
  editors. `resolveNumberFieldInput` and
  `stepNumberFieldValue` are also exported as pure helpers with their policy and
  result types.

```tsx
import { NumberField, NullableNumberField, SelectField } from '@pgmaps/geo-toolkit/ui'

<NumberField label="Distance" value={distance} onValueChange={setDistance}
  min={0} max={10000} step={0.5} unit="m" updateOn="commit" />
<NullableNumberField label="Observed height" value={height} onValueChange={setHeight}
  min={0} unit="m" placeholder="Not measured" />
<SelectField label="Basemap" value={basemap} onChange={event => setBasemap(event.target.value)}>
  <option value="vector">Vector</option>
  <option value="satellite">Satellite</option>
</SelectField>
```

`NumericRangeField` shares a controlled range's label, value/unit display and
optional description. It takes numeric `value` / `onChange`, `min` / `max` / `step`
(defaults 0 / 100 / 1), optional formatted `display`, `hideValue`, and
`layout="split" | "inline"`. Native input props and refs are forwarded, with
label/help/value-text associations. `renderControl(controlProps)` adapts a custom
slider while retaining the same numeric, disabled and accessibility contract.
The host decides when a change triggers expensive work. Its props and
`NumericRangeControlProps` are exported from `/ui`.

### Two-thumb intervals

`Slider` from `/ui` accepts Radix slider props. For a single thumb, supply
`aria-label` or `aria-labelledby`. For a controlled interval, supply two values
and `thumbLabels` in lower, upper order. Each thumb gets its own accessible
name. A visible group label can describe their shared purpose.

```tsx
import { useState } from 'react'
import { Slider } from '@pgmaps/geo-toolkit/ui'
import '@pgmaps/geo-toolkit/styles.css'

export function HeightRange() {
  const [range, setRange] = useState([2, 18])
  return (
    <Slider
      min={0}
      max={30}
      step={0.5}
      minStepsBetweenThumbs={1}
      thumbLabels={['Minimum height in metres', 'Maximum height in metres']}
      value={range}
      onValueChange={setRange}
    />
  )
}
```

Use the slider inside a themed toolkit workspace. `onValueChange` updates
the interval as it moves. Use `onValueCommit` to defer expensive work until
the gesture ends.

### Keyboard navigation between panels

`TabBar` from `/ui` uses the controlled `value` for selection. When the host
shows a panel outside `options` or disables the selected option, Tab reaches
the first enabled tab without changing the selected panel. Arrow keys move
from the focused tab, skipping disabled options and wrapping at either end.
Home and End select the first and last enabled tabs.

## Share bars and gradient ticks

`ShareBars` draws each row's share as a bar against a fixed `max` (default 100),
never against the largest row, so two lists read against each other. Each item
has a `label`, one value per `series` (`null` draws an empty bar) and an optional
`display` replacing the formatted text. `series` entries take a `label` prefix
("A", "B"), a fill `className` or `color`. `layout="inline"` puts label, bar and
value on one row (a distribution across bins); `"stacked"` puts the bars under the
label, for comparing series. `StackedShareBar` splits one bar into coloured
`segments` of a `total`, e.g. a recorded mixture.

`MapGradientLegendItem` uses the layer's ordered `colors`. The default
`variant="stacked"` puts `minLabel` and `maxLabel` under the ramp. Supply
`ticks` to replace them with evenly spaced labels. Use `barClassName`
and `labelClassName` to style the bar and text.

For several maps side by side, place an `overlay` inside each map. Its dark
surface keeps the labels legible over light and dark fills. It lets gestures
pass through to the map. Two labels flank the bar. Additional ticks go below
it. Pick `overlaySize` from the individual map's width or focus state
(`sm`, `md` by default, or `lg`). The parent positions the legend. Use
`variant="bar"` for a colour preview in a row that already names the scale.

```tsx
<MapGradientLegendItem
  variant="overlay"
  overlaySize="sm"
  colors={ramp}
  minLabel="0%"
  maxLabel="90%"
  role="img"
  aria-label="Coverage from 0% to 90%"
/>
```

## Local files and tool pages

`FileDropField` takes local files from a button, an optional folder button, or a drop,
walking dropped folders. It calls `onFiles` with `PickedFile` entries that keep each
file's relative path, and does not filter drops by `accept`; filter in `onFiles` if the
workspace needs to. `multiple={false}` makes the button pick one file, for an import;
a drop still hands over every file, so take the first. `iconsBelow` (pixels) is for a
narrow pane: below that width the buttons show only their icons, each named by its
label as `aria-label` and hover tip, and the hint sits beside them on one row; the
field unfolds 16 px above it. `filesFromInput` and
`filesFromDrop` are the same reads without React.

`FileButton` is the single-button form for a toolbar or panel import: a `Button` (outline,
`sm` by default; other `Button` props pass through) over a hidden file input named by
`label`. `onFiles` receives `File[]` and is not called for a cancelled picker; `accept`,
`multiple` and `inputProps` go to the input. `takeInputFiles` is its read without React: it
copies an input's files, then clears the input so the same file can be chosen again.

`ToolPageHeader` heads a tool that is a scrolling page. `MapSidebarShell` takes
`density="compact"` for a tighter sidebar; every `SidebarSection` inside follows it.
Its content scrolls under an overlay scrollbar: no gutter, a thin thumb that fades in
while scrolling or hovering and can be dragged by mouse, pen or touch (the mobile sheet
ignores touches that start on it). Pass `scrollbar="native"` to keep the browser's bar.
`useOverlayScrollbar(scrollRef, enabled?)` gives any other scroller the same thumb: add
the `geo-overlay-scroll` class to the scroller and render the returned element beside it
in a positioned container.
`SidebarSection variant="subsection"` is a titled block nested in another section
or a `StepSection`: a lighter hairline above, no rule below and a level-3 heading
by default (`headingLevel` still overrides it).

`ColorField` picks a colour or leaves it unset: `value: string | null`,
`onChange(string | null)` and an accessible `label` for the swatch button. The
swatch opens the colour picker in a popover: a saturation and value plane and a
hue rail drawn in Okhsv, a hex box, pick-from-screen where the browser has an
EyeDropper, the `presets` and the colours picked on this page. `onChange` is the
commit: it fires once when a drag ends, a key is let go, a hex is entered or a
swatch is clicked. `onPreview(hex)` reports every colour a drag passes through,
for a live preview only. `presets` also show as a row of swatches beside the
field (`presetDisplay="picker"` keeps them in the picker only, for a dense row);
unset draws striped with a dashed border, titled `unsetTitle` (default "Default
colour: choose one"); while a colour is set, a reset button named `resetLabel`
(default "Reset {label}") returns `null`, unless `resettable={false}`.
`size="sm"` is a 14 px swatch for a list row. Colours are emitted as lower-case
`#rrggbb`; `normalizeHexColor` is the pure normalizer and `pickerFallback` the
colour the picker opens on while unset. Opacity is a separate value: `opacity`
with `onOpacityChange` (and optional `onOpacityPreview`) adds an opacity rail.
`swatch` draws a node in the button in place of the colour, `swatchClassName`
restyles the button, `side` is the popover's preferred side, and `recents` and
`eyeDropper` (both default true) turn those rows off.

`ColorPickerPanel` is the picker without the popover (`value`, `fallback`,
`onCommit`, `onPreview`, `label`, `presets`, `recent`, `opacity`,
`onOpacityCommit`, `onOpacityPreview`, `eyeDropper`). `rememberColor`,
`recentColors`, `useRecentColors` and `clearRecentColors` are the in-memory
recent colours; `useEyeDropper(onPick)` returns a pick callback or `null`;
`usePointerDrag(onMove, onEnd)` reports a captured drag as 0–1 fractions of the
element's box.

The package supports React 18 and React 19, whose types and DOM handling differ
in two places a component sees. A ref the toolkit reads but never assigns is
typed `DomRef<T>` (`{ readonly current: T | null }`), which takes what
`useRef<T>(null)` returns under either version and still passes as a JSX `ref`;
`RefObject<T | null>` would not, because React 18's types reject it as a `ref`.
`inertProps(on)` returns the props that make an element inert under the
installed React: React 18 writes `inert` only as a string and React 19 only as a
boolean, dropping the other form with nothing but a console warning. Setting the
DOM property (`node.inert = …`) works the same in both.

`Popover`, `PopoverTrigger`, `PopoverAnchor`, `PopoverClose` and
`PopoverContent` are Radix Popover with the toolkit's surface: the content
flips and shifts to stay on screen, works inside a modal `Dialog` and inside
another popover, follows a detached panel into its window, and carries
`data-floating-layer`.
`@radix-ui/react-popover` is pinned to the release whose layer packages
(`react-dismissable-layer`, `react-focus-scope`) are the ones
`@radix-ui/react-dialog` resolves. A newer popover brings its own copies, the
two layer stacks do not see each other, and a popover inside a modal dialog
stops taking clicks. Move both together.

`RampField` picks a colour ramp from a list that draws each one as its gradient:
`value` (a ramp id), `onChange(id, colors)`, `ramps` (`{ id, label, colors,
group? }`), `label`, and `reverse` with `onReverseChange` for a Reverse switch
in the list's footer. An id it is not given shows as its own text, never as
another ramp. `custom={{ ramps, onSave, onDelete }}` lets a person make
gradients of their own: "+ New gradient" swaps the list for an editor (a name,
`GradientStopsEditor`, a preview and a hex list), a saved one is listed under
"Yours" with a pencil, and it is picked as `customRampId(name)` with its
anchors in `colors`. `GradientStopsEditor` (`stops`, `at`, `onChange(stops,
at)`, `label`) is the bar of draggable stops with the colour picker for the
selected one. `createCustomRampStore(storageKey)` keeps a person's ramps in
this browser (`get`, `subscribe`, `save(ramp, editing?)`, `remove(name)`), and
`useCustomRamps(store)` reads them. `/scales` has the model: `CustomRamp`,
`customRampColors` (stops and their positions resampled to nine anchors, in
Lab), `customRampColorAt`, `customRampCss`, `parseCustomRamp`,
`parseRampStops`, `cleanRampOffsets`, `customRampNameProblem` and
`freeCustomRampName`.

`/scales` exports `COLOR_RAMPS` (20 ramps read from d3's schemes, each `{ id,
label, kind, colors }` with nine anchors low to high), `colorRamp(id)`,
`colorRampCss(colors, reverse)` and `COLOR_RAMP_KIND_LABELS`. Ramp ids are
saved in styles: rename a label, never an id. `COLOR_SETS` and `colorSet(id)` are
ColorBrewer's eight sets for categories.

`resolvePaletteScale` classes by `equal-interval`, `quantile`, `natural-breaks`,
`standard-deviation`, `geometric-interval` or `manual`. `naturalBreaks`,
`standardDeviationBreaks` and `geometricBreaks` (`/scales`) take observations
sorted ascending and return interior boundaries. Natural breaks is Fisher–Jenks
on every observation, however many, and may end on the maximum; a geometric scale needs a positive minimum
and falls back to equal intervals without one.

`/scales` exports the colour spaces the picker is drawn in: `hexToOkhsv`,
`okhsvToHex`, `okhsvToLinearSrgb`, `findCusp`, `cuspForHue`, `okhsvSwatches`
(a generated swatch grid), `hexToOklch`, `oklchToHex` (out-of-gamut colours
lose chroma, holding lightness and hue) and `isOklchInGamut`. Okhsv follows
Björn Ottosson's published method (MIT; see `NOTICE-OKHSV.md`).

```tsx
<ColorField
  value={block.color}
  onChange={setColor}
  label={`Colour for ${block.name}`}
  resetLabel={`Reset colour of ${block.name}`}
  presets={['#ffffff', '#facc15', '#f97316']}
/>
```

Pass `size="lg"` on a hub page that lists tools.

## Indoor maps and directions

### Venue data and workers

Use an `IndoorRevision` with a stable venue ID and a release identifier
shared by all adapters. `IndoorManifest` version 1 declares local metres
with Y up, SHA-256 of the encoded outline, floor IDs and hashes, and each
building's available floors and starting floor. IDs can be non-numeric.
Keep the manifest separate from client URLs, permission checks and worker
constructors.

`createIndoorDrawingProvider(expected, manifest, source)` validates the
revision, identifiers, hashes and building floors. Use its `buildingFloor`
and `loadDrawing` callbacks in the visitor and scene. The host implements
`source.read(floor, sha256, signal)` to load the outline (null) or a floor,
verify the encoded bytes before decoding and return an `IndoorDrawing`.
Use `runIndoorWorker(makeWorker, input, signal)` for a one-response worker.
It terminates on completion, failure or cancellation.

`createIndoorNetworkRouter(expected, source, policy)` checks the source
identity before calling its synchronous `read()` to obtain an `IndoorNetwork`.
The source adapter validates the underlying graph and translates only
permitted links. This keeps the routing worker independent of drawing files.
Revision matching alone does not authenticate a dataset.

### Outdoor paths

```ts
import { createOutdoorRouter } from '@pgmaps/geo-toolkit/indoor'

const trail = { id: 'walk', from: 'shelter', to: 'gate', lengthMetres: 40 }
const walk = createOutdoorRouter([trail], () => 'public')
const point = { node: 'tap', split: { edge: trail, t: 0.75 } }
walk(point, { node: 'gate' })?.metres // 10
walk(point, { node: 'gate' }, { closed: new Set(['walk']) }) // null
```

Supply bidirectional edges with positive costs in metres. The host declares
each edge public, closed or provisional. Only public edges are usable by
default. Preview callers may opt into `includeProvisional`. The optional
`allowSegment(edge, low, high)` receives increasing fractional positions
along the source edge, even for a reverse walk. It can exclude a portion
between taps. Vertex IDs alone define connectivity. A tap inside an edge
uses a fresh ID and a fraction strictly between zero and one. The result
contains the ordered original edges and traversed distances. Use null as
an unavailable walk. Access classification does not establish step-free
passage. Check the requested profile before using outdoor transfers.

### Indoor routes

Use `@pgmaps/geo-toolkit/indoor` in a worker, a browser or Node. The venue
supplies the public network, drawings, place records, floor mapping and
access policy. An example with a six-metre corridor and one closable door
uses illustrative clearance limits.

```ts
import { createIndoorRouter } from '@pgmaps/geo-toolkit/indoor'

const route = createIndoorRouter(
  {
    vertices: [
      [0, 0],
      [6, 0],
    ],
    links: [{ from: 0, to: 1, kind: 'walk', access: 'public', metres: 6 }],
    stops: [
      { key: 'lobby', entries: [{ vertex: 0 }] },
      { key: 'desk', entries: [{ vertex: 1, door: 'east' }] },
    ],
  },
  { strictExclusions: [], maxGradePercent: 8, maxGapMm: 2, minWidthMetres: 1 },
)
route('lobby', 'desk', { mode: 'nosteps' }) // 6 m
route('lobby', 'desk', { mode: 'walk', closed: ['east'] }) // null
```

Use stable place keys and explicit entries. Multiple entrances are alternate
endpoints. They never create a passage through a room. Links are bidirectional
and require positive distances in metres. Only declare public access after
the source has validated the permission and review state. Attach closure
tags at both ends of a door and identify every change in height. Keep the
network and policy immutable while using a router because filtered graphs
are cached. Construct a new router for a new revision.

- `walk` can use stairs. Links marked `measuredOnly` also require `measured: true`.
- `nosteps` excludes stairs, escalators, local steps and sill links. Set
  `avoidSills` to exclude other links with raised thresholds.
- `strict` also applies the venue's exclusion tags and disallows unconfirmed
  connectors, raised thresholds and ramps without adequate grade, gap and
  width evidence. These filters cannot establish real-world accessibility.

The result contains vertex and link indices, metres and any connection
uncertainty. A route may use an uncertain connector (`usesUncertainConnector`).
With a site `reference` vertex, a confirmed route may still depend on one to
reach that section from the reference (`referenceViaUncertainConnector`).
`local` flags a disconnected section. Return value `null` means no route
is available for these keys and filters.

**Directory and drawings** — `createIndoorDirectory` supplies `get(key)`,
`search(query, limit)` and `pick(label, floor)`. Resolve duplicate labels
with explicit `targets`. A provider can supply its own ranking function.
`openIndoorMapsDirectory`, `decodeOpenIndoorDrawing` and
`projectOpenIndoorPoint` adapt the OpenIndoorMaps directory, binary mesh
and source coordinates. Other sources can implement `IndoorDirectory`,
`IndoorDrawing` and `IndoorProjection` directly. Mesh positions are local
metres with Y up. Place coordinates use X/Z. Labels and annotations use
millimetres. The projection maps source levels to floor IDs and converts
route points to the local frame. `floorJourney` separates visits to the
same floor. `indoorOverview` returns a continuous X/Z line for the basemap.

**View and interaction** — Import `createIndoorScene` and `createIndoorVisitor`
from `@pgmaps/geo-toolkit/indoor/rendering` with the optional `three` peer
and matching `@types/three` for TypeScript. The scene requests a shell
with `loadDrawing(null, signal)`, then loads specific floors as needed.
Supply the visitor with the directory, projection, scene factory, trusted
styles and an abortable directions service. Mount it in a sized host and
call `dispose()` on teardown. The visitor handles plan and 3D camera
controls, floor switching, selection, highlighting and step focus. The host
owns the search fields, instructions and presentation of warnings.
`drawRoute(path, steps)` shows a walk the host planned itself, for example with
closures the directions service does not know. It returns `show(index, guide)`,
as `route` does. `setBearing(degrees)` puts a direction at the top of the view,
clockwise from the top of the drawing, such as the way somebody at a fixed
screen faces. A guide's `bearing` does so for one step. Without them the drawing
has its own orientation, and a step has the way ahead at the top.

The scene eases between views and takes over from the last frame when somebody
drags. It moves at once for a visitor who prefers reduced motion. During a drag
it shifts the last drawing with a CSS transform and draws again only when that
no longer covers the view. Its canvas is inside `.scene-surface`. Give that
element the size of the host and `overflow: hidden`, or the enlarged drawing
spills over the page. `.scene-lift` buttons hold an SVG that takes the
button's text colour. Centre it with the host's styles. A lift the walk on show
uses also has `.scene-transfer`.

`IndoorDrawing.bounds` holds the box round each run of 128 triangles, from
`blockBounds` in the decoder. With it, only the parts of a floor in view are
drawn. `decodeOpenIndoorDrawing` supplies it. Without it the whole floor is
drawn. A route's nodes can carry a `roomKey` and its edges a `kind`: the
scene's `roomNumber(floor, key)` option then places the two ends' room numbers
first, and an edge of kind `elevator` marks its lifts.

**Position on a walk** — `createIndoorTracker(venue, walk, steps)` in `/indoor`
matches position fixes to one planned walk. `update(fix, now)` returns the
point on the walk, the step, the metres left and a status. It hides the point
when a fix is old, vague, off the walk or on a floor the walk has not reached.
`current(now)` expires a source that went quiet. `replay` and `sample` simulate
a walker. The limits are a prototype policy: check them on site before guiding
people. The host supplies the fixes and asks for permission.

Room numbers are drawn wherever they fit. To name rooms and choose among them,
pass `IndoorRoomLabels` as the scene's `roomLabels` option, or as the last
argument of the visitor's `mount`. `name(floor, id)` gives a label's words and
size, or nothing for a room that should not be labelled or selected.
`choose(labels, scale, taken)` returns the positions to draw from the labels in
view, the pixels to a metre and the boxes in use. Each candidate carries whether
it was on the last frame and its distance from the walk on show
(`distanceFromJourney` in `/indoor`). Labels fade in and out, and a named room
can be selected near its middle without its label.

**Combined trips** — Pass the feasible start and end approaches to
`selectIndoorJourney`. Each contains a stop, metres including any transfer
distance, and an optional entrance ID and indoor leg. The host callback
returns an outdoor walk, metres and priority, or `null` for an impossible
pair. Identical entrance IDs are skipped. Lower priority numbers win, then
shorter total distance. No matching pair returns `undefined`. The host
must supply the actual entrances, outdoor network and permitted profiles.

### Printable guides

`renderIndoorGuide(sheet, options)` from `/indoor` returns a standalone SVG
string. An `IndoorGuide` contains a sheet size in points (72 per inch), paths
with named paint roles, plain text captions, keyed building and destination
entries, symbols and an optional empty legend. The origin is at the upper
left. Each entry has a unique ID, a drawing point and a printed list position.
Use the same building ID on multiple paths to highlight its wings together.

```ts
import { renderIndoorGuide, type IndoorGuide } from '@pgmaps/geo-toolkit/indoor'

function draw(sheet: IndoorGuide, selected: string) {
  return {
    print: renderIndoorGuide(sheet),
    preview: renderIndoorGuide(sheet, { interactive: true, selected }),
  }
}
```

An interactive guide exposes `data-guide-id` groups and focusable keys for
the host's click and keyboard handlers. Pass `frame: [x, y, width, height]`
to show only the diagram within that crop, and `portrait: true` to rotate
the crop and keep the keys upright. Generate the print version separately
to omit interaction state. The venue owns source import and any mapping of
guide IDs to directory keys. Never use a printed marker as a routing vertex.

## Local 3D scenes

Use `@pgmaps/geo-toolkit/local-scene` for a drawing in local coordinates.
Install the optional `three` peer and matching `@types/three` for TypeScript.
The host supplies a sized container, a WebGL-capable browser and data. Each
vertex has a float32 XYZ position (Y up) and three display RGB bytes. Each
triangle uses three unsigned 16- or 32-bit indices.

```ts
import { Vector3 } from 'three'
import { createLocalMesh, createLocalScene, type LocalMeshData } from '@pgmaps/geo-toolkit/local-scene'

function mount(host: HTMLElement, data: LocalMeshData) {
  let pending = 0
  function schedule() {
    if (pending) return
    pending = requestAnimationFrame(() => {
      pending = 0
      view.render()
    })
  }
  const mesh = createLocalMesh(data)
  const view = createLocalScene({ label: 'Floor plan', onChange: schedule })
  view.scene.add(mesh.object)
  host.append(view.canvas)
  Object.assign(view.canvas.style, { width: '100%', height: '100%' })
  const observer = new ResizeObserver(() => {
    const { clientWidth: width, clientHeight: height } = host
    if (!width || !height) return
    view.resize(width, height, window.devicePixelRatio)
    const zoom = view.frame(mesh.object.geometry, { width, height, offset: new Vector3(0, 100, 100) })
    view.focus(view.controls.target, zoom * 0.9)
  })
  observer.observe(host)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(pending)
    mesh.dispose()
    view.dispose()
  }
}
```

`frame` aims the camera and returns the projected fit scale. `focus` applies
the desired zoom. `setPlan(true)` switches to an overhead view on the same
canvas. `project` and `pick` use CSS pixels relative to the canvas. The host
owns mesh lifetimes, labels, floor selection and routing.

Pass an `input` element when the host transforms the canvas, so that gestures
are read from one that stays still. `render(view)` and `pick(object, x, y, view)`
take another orthographic camera, such as one that eases behind the controls.

For a continuous plan-to-relief transition, give `view.seek(stops, progress)`
an array of `LocalView` objects. Each includes a target, positive zoom, tilt and
azimuth in radians, and `cx` and `cy` for the viewport centre in CSS pixels.
Set tilt and azimuth to zero for an axis-aligned plan. The camera and canvas
remain mounted. `interpolateLocalView` computes an intermediate pose independently.

`createLocalSurface(data, heights?)` uses the same indexed geometry as
`createLocalMesh`. Supply an optional absolute Y per vertex. Call
`surface.seek(progress, targetColors?, tint?)` with fractions from zero to one.
By default colour and height move together. Supply a distinct tint fraction to
change the overhead palette while holding heights steady. Inputs are immutable.
Translate the object's Y separately to space a stack. Read values from the
original arrays and call `surface.dispose()` on unmount.

## Eye-level view

`/eye-level` stands a camera at a point on a line (a road, a trail, one spot) and looks along it, at a target or on a
fixed bearing and pitch, over 3D terrain. `EyeLevelController` takes a structural map (`EyeLevelMap`; a MapLibre
`Map` satisfies it), the line (`pathFromCoordinates`), optional stations whose nearest index the pose reports, and an
`ElevationSource` (`/terrain`). `start(distance)` takes over the map (gestures off, max pitch 110°, the centre
unclamped from the ground) and `stop()` gives it back as it was; call `tick(now, options)` every frame. The ground
comes from the `ElevationSource` when one is given, so give it the same tiles the map draws, decoded with
`loadElevationGrid`: MapLibre's own `queryTerrainElevation` follows the rendered level of detail and returns 0 for an
unloaded tile. With no ground the status is `waiting-for-terrain` and the camera holds; it never stands at sea level.
`eyeElevationAt` lets the application stand the eye at an elevation of its own (a surveyed eye) where it has one.

```ts
const controller = new EyeLevelController(map, pathFromCoordinates(line), [], grid)
controller.start(0)
const loop = startEyeLevelFrameLoop({
  map,
  scheduler: window,
  status: () => controller.currentStatus,
  frame: ({ time }) => {
    controller.tick(time, {
      playing,
      speedMetersPerSecond: 10,
      eyeHeightMeters: 1.6,
      lookAt: null,
      spotBearing: 0,
      yaw: 0,
      tilt: 0,
      onPosition,
    })
    return playing
  },
})
// On anything that moves the camera besides the map's own data and resize: loop.wake(). When done:
loop.dispose()
controller.stop()
```

`startEyeLevelFrameLoop` runs `frame` every animation frame only while something can move the camera: `frame`
returns true (playing, a key held), the camera is not yet placed (`status()` is not `'ready'`), or it is within
`awakeMs` (`EYE_LEVEL_AWAKE_MS`, 1 s) of a wake. A still view then asks for no frames. It wakes itself on the map's
`data` and `resize`; `frame` gets `dt` (seconds, at most 0.5, and 0 on the first frame after a sleep, so a walker does
not leap the time it slept) and `gapMs` (null after a sleep, which is not a slow frame). Pass the window the map is
in as `scheduler`: a map opened in another window or tab draws on that window's frames.

These rules fail silently when broken, with no error anywhere:

- Every pitch handed to the map goes through `horizonSafePitch`. A map pitch of exactly 90° with 3D terrain on crashes
  MapLibre's GPU process and the page only shows "target crashed".
- `roll` is always passed to `jumpTo`, 0 when there is none. An omitted roll reaches `jumpTo` as `undefined` and leaves
  the transform's projection matrices null from then on.
- The camera is placed again after a resize or a change of vertical field of view. MapLibre keeps zoom and centre
  through both, which stands an eye-level camera metres behind its station (29 m after going fullscreen) and draws
  what stands behind it in front. The controller keys its pose on `getCanvas()`'s size and
  `getVerticalFieldOfView()`, so keep both on the map you hand it.
- The camera's ground position is the pose's `lng`/`lat` (or `controller.placed`), the station, never
  `map.getCenter()`: pitched at the horizon from eye level the map's centre is kilometres away on the skyline.
- A frame loop that sleeps while nothing moves must be woken by whatever moves the camera (a prop, a key, the map's
  `data` or `resize`), or the camera stays where it was. `onPosition` reports at most every 100 ms; round the pose
  before it reaches React state, never a raw per-frame pose.
- MapLibre's map target is kept 40 m ahead of the eye: a target near the horizon puts the near clip plane hundreds of
  metres out and clips everything beside the line.

`/eye-level/react`'s `EyeLevelTerrain` raises the eye map on elevation tiles the application supplies (`dem`, as
`MapTerrain`'s), under `EYE_LEVEL_SKY` unless given another `sky`; `terrain` defaults to on.

```tsx
<Map>
  <EyeLevelTerrain id="site" dem={{ tiles: [url], encoding: 'terrarium', maxZoom: 15 }} />
</Map>
```

`useEyeLevelCamera({ map, active, path, stations, elevation, startDistance, createController, frame, awakeMs })`
runs the controller and the frame loop while `active` and the map is loaded (pass `null` before), and stops both
when it goes inactive, unmounts, or the line, stations or elevation change. `frame` is always the latest one passed
and gets the controller and the map's window (`view`) besides the loop's fields; it calls `controller.tick` itself,
so the application keeps its own controls (keys, pointer look, walking) and builds the options each frame.
`createController` makes a subclass; `startDistance` and `createController` are read when the camera starts. It
returns `controllerRef` (`controllerRef.current?.seek(metres)`) and a stable `wake`: call it whenever a prop or a
control moves the camera.

`EyeLevelCamera` is the same for the map it is mounted in, with `tick`'s options as props (`playing`,
`speedMetersPerSecond`, `eyeHeightMeters`, `lookAt`, `yaw`, `tilt`, `fixedLook`, `walk`, `onPosition`, …) and generic
defaults (paused, 1.6 m eye, 10 m/s). It wakes on every render, so a changed prop moves the camera; `startDistance`
is read at start and again whenever `seekKey` changes; `dem` mounts `EyeLevelTerrain` too. Its line is keyed by the
coordinates' values, so a new array of the same points keeps the camera standing.

`useEyeLevelPose()` keeps the pose for React: pass its `onPosition` to the camera, render its `pose` (position to 4
decimals, about 10 m; bearing held until it turns 5°; distance to 10 m; the same object until one of those changes),
and read the raw last report from `poseRef` where it must be exact. `roundPose` is the same rule outside React.

On the plan map, `EyeLevelPlanViewer` draws the camera's wedge and eye (`MapViewerCone`, layer ids starting
`viewer-cone-fill-` and `viewer-cone-eye-`, kept above the plan's other layers and taking no clicks) at the pose's
ground position facing its bearing; give it the eye map's horizontal field (`horizontalFov` of its vertical field
and canvas shape). `EyeLevelPlanClickToMove` is opt-in: mounted while the eye-level view is open, a plain click on
the plan calls `onMove` with the point, and the application decides where on its line it lands
(`distanceAlongPath`, then a seek). Pass `onMove={null}` while a drawing or a pick holds the plan's clicks, and an
`ignore` predicate for features whose clicks are their own (a viewpoint that opens a card): every plan layer that
takes clicks must choose. `MapHeadingIndicator` is a flat needle for the eye map that turns with the bearing only
and is never tilted with the pitch; it is not a button, because resetting north would turn the camera off its line.

```tsx
const { pose, onPosition } = useEyeLevelPose()
const [seek, setSeek] = useState({ distance: 0, key: 0 })
<Map>{/* plan */}
  <EyeLevelPlanViewer pose={pose} fovDegrees={fov} />
  <EyeLevelPlanClickToMove
    onMove={(point) => {
      const distance = distanceAlongPath(path, point)
      if (distance !== null) setSeek((s) => ({ distance, key: s.key + 1 }))
    }}
  />
</Map>
<Map>{/* eye */}
  <EyeLevelCamera coordinates={line} elevation={grid} dem={dem} onPosition={onPosition}
    startDistance={seek.distance} seekKey={seek.key} />
  <MapHeadingIndicator />
</Map>
```

The example's `/eye-level` route (`examples/toolkit-consumer/src/EyeLevelExperience.tsx`) pairs the two maps over
terrain made in the browser, and `tests/eye-level.spec.ts` checks them in a browser.

## DEM terrain

`/terrain` turns Terrarium tiles into an elevation mosaic for analysis
(sightlines, profiles, viewsheds). Pick a range with `demTileRange(bounds, zoom)`,
load it with `loadElevationGrid({ range })` and sample `grid.elevationAt(lng, lat)`.
A tile that fails to load leaves its ground `NaN`, never sea level, and the result
reports `missingTileCount`. Decoding is injectable (`decode`), so the same loader
runs in a worker (`createImageBitmap`, the default) and in Node with its own PNG
reader. Validated PNGs persist in Cache Storage through `store`: pass
`createTerrainTileStore('your-app-terrain-v1')` to keep your tiles apart from
another app's on the same origin.

### Terrain analysis

`/terrain` also turns a grid of elevations into slope, aspect, sun and the
overlays drawn from them. The module (`terrain/analysis.ts`) is pure maths over
typed arrays, with no DOM, MapLibre or Node API, so it runs in a worker or a
MapLibre protocol that renders raster tiles, and in a phone app. A
`TerrainRaster` is `{ width, height, elevations, cellSizeMeters }`: row-major,
row 0 on the north edge, metres, `NaN` for missing ground; the cell size is a
number or `[x, y]`. `tileCellSizeMeters(z, tileY, tileSize)` gives the size for
a Web Mercator tile (pass the tile's own pixel width, not its buffer).

Angles are degrees. Azimuths and aspects run clockwise from true north. The
toolkit's `sunPosition` already reports its azimuth that way (the almanac's
south-based angle plus 180°); `sunAngleAt(date, lat, lng)` returns it as a
`SunAngle { azimuthDegrees, altitudeDegrees }`.

- `slopeAspectGrid(raster)` gives slope (0..90) and aspect, the direction the
  slope faces downhill (0..360), as `Float32Array`s. Edges and cells next to a
  hole use one-sided differences; aspect is `NaN` under 0.5° of slope
  (`FLAT_ASPECT_SLOPE_DEGREES`). `aspectSector(degrees)` names the 45° sector
  centred on each of `ASPECT_SECTORS` (a boundary belongs to the sector
  clockwise of it; `NaN` is `null`).
- `shadeGrid(raster, sun, { castShadows, zFactor, crop })` gives illumination 0..1,
  the Lambert cosine between the sun and the surface normal, 0 with the sun
  below the horizon, `NaN` where the ground is missing. Cast shadows sweep the
  grid once from the sun's side carrying the grazing-ray height, so they cost
  O(n), not a ray march per cell. Their horizon is the raster: terrain outside
  it casts nothing, so pad a tile on the sun's side when shadows from beyond its
  edge matter, and pass the tile itself as `crop` (`{ col, row, width, height }`):
  only those cells are lit and returned.
- `terrainAnalysisRgba(kind, raster, options)` returns straight-alpha RGBA,
  transparent where nothing is highlighted or the ground is missing, for
  `slope` (`SLOPE_ANGLE_CLASSES`: 27–30, 30–35, 35–40, 40–45 and 45°+, under 27°
  clear; or your `slopeClasses`, `min <= slope < max`), `aspect`
  (`ASPECT_COLORS`, only `filter.aspects` when passed), `elevation`
  (`ELEVATION_RAMP` across the band, clear outside it), `flat` (slope at or
  under `flatMaxSlope`), `custom` (elevation, slope and aspect sector all in the
  filter) and `shade` (black, alpha `(1 − light) × SHADE_MAX_ALPHA`, cast
  shadows on; needs `sun`). `opacity` multiplies every alpha; `crop` colours and
  returns those cells only. Filter values not
  passed come from `DEFAULT_TERRAIN_ANALYSIS_FILTER` (500–2000 m, 35–45°, N, NE
  and E, flat under 5°). `terrainAnalysisLegend(kind, options)` lists the
  matching `{ color, label }` entries.

### Terrain analysis on a map

`MapTerrainAnalysis` (from `/map`, inside a `<Map>`) draws one of those kinds as
raster tiles computed in the browser from a DEM: `dem` is `{ tiles, encoding
('terrarium' | 'mapbox'), tileSize, maxZoom, minZoom?, attribution? }`, as
`MapTerrain` takes it. Other props: `kind`, `filter`, `slopeClasses`,
`shadeTime` (ms or a `Date`; `null`, the default, follows now in steps of
`TERRAIN_SHADE_NOW_STEP_MS`, five minutes), `opacity` (default 0.7, changed in
place), `visible`, `beforeId`, `minZoom` (default
`DEFAULT_TERRAIN_ANALYSIS_MIN_ZOOM`, 10), `maxZoom` (default the DEM's plus
`TERRAIN_ANALYSIS_OVERZOOM`, 3), `tileSize` (512), `id` (default
`terrain-analysis`), `fadeDuration` (150) and `handoffNote` (`false` for none).

- Each tile is computed in a worker (`terrain-analysis.worker.ts`), or on the
  page's thread where there is none or it fails, from the DEM tiles at
  `min(z + log2(tileSize / dem.tileSize), dem.maxZoom)`; past the DEM's last
  zoom the tile is cut from it and resampled bilinearly. It is padded with its
  neighbours' cells (none for `elevation`, one cell for the gradient kinds, and
  for `shade` with the sun up `TERRAIN_ANALYSIS_SHADE_MARGIN_TILES` tiles toward
  the sun), so tiles meet without a seam. Terrain beyond that margin casts no
  shadow into the tile: about 5.6 km at zoom 12 and 0.7 km at zoom 15 at 54° N.
  The sun is taken at each tile's centre.
- The worker keeps decoded DEM tiles in an LRU
  (`TERRAIN_ANALYSIS_DEM_CACHE_TILES`, 80: a tilted view with a low sun reads
  about 70), shares one read between the tiles that want it, aborts it
  `TERRAIN_ANALYSIS_DEM_LINGER_MS` (300) after the last of them is aborted
  (MapLibre aborts a tile that leaves the view, and every tile at each step of a
  slider, which asks for the same ground again at once), and keeps at most
  `TERRAIN_ANALYSIS_MAX_DEM_REQUESTS` (6) reads in flight. A DEM tile under the
  analysis tile that fails fails the tile; a neighbour that fails only loses its
  padding. A tile with nothing drawn is returned empty.
- Tiles are drawn one at a time with the thread given back in between
  (`createTileTurns`), so a tile dropped while it waited is never drawn: dragging
  `shadeTime` does not finish the times already passed.
- What a tile shows is all in its URL,
  `pgmaps-terrain-analysis://tile/<size>/{z}/{x}/{y}?k=<kind>…&d=<dem>`
  (`terrainAnalysisTileUrl`, `parseTerrainAnalysisTileUrl`), holding only what
  the kind reads: a change to the elevation band does not reload a slope layer.
  A change that does is a new source handed over with `MapRasterHandoff`
  between `id` and `${id}-handoff`, so the previous analysis stays drawn until
  the next has its tiles, with `MapHandoffNote` saying so after 400 ms. The
  protocol is registered once a page; it and the worker are released
  `TERRAIN_ANALYSIS_RELEASE_MS` (10 s) after the last layer goes.
- `TerrainAnalysisLegend` takes the same `kind`, `filter` and `slopeClasses`
  and draws the key from `terrainAnalysisLegend`: a `MapGradientLegendItem` for
  the elevation band, `LegendItem` swatches otherwise. Put it in a
  `MapLegendPanel`.

The tile maths is pure and exported for tests and other hosts:
`terrainAnalysisMargins(kind, sun, size)`, `terrainAnalysisTilePlan(z, x, y,
size, dem, margins)` and `TERRAIN_ANALYSIS_KINDS`.

### Relief: fifteen views of bare ground

`terrain/relief` works out pictures of a height model that show shapes a plain
hillshade hides. It is DOM-free. `RELIEF_VIEWS` describes each view (label, what
it shows, its colours) and `RELIEF_PRESETS` names settings worth starting from.

- `reliefValues(raster, settings, crop?, quality?)` measures a `ReliefView` over
  a grid with its cell size in metres; `reliefReach(settings, cellSizeMeters,
quality)` is how much ground it needs round what is drawn. `quality` `'light'`
  looks along fewer directions, for phones.
- `reliefRgba(values, look, elevations?)` colours them. A `ReliefLook` holds the
  ramp, the range, contrast, an optional `water` level and an optional
  `anaglyph` (red-cyan): none of them changes what is measured.
- `reliefStretch` is the 2 to 98 per cent range of what is on show, and
  `steadyRange` keeps a range while a new one is close to it.
- `encodeReliefParams` / `decodeReliefParams` (`terrain/relief-params`) write and
  read settings and look as a query string.
- `softenRounding(raster, step)` smooths the steps of heights stored to a
  fraction of a metre, never by more than the rounding. A DEM names the zoom its
  full precision starts at as `fullPrecisionZoom`.

`MapRelief` (from `/map`) draws them as tiles on the same protocol and worker as
`MapTerrainAnalysis`: `dem`, `settings`, `look`, `quality`, `opacity`, `visible`,
`beforeId`, `minZoom`, `id` (default `relief`). A tile's measured values stay in
the worker, so a change of ramp, contrast or water level only recolours.
`useReliefStretch({ dem, settings, quality, area })` gives the range for the
ground on show, and `ReliefLegend` draws the key.

### A lens over a map

`MapLens` (from `/map`, inside a `<Map>`) is a round window with a map of its own
that keeps to the ground under it. Its `children` are the layers seen through it.
`place` is `{ x, y, diameter }` as shares of the map and pixels (`null` for the
middle) and `onPlaceChange(place, done)` follows a drag; `dial` puts an angle's
knob on the rim. It can be moved, sized and turned by keyboard, and asks only for
the tiles in the circle. The map under it is held flat meanwhile. It keeps to the
part of the map inside the camera padding, so a page that pads its camera for a
bottom sheet has the lens move clear of the sheet, and back when it closes.

### The ground's skyline

`terrain/skyline` sweeps the horizon round a place, with the Earth's curve and
refraction (`REFRACTION_CHOICES`). `planSkyline` chooses rings of DEM zooms
within a tile budget (`SKYLINE_TILE_BUDGET`), `loadSkylineRing` reads one, and
`computeSkyline(observer, rings, options)` gives altitude, distance, position and
`SKYLINE_FLAG` doubts for each bearing; over the near rings alone it is a true
answer for their range. `skylineAt` reads a bearing, `skylineLines` is GeoJSON,
`seenGroundRgba` colours the ground seen or hidden, and `peakVisibility` judges
named summits. "Visible" means some of the peak shows. Bare ground only.

### Measuring a landform, and ground below a level

`measureLandform` (`terrain/landform`) reads a mound, hollow, bank or slope at a
point: height, size, area and direction, with the reasons to doubt them.
`groundAtOrBelow` (`terrain/water-level`) is the ground at or below an elevation.
It is not a flood model: nothing about how water would get there is considered.

### Blocks of ground and red-cyan pictures

`groundBlock(window, { shape, … })` (`terrain/ground-block`) is a closed solid with
the ground on top, a flat base and walls, within `GROUND_BLOCK_VERTICES`;
`checkClosedMesh` tests that it can be printed. `anaglyphRgba` (`terrain/anaglyph`)
shifts a picture by its heights for red-cyan glasses.

### The sky at any date

`calculations/ancient-sky` (deep import) places the Sun, Moon and stars from
4500 BC to today: `bodyPlace`, `bodyPath`, `yearArcs` (solstices and
equinoxes), `lunarStandstill`, `seasons`, `lunarPhase`, both calendars, and
`riseSetAgainst(skyline, body, options)` for rising and setting over real ground.
`calculations/bright-stars` (deep import) is `brightStars()`, brightest first, from
the Yale Bright Star Catalogue. For times of day now, use `sunPosition` and its
neighbours.

Parts of these are adapted from LiDAR Lens (MIT): see `NOTICE-LIDAR-LENS.md`.

## Measured sizes and folds

A component that draws at an element's size, or changes its layout by it, keeps
that size through `useElementSize(ref, options?)` (`/ui`): measured before the
first paint, no re-render for an unchanged size, and a hidden element (0 × 0)
keeps its last size. Options: `box` (`border`, the default, or `content`, inside
padding), `initial` (the size before the first measurement), `accept` (which
measurements count; a viewer that needs an area passes one requiring both
sides) and `immediate` (re-render inside the resize with `flushSync`, so a
canvas or SVG never shows a stretched frame; `ChartViewport` uses it). The
target may be the element itself, for one the host does not render.

A layout that folds, wraps or hides something below a size takes
`useSizeFold(size, { foldBelow, unfoldFrom }, initial?)`, or `nextFold` where
no hook fits. A switch nearly always changes the size it was measured on (a
chart hiding its readouts gives its panel back padding and reads taller), and
without a gap it flips every frame with nothing reported. Keep `unfoldFrom`
above `foldBelow` by more than the switch moves the size; `nextFold` refuses the
reverse. `DashboardToolbar` keeps its row from `inlineAt` until 16 px narrower,
and `MapTimeline`'s densities take the same gap on the way up.

## Clipboard feedback and transports

`/ui` exports `useClipboardText`, `CopyButton`, `createClipboardController`,
`writeClipboardText`, `copyTextWithSelection`, and their contracts.

`useClipboardText(options)` returns `{ status, error, text, copy, reset }`.
`status` is `'idle' | 'pending' | 'copied' | 'failed'`; `copy` accepts a string
or an async string producer and returns `Promise<boolean>`. Feedback resets after
`resetAfterMs` (default 1800) or `failureResetAfterMs` (default 2400); zero retains
feedback until reset. Each instance is independent. Unmount/reset clears timers
and supersedes pending producers/writes, and an older attempt cannot overwrite a
newer snapshot. `createClipboardController` exposes the same state via
`getSnapshot` / `subscribe` for a host without React.

The default transport uses `navigator.clipboard.writeText`; absent support is a
failure. `writeText` can inject a host transport. Optional `fallback(text, error)`
can copy using a host mechanism; `false` or a throw indicates continued failure.
`copyTextWithSelection` is an opt-in browser fallback that restores the previous
focus and selection. No fallback is silently enabled.

`CopyButton` takes `text`, optional state labels or `renderLabel(snapshot)`, and
`options`. It disables itself while pending, reports busy/live state, and calls
`onResult({ copied, text })` for host-owned manual-copy UI. Preserve URL
serialization, validation and domain-specific error messages in the host.

## Floating notifications

`/ui` exports one notification card and the stack that places it.

- `NotificationCard` draws a notice: `tone` (`info`, `loading`, `success`,
  `warning`, `error`), `title`, `message`, `icon` (replaces the tone's icon;
  `null` drops it), `progress` (`{ value, max, label?, valueText? }`, a
  determinate bar plus "`value` of `max`"), `action` beside the text, `actions`
  in a row below, `onDismiss` + `dismissLabel` for a close button. `error` is
  `role="alert"` (assertive); every other tone is `role="status"` (polite).
  Remaining props, such as `aria-label` and `data-*`, go on the card.
- `NotificationViewport` is the fixed stack: bottom-right (24rem) from Tailwind's
  `sm`, full width along the bottom below it, above the safe-area inset, at
  `z-notification` (2200). It lets clicks through between cards. Cards stack in
  arrival order.
- `NotificationProvider` owns one stack for its subtree; mount it once near the
  root. `<Notification>` shows while it is mounted (the host owns its presence and
  `onDismiss` asks the host to remove it). `useNotifications()` returns the store:
  `push(options)` returns an id, and `update`, `dismiss`, `remove`, `clear`.
  Pushed `success` and `info` notices close themselves after
  `NOTIFICATION_DURATION` (5 s, 6 s); `loading`, `warning` and `error` stay. The
  timers pause while the pointer or focus is in the stack. `duration` overrides
  the default; `0` or `null` keeps a notice.
- `createNotificationStore` is the same state without React, for pushing from
  outside a component; hand it to `NotificationProvider store={…}`.

Cards render where the provider is, so `action`/`actions` content reads React
context from there, not from the component that declared it. A `<Notification>`
outside any provider renders its own viewport, so two of them would overlap: use a provider wherever more than one can show. In a standalone
consumer, render the provider inside a `.geo-toolkit` element (such as
`WorkspaceProvider`) so its scoped styles apply. Cards animate in with
`.geo-motion-notification` and leave without an exit animation; reduced motion
drops the entry too.

## Numeric scrub field

`ScrubNumberField` edits one number: drag sideways to scrub (a full-width drag
spans `min`–`max`; Shift is ×0.1), click or press Enter to type (units and a
decimal comma are accepted; Escape cancels), arrow keys step (Shift ×10). The
tinted bar shows the value's place in the range. It is plain CSS, so it works
outside a workspace; theme it with `--gt-scrub-accent`, `--gt-scrub-bg`,
`--gt-scrub-border`, `--gt-scrub-border-hover`, `--gt-scrub-text`,
`--gt-scrub-muted`, `--gt-scrub-h`, `--gt-scrub-w`, `--gt-scrub-radius` and
`--gt-scrub-font`. `onChange` fires per frame; `onCommit` once per gesture.

## Donut ring maps

`DonutRingMap` draws a world map ringed by one donut per place, each joined to
its place by a leader line, as one d3-drawn SVG (it prints and exports as
vector art). `layoutDonutRing({ width, land, places })` is its pure layout: the
largest radius whose ring of slots holds every place, the fitted projection,
and each place's slot, chosen by `assignRing` so leaders keep the places'
angular order and do not cross. Values are drawn counter-clockwise from the
top in legend order; pass `emphasized` for legend hover and `itemProps` for
host tooltips and data attributes.

### Raster tile URL templates

`xyzTileTemplate(template)` from `/map` converts ArcGIS
`{level}/{row}/{col}` to `{z}/{y}/{x}` and accepts WMTS
`{TileMatrix}`, `{TileRow}` and `{TileCol}` in paths or query parameters.
Pass the returned template in the `tiles` prop of `MapRasterLayer`. Existing XYZ
templates pass through. A missing zoom, column or row placeholder raises an error.
Supply a Web Mercator matrix set with numeric zoom levels and a northern row
origin. The caller chooses the matrix set, tile size, zoom limits and attribution.

## Travel time on a network

`isochroneLines(edges, budget)` from `/calculations` returns a GeoJSON
MultiLineString. Supply one `IsochroneEdge` per physical path with its
`coordinates` in [longitude, latitude] order, traversal `duration`, and shortest
arrival times `fromStart` and/or `fromEnd` for the permitted directions. Use
one unit throughout. Omitted or infinite arrival times exclude that direction.
The caller supplies the routing data, access rules and cost model. Costs are
uniform along each path. Split paths where travel speed changes.

`isochroneContour(lines, cellMeters = 30)` draws an approximate MultiPolygon
around the clipped paths. It smooths a local grid capped at 512 cells along
the longest span. Use city-scale data away from the poles and antimeridian.
Filter destinations by their network arrival times, since smoothing can cover
nearby water or other inaccessible land.

`MapTimeDrag` from `/map` renders a stationary slider at `origin` inside a
`Map`. Supply the visible marker as children. Dragging previews whole minutes
up to `maxMinutes` (60 by default). Optional `distance` sets the maximum travel
in CSS pixels. A tap keeps the previous limit. Escape or pointer cancellation
discards the preview. Arrow keys, Page Up/Down, Home and End commit directly.
The host can style the floating readout with `renderLabel` and use
`MapLineLayer`'s `blur` (pixels, default 0) for a soft glow behind a sharp line.

```tsx
<MapTimeDrag origin={origin} label="Walking time" minutes={limit} onPreview={setPreview} onCommit={setLimit}>
  <span className="location-dot" />
</MapTimeDrag>
```

Pass `preview ?? limit` to the calculation when non-null. Clear the filter by
setting `limit` to null. Both release and cancellation send a null preview.

## Route searches on a road network

`/calculations` finds routes over a whole region's roads in a browser, and gives back what the search
looked at so a map can show it. The host supplies the roads, their classes and what each costs.

- A build script writes the file with `encodeRoadNetwork({ nodes, edges, classes, names, meta })`: gzip
  it. An edge is the road between two junctions, with its bends, stated length in metres, class, name
  and, when every edge has them, a height at each point. `decodeRoadNetwork(bytes)` reads it back into typed
  arrays. Positions keep five decimals, about a metre.
- An **arc** is an edge in one direction: `edge * 2` from its start to its end, `edge * 2 + 1` back.
  `arcCost(arc)` returns any non-negative cost (seconds, say), or `Infinity` to close that direction.
- `nearestRoadNode(network, [lon, lat])` returns the junction and its straight-line distance. Cut long
  roads into edges of a few kilometres when building, or a place beside one is far from its junctions.
- `roadRoutes(network, from, to, arcCost, options)` returns the best route, then real alternatives: at
  most `count` (3), no dearer than `maxStretch` (1.4) times the best, sharing no more than `maxShared`
  (0.6) of their cost with roads already chosen. They are the plateaus of the two search trees, so each is
  the best way from some point on it to both ends. `routes` is empty when nothing connects.
- `roadRouteLine(network, arcs)` returns the line with the distance and height at each point.
- `roadSearchWave(network, search, arcCost)` returns the roads both searches reached before they met, each
  with when. Give it to `MapNetworkWave`.

```tsx
const search = useMemo(() => roadRoutes(network, from, to, seconds), [network, from, to])
const wave = useMemo(() => roadSearchWave(network, search, seconds), [network, search])
<MapNetworkWave wave={wave} leaving={found} onArrive={() => setFound(true)} color="#cbd5e1" headColor="#ffffff" />
```

`MapNetworkWave` (from `/map`) draws tens of thousands of pieces on the graphics card and repaints only
while the front moves or fades. A new `wave` object starts it again, so memoize it. With reduced motion
the whole network shows at once and `onArrive` follows straight away. It needs a flat map. A page
hidden from view draws no frames, so do not let the host's own work wait on `onArrive` alone.

### Layer keys and a readout at the pointer

`KeySwatch` (from `/ui`) puts a layer's colours in one short bar: `gradient`, `steps`, `dots`, `dashes`,
`line`, `area` or `hatch`, with what each end means beside it. Use it in a list of layers, where
`ScaleLegend` has no room.

`LayerCard` (from `/ui`) says what a layer is before it is turned on: a picture, its name and key, what it
shows and short facts such as its source. Use it beside a hovered row or in a pane beside a search. The
picture is inert, so it can be a small live map.

`MapCursorReadout` (from `/map`) is a pill beside the pointer. `read(place, signal)` returns text, null or
a promise. Keep it stable: a new function reads the same place again. Set `delayMs` when it asks a
server. The last answer stays until the next arrives. It is a pointer's extra and hidden from a screen
reader, so offer the same facts elsewhere.

## Magnetic declination, bearings and travel times

These `/calculations` entry points are pure maths with no runtime peers, so a phone app can use them too.

`magneticField(lat, lng, date, altitudeKm = 0)` evaluates the World Magnetic
Model 2025 (NOAA NCEI and BGS, public domain; coefficients embedded from the
official `WMM.COF`). Give geodetic WGS84 degrees, a `Date` or `{ decimalYear }` (a bare number,
which could be epoch milliseconds, throws),
and the height above the ellipsoid in kilometres. It returns `declination` and
`inclination` in degrees and `north`, `east`, `down`, `horizontalIntensity`
and `totalIntensity` in nanotesla. `magneticDeclination` returns only the
declination, east positive. The model is valid from `WMM_EPOCH` (2025.0) to
`WMM_VALID_UNTIL` (2030.0); outside that range it extrapolates. Compare
`decimalYear(date)` with these constants to warn. Results match NCEI's
published test values to 0.01°.

Bearings are degrees clockwise from north. A magnetic bearing equals the true
bearing minus the declination. `normalizeBearing` folds an angle into
0 ≤ x < 360. `trueToMagnetic`, `magneticToTrue` and
`bearingInReference(trueBearing, 'true' | 'magnetic', declination)` convert
between true and magnetic bearings. `formatBearing(degrees, { reference, style,
points })` writes `"047° T"`, `"NE"` or `"047° M (NE)"`. It writes the bearing
as given, so convert it first. `cardinalDirection(degrees, 4 | 8 | 16)` names
the nearest compass point. For the bearing between two points, use
`bearingDegrees` from `/eye-level`.

The Munter method estimates hours as (horizontal km + ascent / 100 m + descent
/ 200 m) / rate. `MUNTER_RATES` holds the published rates in units per hour:
`hike` 4, `ski-tour` 4, `ski-descent` 10, `snowshoe` 4 and `difficult` 2.
`munterHours(leg, activity, { rate })` gives the time for one leg.
`calibrateMunterRate(actualHours, leg)` returns a personal rate to pass back as
`rate`. `profileTravelTime(points, activity, { rate, elevationNoiseMeters })`
takes cumulative distance and elevation points, such as a DEM profile. It counts
ascent and descent with a hysteresis (3 m by default), so noise does not inflate
the climb. `activity` may be a function of each segment's gradient (rise over
run), so a ski route can use `'ski-descent'` downhill. `rate` may be one number or
rates by activity. `formatDuration(hours)` writes `"2 h 15 min"` or `"45 min"`.
Hosts own route drawing, wording and presets.

```ts
const declination = magneticDeclination(lat, lng, new Date())
const label = formatBearing(bearingInReference(bearing, 'magnetic', declination), {
  reference: 'magnetic',
  style: 'both',
})
const { hours } = profileTravelTime(profile, (g) => (g < -0.05 ? 'ski-descent' : 'ski-tour'))
```

## Power lines and airborne LiDAR

These pure entry points have no runtime peers. Hosts own data, source attribution, terrain, rendering, styling and animation.

```ts
import { powerRoute, powerGeometry, spanView } from '@pgmaps/geo-toolkit/calculations/power-lines'

const route = powerRoute([
  {
    point: [1, 48],
    design: 'delta',
    height: 30,
    attachments: [
      [-10, 24],
      [0, 24],
      [10, 24],
    ],
    sag: [7, 7, 7],
  },
  {
    point: [1.004, 48],
    design: 'delta',
    height: 31,
    attachments: [
      [-10, 25],
      [0, 25],
      [10, 25],
    ],
  },
])
const segments = powerGeometry(route, [120, 125])
const camera = spanView(route, 0, 0.5, true)
```

Supply an ordered, connected path of distinct, local longitude/latitude points. Split branches, long data gaps and antimeridian crossings before calling. The route retains support order, cumulative spherical distance in metres, a tangent for orienting each frame, and outgoing bearing. For flight targets, vary the span index and fraction or request the perpendicular view. Terrain and all dimensions are in metres. Null heights suppress adjacent spans. The three procedural designs are a V-shaped delta frame, tapered lattice and pole. Keep attachment pairs (right of path, above base) in consistent wire order. Omit outgoing sag to break a connection. Nonnegative sag is drop below the straight chord at midspan. The approximation uses a vertical parabola. Feed the returned segment endpoints to a 3D line renderer, colour by part or zero-based support/span index, and use band for wire picking. Enlarging the optional display scale also scales sag.

`@pgmaps/geo-toolkit/calculations/power-scan` works on one short, straight strip at a time. Reproject and crop off the UI thread. Use local metres for x along the line and y to the right, with z and ground in the same datum. `detectSupports` finds dense four-metre windows of elevated points, ranks by return count and suppresses adjacent peaks. Inspect the results against imagery or another flight. Set height, width, minimum separation and counts for the line design, trees and point density. `fitWireBands` takes two ordered supports, expected offsets, search radius, minimum height and end buffer. It fits a quadratic using median returns in 30 bins and rejects outlying bins. It returns null when a band lacks support or a credible fit. Review the fit before using it.

`vegetationProfile` accepts externally tagged vegetation returns and returns the smallest signed vertical difference from any fitted band within the chosen lateral radius in each distance bin. Missing samples stay null. Report sampling thresholds, dates, and the uncertainty of the vegetation labels. The results are screening estimates. They cannot establish safe operating clearances or account for load, weather or conductor motion.

### Local 3D assemblies

Import `powerAssembly` from `@pgmaps/geo-toolkit/calculations/power-assembly`. For a single support call `powerAssembly(route, index, { start: 480 })`. Include `end` in the same elevation datum to generate the connected outgoing span. The optional fourth parameter sets wire subdivisions, default 48. A missing end elevation, terminal support or break produces a tower only. The returned origin is longitude, latitude and base elevation. Local coordinates are right-handed metres, +X to the right of the outgoing bearing, +Y up and −Z along the span. The plan preserves the bisectors at bends and the rise between bases.

Use `stages` for reversible part visibility, `sockets` for attachment locations ordered by support and wire band, and `pieces` for solid or line rendering. Each piece has an ID, route index, role, shape and two local endpoints. A disc's endpoints describe its diameter and its centre lies on a vertical string. Pads extend down from each frame leg for illustration. Piece counts include subdivisions and schematic hardware. They are unsuitable for procurement. The renderer owns material, thickness, animation, mesh disposal and export. For other projections, pass `project(index, right, forward)` to `powerGeometry` to position members in a custom frame. The callback returns horizontal coordinates. The offsets already include display scaling. Z remains elevation above the common datum.

### Route cameras and canopy geometry

Use `routeCamera(route, turnMetres)` from `@pgmaps/geo-toolkit/calculations/route-camera` with a `powerRoute` or local stations containing `point` (longitude, latitude), cumulative `metres` starting at zero and outgoing `bearing` in degrees clockwise from north. Split at discontinuities or the antimeridian. The returned sampler takes a distance in metres and gives a clamped segment index, fraction, centre and smoothed bearing. Turn radii never exceed half either adjacent segment. For continuous motion pass elapsed seconds multiplied by metres per second. Use `blendCamera(from, to, fraction)` for eased local position, zoom, pitch and short-arc heading transitions. For an orbit add a time-based bearing offset to a fixed target. `terrainPitch(pitch, run, behind, target)` compensates for rising foreground when both elevations are known in a common metric datum. It cannot guarantee obstacle clearance. The host owns playback, padding, terrain queries and interruption.

Import `canopySamples` and `coniferMesh` from `@pgmaps/geo-toolkit/calculations/canopy`. Pass an iterable of local metric `LineReturn` values with explicit vegetation evidence, a grid `cell` size and `minHeight` in metres, and a positive integer `minReturns`. Each supported cell returns the observed point at the lower 95th percentile of relative height and its cell count. Empty cells stay empty. Sort or tile large scans off the UI thread. A representative canopy point is unsuitable for tree counts or clearance analysis. `coniferMesh(sides, tiers)` produces unindexed triangle attributes for positions, normals and RGB colour multipliers with +Z up. Instance at terrain elevation and scale by crown radius, radius and height.

## Watching an asset

Pieces for a page that watches a line, a site or a route: a reading against a threshold, where it is heading, what an intervention changes, and who is out there. They hold no data and know no hazard but fire. The host supplies the readings, the models, the wording and the decisions.

| Import                                                                                                                         | What it does                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `calculations/watch`                                                                                                           | `riskLevel`, `valueAt` and `crossingTime` for a series of `[hours, value]`; `levelSpans` for the levels it goes through; `crossingShare`, `shareOver` and `ensembleBand` over an ensemble, `likelihoodWords` and `consequenceWords` for the names; `applyResponses` for ramped effects of events and work; `riskScore` and `combinedExposure` |
| `calculations/fire-spread`                                                                                                     | Rate of spread by the Canadian Fire Behaviour Prediction equations for listed conifer fuels: `fireGrowth` by hour and bearing, `fireOutline` and `fireApproach` to a line                                                                                                                                                                     |
| `calculations/corridor-geometry`                                                                                               | `stationAlong`, `lineBetween`, `nearestOnLine`, `offsetLine`, `densifyLine`, `circleRing`, `surroundMask` in metres on short lines                                                                                                                                                                                                            |
| `calculations/mission-plan`                                                                                                    | `surveyBox`, `surveyCorridor`, `flightPhases` and `missionAt`: a position, phase and share for any minute                                                                                                                                                                                                                                     |
| `calculations/area-survey`                                                                                                     | `surveyArea`: back-and-forth passes over any simple polygon from a start point; `cameraPlan` and `scannerSpacing` for how far apart they go; `batteryFlights` splits the route by battery into mission phases, counting turns and climbs                                                                                                      |
| `calculations/work-window`                                                                                                     | `workHours` tests each hour against named limits, `workWindows` lists the open runs long enough for a job                                                                                                                                                                                                                                     |
| `calculations/watch-statement`                                                                                                 | `parseStatement` and `printStatement` for `select max flow where place = 'coldwater'` and `watch flow at 'coldwater' above 166 m³/s`                                                                                                                                                                                                          |
| `calculations/piecewise-time`                                                                                                  | `piecewiseTimeScale`: one axis whose scale changes at stated times                                                                                                                                                                                                                                                                            |
| `ui/horizon-timeline`, `ui/outlook-chart`, `ui/risk-matrix`, `ui/level-strip`, `ui/level-mark`, `ui/sparkline`, `ui/arc-gauge` | The matching React components                                                                                                                                                                                                                                                                                                                 |
| `map/map-effects`, `map/map-effect-drawings`, `map/map-spotlight`                                                              | Moving drawings over a map, and one lit area on a dimmed map                                                                                                                                                                                                                                                                                  |

```tsx
import { crossingTime, type WatchSample } from '@pgmaps/geo-toolkit/calculations/watch'
import { OutlookChart } from '@pgmaps/geo-toolkit/ui/outlook-chart'

const flow: WatchSample[] = [
  [-24, 40],
  [0, 124],
  [4, 170],
  [26, 239],
  [72, 90],
]
const hours = crossingTime(flow, 166, 'above', 0) // 3.65

export const River = () => (
  <OutlookChart
    label="River flow"
    unit="m³/s"
    series={flow}
    time={0}
    now={0}
    threshold={{ value: 166, label: 'Record of 166 m³/s' }}
    formatTime={(time) => `${time} h`}
  />
)
```

Times are hours on any axis, sorted. Values between samples are linear, so a sparse record can seem to cross a threshold between two observations: test the observations themselves when you compare against a record. A crossing time is `null` when the series never crosses. `crossingShare` is the share of the supplied runs that cross. It is a probability only as far as those runs are.

```ts
import { batteryFlights, cameraPlan, surveyArea } from '@pgmaps/geo-toolkit/calculations/area-survey'

const camera = { sensorMm: [13.2, 8.8], focalMm: 8.8, pixels: [5472, 3648] } as const
const { spacing } = cameraPlan(camera, 100, { side: 0.7, forward: 0.8 }) // metres between passes
const { route } = surveyArea(corners, { spacing, start: launch })
const phases = batteryFlights(launch, route, { speed: 10, battery: 22, turn: 4, climb: 0.4 }) // null when the area is out of reach
```

`surveyArea` leaves `bearing` to the direction with the fewest turns unless you give one, and throws a `RangeError` when the polygon's sides cross: test with `isSimpleRing` while someone is drawing. Holes are not supported, and passes over a concave area can cross ground outside it. Heights are above the ground and the ground is taken as level, so check relief separately. The phases work with `missionAt`. Nothing here checks airspace, obstacles or line of sight. A `WorkLimit` returns `null` for an hour it has no reading for, which closes that hour and lists the limit under `unknown`, not `broken`.

`fireGrowth` returns metres travelled on each bearing, one row an hour, starting with zeros. It takes hourly temperature, humidity and wind and assumes flat ground, one fuel, cured fine fuel at its equilibrium moisture and no suppression, so it is a screening outlook and must not direct an evacuation. `fireOutline` grows every supplied point and closes narrow bays between them.

`HorizonTimeline` is controlled: the host owns the time, and while `playing` the control advances it by `hoursPerSecond`. Give it contiguous `segments`, each with the `share` of the width it takes. `RiskMatrix` places items by likelihood and consequence from 0 to 1; the likelihood rows are the word bands, which are not of equal width.

`MapEffects` belongs inside `Map`. It runs `effects` on one canvas above the map and under its markers, never takes the pointer, and draws with the map's own frames as the camera moves. Each effect gets a 2D context, seconds and a `project` that returns null behind the camera. With reduced motion the seconds stand still and the drawing stays. Keep the array stable between renders. Everything drawn there is decoration to assistive technology, so state the same facts in text.

## Solid models

`calculations/solid-models` builds small models as plain triangles, in metres, x east (or right), y north (or forward) and z up. It draws nothing and needs no 3D library. A model's `attributes` go straight into the `mesh` of a deck.gl `SimpleMeshLayer`, which the host installs.

| Export                                        | What it does                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------- |
| `solidModel`                                  | Collects faces, boxes and tapered tubes into one mesh                           |
| `towerSolid`                                  | A transmission support from `calculations/power-lines`, its arms along x        |
| `tubeSolid`, `stackSolid`                     | A unit cylinder along +x and a unit chimney, to scale to size                   |
| `droneSolid`, `pickupSolid`, `excavatorSolid` | Vehicles, nose towards +y                                                       |
| `tubePieces`                                  | A line as straight pieces of tube over the ground, with the orientation of each |
| `metresPerPixel`, `displayScale`              | How large to draw something so that it can be seen from far away                |

```ts
import { SimpleMeshLayer } from '@deck.gl/mesh-layers'
import { displayScale, towerSolid } from '@pgmaps/geo-toolkit/calculations/solid-models'
import { powerRoute } from '@pgmaps/geo-toolkit/calculations/power-lines'

const route = powerRoute(supports)
const towers = new SimpleMeshLayer({
  id: 'towers',
  data: route.map((_, i) => i),
  mesh: towerSolid(route[0]),
  getPosition: (i) => [...route[i].point, ground[i]],
  getOrientation: (i) => [0, (-route[i].axis * 180) / Math.PI, 0],
  sizeScale: displayScale(40, 34, latitude, zoom, 20),
})
```

Thin members vanish when a tower is a few pixels tall, so give `towerSolid` a larger `thickness` and `detailed: false` for a far view. `tubePieces` leaves out a piece where `ground` returns null, as it does before terrain has loaded. A model drawn larger than life should say so on the page.

## Weather radar

`/radar` reads what a radar viewer needs and draws nothing itself. Every module in it is DOM-free,
so it runs in a worker, in Node and in React Native.

- **Colour tables.** `parseColourTable(text)` reads the plain-text `.pal` format radar viewers
  share (GR2Analyst's, the files wxtools.org lists): `Product:`, `Units:`, `Step:` and `Color:`,
  `Color4:`, `SolidColor:` and `SolidColor4:` stops, in either order. `colourAt(table, value)` is
  null below the first stop. wxtools.org states no licence for its files: a host fetches the one a
  person picks at run time and credits it, rather than bundling any.
- **NEXRAD Level 3.** `readLevel3(bytes)` reads the 8-bit base products of the US radars, as NOAA
  sends them and the public `unidata-nexrad-level3` bucket keeps them (`ATX_N0B_2026_12_14_18_49_21`;
  `level3KeyPrefix` and `level3KeyTime` name and read the keys): super-resolution reflectivity (153),
  velocity (154), differential reflectivity (159), correlation coefficient (161), specific
  differential phase (163) and hydrometeor class (165). It returns the site, scan time, tilt, the
  code scale and the radials. `level3Value(scale, code)` is a code's value; codes 0 and 1 are no
  data and range folding (`isRangeFolded`). Other products throw `Level3Error`.
- **bzip2.** `bunzip2(bytes, sizeHint?)` decodes one stream or several in a row and checks every
  CRC. The super-resolution products are bzip2-compressed; 1.3 MB of reflectivity takes about 60 ms.
- **On a map.** `rasterizeSweep(sweep, site, box, width, height)` puts the gate under each pixel's
  centre on a Web Mercator grid (`sweepBox(site, sweepRangeKm(sweep))`), so the picture's corners
  (`boxCorners`) fit an image source exactly. Ground range is taken as slant range (under 0.5% off
  at the lowest tilts). Colour the codes with a 256-entry lookup (`colourCodes`): build one from a
  table (`tableCodeColours(scale, table)`), from a function (`codeColours`), or for the classes
  (`hydrometeorColours`, with a legend). `defaultRadarTable(kind)` is this toolkit's own table for
  each kind; change only the lookup when only the colours change.

```ts
const product = readLevel3(new Uint8Array(await response.arrayBuffer()))
const site = { latitude: product.latitude, longitude: product.longitude }
const box = sweepBox(site, sweepRangeKm(product.sweep))
const codes = rasterizeSweep(product.sweep, site, box, 1024, 1024)
const pixels = colourCodes(codes, tableCodeColours(product.scale, defaultRadarTable('reflectivity')))
// new ImageData(pixels, 1024, 1024) → MapImageLayer with coordinates={boxCorners(box)}
```

### WMS time dimensions

`/map` reads a WMS layer's times from its capabilities text: `parseTimeDimension(capabilities,
layer)` gives every time (instants and `start/end/step` ranges, at most `MAX_TIMES` from the end of
a range) and the declared default. `timeAtOrBefore(times, at)` picks a layer's own time for a shared
timeline, for servers that answer only times they list.

### Warming a timeline's next frame

`useTilePrefetch(map, { templates })` loads the tiles `templates` would need for the current view
once the map has been still for `delayMs` (300), a few at a time, nearest the middle first, and
aborts them when the view or the templates change. It never touches the map's sources, so it pairs
with `MapRasterHandoff`: pass the next frame's template, and when the timeline moves the hand-off
finds its tiles in the HTTP cache. For a custom protocol pass `load`, the protocol's own loader,
so its cache fills instead. The DOM-free pieces are `tilesCovering`, `rasterTileZoom`, `tileUrl`
(`{z}`, `{x}`, `{y}` and `{bbox-epsg-3857}`) and `prefetchUrls`.

- A prefetched URL is reused only if it is the map's to the character. `tileBbox3857` writes the
  bounds as MapLibre 5 and later do, at full float precision; a rounded bbox never matched (PG Maps'
  weather page measured no cache hits until it was fixed). Check a new MapLibre against a real
  request before trusting it.
- Prefetch helps only where the host lets the browser cache tiles (`Cache-Control`). Keep the count
  small (`maxTiles`, `concurrency`): the host is shared with the map's own requests.

### Local vegetation and renderer choice

Use `/vegetation` to prepare measured peaks and lower foliage separately in Y-up local metres. Pass the surface sampler, variant count, seeded random function, lighting and cover width. Reuse the resulting positions, widths and sprite indices for static drawings and `/vegetationLayer`’s instanced WebGL meshes. The host owns its cropped texture atlas and disposes it after the layers. `createLocalScene().renderComparison(percent, prepare)` draws two scissored passes on one camera. The callback selects visible groups for each pass.

For a camera that can look down through the canopy, pass a `VegetationViews` layout as the fourth argument of `createVegetationLayer(points, texture, variants, views)`. Each variant occupies one block in a top-left, row-major atlas with `columns` blocks across. Render a tree of unit height and diameter centred in each square tile. Set `span` to the tile width in those units, including padding. Each block has `headings` columns at equal angles around Y, starting at +Z and turning toward +X. Its `elevations` rows run at equal angles from the horizon through the zenith. Use a final row of overhead views rotated to match each heading. The shader blends the four neighbouring views and projects each measured height and diameter independently. Omitting the layout preserves the upright sprite path.

`/rendererPreference` validates stored choices and resolves engine order. `/ui/renderer-choice` provides the shared preference hook and field, with a host field adapter. Hosts supply available IDs and labels, capability checks, fallback reasons and storage keys. `/map/ScaleMark` draws the distance label and straight end ticks.

### Translated scene stories

Use `/stories/storyLanguage` to assign stable scene IDs with `identifyScenes` before translating. A legacy interaction is resolved once by its original label. `storyText` lists the eligible paths. `readStoryLanguages` checks dictionaries against those paths. `localizeStory` resolves a view, leaving the original package for export. Hosts supply a locale, direction and optional messages to `SceneStoryRenderer` or `StoryLanguageProvider`. Keep the same storyId when changing languages. Hosts own storage and reading links.

## Report designer

Use `@pgmaps/geo-toolkit/visualizations` for the DOM-free model. A `ReportDataset` supplies typed fields, records and a default `PivotSpec`. The host decides which fields can be added and which units and precision apply. Set `additive: false` for snapshots or percentages. Field keys should be unique. Make labels meaningful in exports.

```ts
const recipe = { ...defaultReportRecipe(dataset), query: 'Year >= 2030' }
const report = runReport(dataset, recipe)
const first = report.pivot.cells[0]?.[0]
const contributingRows = first?.indices.map((i) => report.rows[i])
```

`compileReportQuery` validates typed comparisons, Boolean combinations, null checks and supported functions without running user code. `pivotReport` groups up to four fields per axis. Missing observations, empty cells and measured zeroes stay distinct. The single-observation statistic rejects duplicates. Subtotals recompute from original values. `reportDistribution` computes linearly interpolated quartiles and observed endpoints. The axis, record and cell limits are exported as `pivotLimits`.

The `/visualizations/react` entry exports `QueryEditor`, `PivotEditor`, `ReportChart`, `ReportTable` and `ReportDesigner`. The composed designer takes datasets, optional named presets with a persistence callback, a record selection callback and a render function for export actions. Presets contain a versioned recipe, with no source records. Give it immutable datasets. Export actions receive the current result and an accessor for the rendered chart SVG. A host can save tables and charts from the same selection without introducing a document or storage dependency in the toolkit.

## Geometry editing

Import the optional `@pgmaps/geo-toolkit/editing` entry point to keep the topology engine off other routes.
Use `finishSketch`, `geometryHandles`, `editVertex`, `insertVertex`, `removeVertex` and
`snapCoordinate` for geographic map input. Supply a pixel projection to snapping.
For projected coordinates, pass `'planar'` as the fourth argument to `editVertex`. Closing vertices stay paired. Use immutable snapshots with `startHistory`, `applyEdit`,
`undoEdit` and `redoEdit` for an entire change, including any temporary geometry.

For area and distance, project all coordinates into the same suitable planar CRS first.
Operations are two-dimensional. Validate source polygons with `invalidSurface` before overlay.
`bufferLines` accepts distance per side and dissolves the lines together. `clip` and `subtract`
return null for empty results. `dissolve` unions polygons and `explode` keeps holes with their shells.
`buildFaces(lines, mask?)` nodes the chosen linework and any mask rings, returning selectable
polygons. `splitSurface(mask, lines)` requires a real split. `checkCoverage(peers, parent?, areaTolerance?)`
reports invalid input and positive-area peer overlaps, plus gaps and spill when given a parent.
The optional tolerance applies to each reported area in squared input units and defaults to zero.
It does not modify geometry. Exceptions during overlay mean coverage is unknown and must be surfaced.

### Shapes for editing tools

These work in the units of the coordinates they are given: use one planar coordinate system for a feature, its
neighbours and the sketch. They throw an `Error` whose message can be shown when a sketch does not fit.

- `reshapeGeometry(geometry, sketch)` gives a line or an area the course of the sketch between the first and the last
  place where they meet. An area gains what the sketch closes outside it; cut in two, it keeps the larger piece.
- `splitPath(path, cutter)` cuts a line where a cutter meets it. `splitSurface` does the same for areas; give
  it `pastEnds(cutter)` when the cutter's ends were snapped to an edge, which they miss by the last digit.
- `completePolygon(sketch, neighbours)` makes the polygon between a sketch and the areas it starts and ends on, with
  their exact edges.
- `mergeGeometries(geometries)` makes one geometry of several of a kind.
- `moveGeometry`, `rotateGeometry` (counter-clockwise), `scaleGeometry`, `mapPositions`, `centreOf`, `boxOfGeometries` and `containsPoint(area, point)`.
- `stretchGeometry(geometry, [fx, fy], about)` grows each way by its own factor, and mirrors with one under 0. `stretchBy(box, handle, to, keepShape?)` gives those factors, and the point that stays, for one of the eight `boxHandles` dragged to a place.
- `rectangleSketch(a, b, through)`, `circleSketch(centre, edge, sides?)` and `ellipseSketch(a, b, sides?)` give the corners for `finishSketch`.
- `findSnap(point, geometries, project, { pixels, kinds })` finds the nearest point, endpoint, vertex, intersection or
  edge in reach on the screen, and prefers a corner to the edge beside it. It returns the exact coordinate, its kind and which geometry it is on.
- Overlays, cuts and sketches leave corners without a height. `withHeights(geometry, sources, otherwise?)` gives each the
  height of the source corner it lies on, the one between the two ends of the edge it lies on, or `otherwise`.
  `setHeight(geometry, z, address?)` sets one corner or all; `hasHeights` and `withoutHeights` tell and take away.

### Map topology

What features share, and edits that keep it shared. Give features by a name each, in one coordinate system, and a
tolerance in its units (ArcGIS starts with 0.001 m). Each edit returns only the features it changed, keeps heights, and
throws an `Error` to show where an area would no longer be valid.

- `topologyGraph(shapes, tolerance)` gives `nodes` and `edges`, each with the names of the features that have it. Lines
  that cross or pass a corner within the tolerance have a node there without a vertex of their own.
- `moveShared(shapes, [{ from, to }], tolerance)`, `addShared(shapes, at, tolerance)` and
  `removeShared(shapes, at, tolerance)` move, add and delete a corner in every feature that has it.
- `reshapeShared(shapes, edge.path, sketch, tolerance)` gives an edge a new course in all of them.

### Topology rules

`checkTopology(geometries, rules, tolerance)` checks the 31 rules of a geodatabase topology. A rule is
`{ type, from, to? }`, where `from` and `to` are places in the list of geometries, so one list serves rules between
layers and subtypes. `topologyRules` has each type's name in ArcGIS Pro and the dimensions it is for. An error has the
rule's place in the list, a geometry of its own (a polygon, line or point, as ArcGIS makes it) and the features `from`
and `to`. Rule -1 is Must Be Larger Than Cluster Tolerance, which is always checked. The geometries are not moved,
where ArcGIS snaps vertices within the tolerance together. Work in the projected system the data came in: a corner on
the middle of a neighbour's long edge is no longer on it after a change of projection.

`fixesFor(type, error)` lists ArcGIS Pro's predefined fixes for an error, `asksWhich` and `asksDistance` say what a fix
has to be told, and `fixTopology(fix, { rule, error, from, to, keep, others, distance }, tolerance)` gives the new
shapes, null for a feature that goes, and the features to add.
