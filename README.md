# Geographic toolkit

`@pgmaps/geo-toolkit` provides geographic calculations, indoor routing,
map workspaces, charts, UI, and interactive stories. This public repository is
its source of truth. [PG Maps](https://github.com/ahzs645/PGMaps) uses the toolkit
through host adapters and a pinned Git submodule. The npm package remains private
until a registry release is configured.

The toolkit uses the [MIT license](LICENSE). Modules adapted from
[OpenIndoorMaps](NOTICE-OpenIndoorMaps.md) retain their Apache 2.0 license.

## Build and use

From the repository root:

```sh
git clone https://github.com/ahzs645/geo-toolkit.git
cd geo-toolkit
npm ci
npm run build
npm run check
npm run pack:check
npm run example
```

`npm test` runs the independent package tests. Building requires TypeScript and
Tailwind, without PG Maps data,
Vite plugins, a router, scraper submodules, or the PG Maps application.
The output includes ESM, declarations, CSS, native validators and the loader worker.

For development, run `npm run watch` in a second terminal alongside the
host or example dev server. Changes rebuild compiled exports automatically;
failed builds retain the last working output, and successful builds remove
obsolete exports. `npm run watch:check` verifies this recovery path.

```tsx
import { Map, MapFillLayer } from '@pgmaps/geo-toolkit/map'
import { MapSectionLayout, WorkspaceProvider } from '@pgmaps/geo-toolkit/workspace'
import { MapSidebarShell } from '@pgmaps/geo-toolkit/ui'
import '@pgmaps/geo-toolkit/styles.css'

export function EmbeddedMap({ features }) {
  return (
    <div style={{ height: 520 }}>
      <WorkspaceProvider theme="light">
        <MapSectionLayout sidebar={<MapSidebarShell title="Places">Your controls</MapSidebarShell>}>
          <Map center={[0, 0]} zoom={2} theme="light">
            <MapFillLayer data={features} fillColor="#38bdf8" />
          </Map>
        </MapSectionLayout>
      </WorkspaceProvider>
    </div>
  )
}
```

Map tiles remain caller-configurable. `Map` registers MapLibre's right-to-left text plugin
on first use, so Arabic, Hebrew and other RTL basemap labels are joined and
ordered correctly; set `rtlTextPlugin` to a self-hosted URL or `false` (see
API.md). Import `stories/styles.css` for editorial
presentations. A workspace supplies scoped theme variables and interaction state;
use one provider per independent map experience. Standalone maps create a private
provider automatically. Host a persistent map above the views that share it.

## Entry points

| Entry                   | Responsibility                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/calculations` | Generic scoring, local polygon geometry, nearest points and polygons, field matching, drawing measurements and timeline changes |
| `/planning` | Site geometry, building metrics, floor uses, timelines, networks, section cuts, sightlines, sunlight and street cross-sections |
| `/index-lab`            | Live Index Lab normalization, weighting, coverage and spatial/derived metric recipes                                                                                                       |
| `/index-lab/react`      | Configurable metric library, weight controls, ranked results and isolated state/controller                                                                                                 |
| `/scales`               | Palette sampling, classification, continuous RGB buffers and exact serializable legend definitions                                                                                                         |
| `/visualizations`       | Donut SVG generation independent of a map                                                                                                                                                  |
| `/visualizations/react` | Linked timelines, range bands, scatter plots, chart panels and WebGL 2 point, voxel and column scenes                                                                                                                              |
| `/grids`                | Source-pixel decoding, terrain displays, elevation profiles, drainage, terrain position, storage, grid classification, sparse 2D or 3D point aggregation and optional deck.gl grid rendering                                                                                                             |
| `/map`                  | MapLibre rendering, extrusions, labels, layers, markers, controls, source ownership and camera helpers                                                                                                         |
| `/map/persistent-map`   | Optional persistent canvas/provider integration                                                                                                                                            |
| `/map/map-deck`         | Optional deck.gl integration                                                                                                                                                               |
| `/indoor`               | [Place directories, public walking graphs, floor projection and indoor–outdoor directions](API.md#indoor-maps-and-directions) without rendering peers                                      |
| `/indoor/rendering`     | [Plan and 3D views, camera controls, floor switching, selection and route display](API.md#indoor-maps-and-directions) with the optional Three.js peer                                      |
| `/local-scene`          | [Orthographic 3D and plan views](API.md#local-3d-scenes) of local meshes with the optional Three.js peer                                                                                   |
| `/workspace`            | Responsive layout, scoped events, card stacks and media-query hooks                                                                                                                        |
| `/ui`                   | Sidebars, legends, dialogs, lists, tooltips, tabs, sliders and supporting controls                                                                                                                  |
| `/projects`             | Edit history, serializable scene/layer contracts, validated JSON import/export and injectable repositories/share/export ports                                                                            |
| `/projects/react`       | Scene story rendering through supplied layer, map and host adapters                                                                                                                        |
| `/qgis`                 | [QGIS plugins in the page, unmodified](API.md#running-qgis-plugins), with the application's own map and data behind them                                                                   |
| `/qgis/react`           | The panel, hook and places that add those plugins to a React application                                                                                                                   |
| `/addins`               | [ArcGIS Pro add-ins](API.md#reading-arcgis-pro-add-ins): read their ribbon, menus and panes, and what their commands do from the C# source                                                 |
| `/arcpy`                | [ArcGIS toolboxes](API.md#reading-and-running-arcgis-toolboxes): read their forms and calls, and run their scripts and models in the page                                                  |
| `/layout`               | Print layouts: page sizes, a legend, scale bar, north arrow and text, drawn alike to SVG and a PDF with real text                                                                          |
| `/poster`               | Print, wallpaper and social size presets, poster frames and titles painted on a canvas, and an exploded map-layer stack (stack, cascade, unfold) shared by CSS previews and canvas exports |
| `/export`               | CSV with spreadsheet-formula guarding, KML, 2D DXF, Wavefront OBJ, print sheets and browser downloads                                                                                                            |
| `/format`               | Pinned-locale number, unit, currency, date, size and area formatters                                                                                                                       |
| `/stories`              | Complete native editorial presentation through supplied map/comparison adapters, reusable components and diagrams                                                                          |

Fine-grained subpaths also support application compatibility imports. These are
provisional; prefer documented entry points in new consumers. Install the optional
React, MapLibre or deck.gl peers when using the corresponding modules.
See [API.md](API.md) for the supported surface, examples, styling and dependency
boundaries, and [RELEASING.md](RELEASING.md) for versioning and release checks.

The [planning example](examples/toolkit-consumer/src/PlanningExperience.tsx)
uses the public API to edit a building, select neighbouring footprints and
compare a flat plan with an extruded view. Run `npm run example` and open
`/planning`. See [Site planning](API.md#site-planning) for the calculations.

## Semantics

Calculation normalization and display classification are separate. A resolved
scale and its `createScaleLegend` definition share exact breaks and missing-value
semantics; `ScaleLegend` renders their actual numeric intervals. Zero is valid.
Published source categories and thresholds remain supplied by the host.
Grid types retain original RGBA evidence, uncertain classifications and no-data
cells. Larger display cells do not add measured source detail.

The Index Lab adapter preserves its existing tie, coverage and method behavior;
the generic record scorer is a separate API. They are not silently substituted
for each other. Domain methods and source-specific catalogs remain host-owned.

For [3D scenes](API.md#point-grids-and-interactive-3d-scenes), supply XYZ
coordinates in local metres. A point grid keeps the original point-to-cell
assignments, so the host can follow the same sample between views. The
[continuous scale](API.md#continuous-color-and-packed-rgb) provides packed RGB
bytes and a CSS gradient for the same display range.

## Current extraction boundary

PG Maps still owns datasets, specialized formulas, full application navigation,
project catalog normalization, source adapters, storage keys and report formats.
The reusable Index Lab UI receives metric definitions and a compute callback;
its engine does not choose a domain's scoring policy. Editorial and scene
renderers receive map/data adapters instead of fetching PG sources. Memory and
Web Storage repositories implement the generic persistence contract; a host can
supply remote storage, sharing and export transports. Full source-specific
explorer orchestration and a visual project authoring editor remain outside this
package. Raster block transport and router URL integration stay host-owned.

Embedded workspaces use their container width and container placement by default.
The mobile breakpoint is configurable. PG Maps adapters explicitly retain
viewport responsiveness/placement and the legacy navbar/window-event bridge.
Responsive utility styles use CSS `@scope` so nested workspaces remain independent;
use a modern browser with `@scope` support. See API.md for responsive options.

## Development and integration

The package source and tests are at the repository root. The standalone Vite
consumer lives in `examples/toolkit-consumer`. Run `npm run example` and open
`/projects/flight-paths` for the interactive globe, `/charts` for the chart toolkit or `/scene` for synthetic terrain. CI checks source boundaries, unit tests, builds, watch recovery,
browser interactions and a packed consumer outside this repository.

The toolkit's original package history was extracted from PG Maps, preserving
commit authorship. PG Maps pins a commit of this repository at
`packages/geo-toolkit`; commit and push toolkit changes here before updating
that pointer. Its application compatibility tests remain in PG Maps.

To use compiled exports in another app before npm publication, run `npm pack`
and install the resulting tarball in the app. Registry publishing is not enabled.
See [RELEASING.md](RELEASING.md) for the verification and versioning policy.

### GraphKit source

Use `git submodule update --init --recursive` after cloning or changing
branches. The toolkit pins GraphKit at `src/graph-kit`. TypeScript follows the
imported plotting modules and emits them with the toolkit. The packed consumer
needs no Git checkout or application imports. Run the independent and packed
consumer checks after changing the pin.
