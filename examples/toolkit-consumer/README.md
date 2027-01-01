# Standalone toolkit consumer

This small React website imports only the public `@pgmaps/geo-toolkit` package.
It has no PG Maps source aliases, routes, datasets, theme provider, or data-build
steps. The Willow Bay atlas is fictional. Basemaps use local background
styles so no external map services or credentials are needed.

From the toolkit's root, standalone or as the `packages/geo-toolkit` submodule in PG Maps:

```sh
npm run example         # build the toolkit, then start the example
npm run example:build   # build the toolkit, then type-check and build the example
npm run example:test    # build the toolkit, then run the example's browser tests
```

The scripts run the example by path (`npm --prefix examples/toolkit-consumer run …`), not as an npm
workspace. Inside PG Maps, npm treats PG Maps as the workspace root, so `--workspace @pgmaps/toolkit-consumer`
finds nothing there; by path, the example resolves its packages from whichever root installed them.

The example exercises the reusable Index Lab controller, metric library, weight
editors, method controls and results with an injected local catalog and comparison
universe. Its 0–100 results are normalized to 0–1 for the shared map scale and
legend. It also renders a lossless classified source grid (including missing and
uncertain cells), reusable donuts, map donut markers, category diagrams and
carousel slots. Map workspaces own their mobile feature cards, respond to their
container widths and support theme changes without replacing their map canvases.

Visit `/planning` to resize a fictional building on a 60 × 40 m parcel. Switch
between the flat plan and the 3D map, then adjust the width and floor count.
The example uses `/planning` to generate local footprints and calculate site
measures. The map draws the same features with `MapFillLayer` and
`MapExtrusionLayer`. Surrounding buildings provide context and do not enter
the parcel totals.

The scene-project example uses `SceneStoryRenderer` with a host-owned inline-data
map adapter. Its repository and JSON export transport are injected; switch
between the provided memory and browser-storage adapters to save/load a title,
download the project JSON or import it again. The host validates its own schema
through the shared codec interface. The separate native editorial document uses
`EditorialDocumentRenderer`'s complete default shell with chapters and narrative
actions for category selection, map-view changes and chapter navigation. Its
declared GeoJSON source is provided at `public/example/habitat-grid.geojson`.

The browser tests verify actual MapLibre layer/source state, live score updates,
search preserving the normalization universe, container resizing, theme changes,
mobile card isolation, scene navigation, storage persistence, JSON round trips,
and the editorial renderer's default shell. Build the toolkit before running
them. In an environment with system Chromium, set
`PGMAPS_PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/chromium` when running browser tests.

This example belongs to the toolkit repository and links its root package.
The packed-consumer check replaces that link with a tarball and builds outside
this repository. No source imports need to change.


## Linked 3D terrain at `/scene`

[SceneExperience.tsx](src/SceneExperience.tsx) generates 16,896 samples at
half-metre spacing in local XYZ coordinates. Open `/scene` in a WebGL 2 browser
or follow the **Explore Willow Ridge** link on the atlas home page.

1. Choose **Top view** and press Enter on the focused canvas to inspect the
   centre sample. **Inspect summit** selects the highest point directly.
2. Switch to **1 m voxels**. The inspector shows the count and mean height of
   the samples in that cube. **Columns** groups all heights over each 1 m²
   square and draws a column from zero up to their mean. Both use
   `aggregatePointGrid` and the same controlled camera.
3. Return to **Points** to see the original pick. Picking a new cube or column
   selects its first contributing sample via `firstIndices`. Moving from a
   point to its containing cell uses `assignments`.
4. Move either slider thumb with the arrow keys. Its name comes from
   `Slider.thumbLabels`. The initial range rounds `numericDomain` out to whole
   metres. `resolveContinuousScale` updates the RGB buffer and gradient together.
   Heights outside the range retain the endpoint colors and stay in the counts.
5. In **Points**, choose **Perspective** for a 60° field of view. Voxels and
   columns use an orthographic camera. Returning to **Points** restores the
   perspective setting.
6. Toggle **Eye-dome lighting** to see depth edges. **Save PNG** captures the
   scene and current selection. The toolbar and HTML inspector stay outside
   the image.

Run the [focused browser checks](tests/scene.spec.ts) after building the toolkit.

```sh
npm --prefix examples/toolkit-consumer run test:browser -- tests/scene.spec.ts
```

## Flight paths

Open `/projects/flight-paths` or follow the link on the atlas home page.
Pick a departure airport, isolate a destination and drag the globe. Use
the slider or Globe and Map buttons to unfold it. Open the sliders icon
next to the title to adjust line animation, marker style, labels and lighting.
The routes are illustrative. Distances use `haversineKm` and approximate airport
coordinates. No live schedules, map tiles or external credentials are needed.


## City poster studio

Open `/projects/city-poster` or follow the link on the atlas home page. Frame a
city, pick one of eleven themes, set the title, subtitle and coordinates, a
layout (full bleed with nine title positions, gallery mat, minimal fade or fine
art) and a frame preview, then export a PNG at an exact print, wallpaper or
social size. Phone wallpapers show the lock screen's clock area. The **6 layers**
view pulls the same map apart into topography, hydrology, green canopy, urban
zones, building mass and streets & rail, as a 3D stack, a cascade or unfolded
side by side; drag to turn and tilt, scroll to zoom, switch layers off and
export the stack as a poster.

Willow Bay is generated in the browser and needs no network. The real cities
read OpenStreetMap vector tiles from [OpenFreeMap](https://openfreemap.org) (no
key) and relief from the public Terrarium elevation tiles; their exports carry
an OpenStreetMap credit. Street detail draws the map at one or two zoom levels
more in a larger box scaled down, so city-wide views keep their minor streets.
Exports use `renderMapCanvas` from `/map` and `paintPoster` and
`paintLayerStack` from `/poster`; the preview paints the same sheet over a live
map, so what is exported is what is framed. Start the URL with
`?city=vancouver&theme=noir-gold&size=a3` to open a given city, theme and size.

More on the poster:

- **Any city.** Search for a place by name ([Photon](https://photon.komoot.io),
  no key), and switch place, road and point-of-interest labels on or off;
  *Clean wall art* hides them all. Tilt and turn the map, and raise 3D
  buildings (the map data has them from street level, so switching them on
  zooms in).
- **Pins and journeys.** Drop a pin (pin, heart, star, dot or ring, with a label
  and colour) at the map's centre or where you are. Import a GPX, TCX or FIT
  file from a watch or app (read in the browser with `parseTrackFile` from
  `/calculations`; nothing is uploaded), plan a route between two places on
  foot, by bike or by car (the FOSSGIS OSRM servers), or record one with the
  phone's GPS. Activities are kept on the device (IndexedDB); up to four show
  at once, solid, glowing, dashed or dotted. Replay one along its own time and
  export the replay as a WebM or MP4 clip (poster, square or story shape).
- **Sun, moon and weather.** Sunrise, sunset, golden and blue hour and the
  moon's phase for the city's date and time zone (`solarEvents`, `moonPhase`);
  tint the poster with the sun's light at that time and add clouds, rain, snow
  or fog, or the weather the season usually brings.
- **Holiday card.** A layout with a greeting, an ornament and a rounded map
  window; *Roll a surprise city* picks one of sixteen cities.
- **Packs and sharing.** The HD pack ZIP holds a 4096 px master and six social
  and wallpaper sizes; in the 6 layers view the ZIP holds each layer as its own
  PNG plus two composition posters (`zipBlob` from `/export`). *Share link*
  puts the whole design in the URL (`?s=`); *Save to My maps* keeps it in this
  browser with a thumbnail.

Not recreated: accounts and payments, cloud sync, live race tracking, the city
guides, QR share cards and animated GIFs.

## QGIS plugins

Open `/plugins`. The page shares two roads with QGIS plugins and shows the toolkit's panel for adding, starting and
stopping them. It has no plugin or Python code of its own: `src/PluginExperience.tsx` is all an application needs. Python
is fetched from Pyodide's public server when the first plugin starts; the browser test answers those requests from
the `pyodide` package, and brings a small plugin written for it.
