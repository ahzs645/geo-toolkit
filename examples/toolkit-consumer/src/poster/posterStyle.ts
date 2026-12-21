/**
 * The poster's MapLibre style. Real cities read OpenFreeMap's OpenStreetMap vector tiles (no key);
 * Willow Bay reads local GeoJSON with the same layer and class names. Every style layer's id
 * starts with its slice, so one slice can be rendered alone for the 6-layer deconstruction.
 */
import type {
  DataDrivenPropertyValueSpecification,
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from 'maplibre-gl'
import type { PosterTheme } from './themes'
import { willowBayFeatures } from './willowBay'

export type PosterDataSource = 'openfreemap' | 'willow-bay'

export interface PosterSlice {
  id: 'topography' | 'hydrology' | 'green' | 'zones' | 'buildings' | 'mobility'
  index: string
  title: string
  summary: string
}

/** Bottom to top. */
export const POSTER_SLICES: readonly PosterSlice[] = [
  { id: 'topography', index: '01', title: 'Topography', summary: 'Land and relief' },
  { id: 'hydrology', index: '02', title: 'Hydrology', summary: 'Coast, rivers and lakes' },
  { id: 'green', index: '03', title: 'Green canopy', summary: 'Parks, woods and meadows' },
  { id: 'zones', index: '04', title: 'Urban zones', summary: 'Commerce, industry, campuses, airports' },
  { id: 'buildings', index: '05', title: 'Building mass', summary: 'Footprints graded by height' },
  { id: 'mobility', index: '06', title: 'Streets & rail', summary: 'Road hierarchy, rail and runways' },
]

export interface PosterStyleOptions {
  source: PosterDataSource
  theme: PosterTheme
  placeLabels: boolean
  roadLabels: boolean
  relief: boolean
  /** Points of interest: shops, sights, stations (real cities only). */
  poiLabels?: boolean
  /** Buildings raised by their height; seen when the map is tilted. */
  buildings3d?: boolean
}

const OPENFREEMAP = 'https://tiles.openfreemap.org/planet'
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

const classIn = (...classes: string[]): ExpressionSpecification => ['match', ['get', 'class'], classes, true, false]

function widths(stops: [number, number][], scale = 1): DataDrivenPropertyValueSpecification<number> {
  return ['interpolate', ['exponential', 1.6], ['zoom'], ...stops.flatMap(([zoom, width]) => [zoom, width * scale])]
}

/** Whether a style layer belongs to the slice (the land background belongs to topography). */
export function layerInSlice(layer: LayerSpecification, slice: PosterSlice['id']) {
  return layer.id.startsWith(`${slice}:`)
}

/** The style with only one slice's layers, on a transparent background above the bottom slice. */
export function sliceStyle(style: StyleSpecification, slice: PosterSlice['id']): StyleSpecification {
  return { ...style, layers: style.layers.filter((layer) => layerInSlice(layer, slice)) }
}

export function buildPosterStyle(options: PosterStyleOptions): StyleSpecification {
  const { theme, source } = options
  const real = source === 'openfreemap'
  const from = (layer: string, filter?: ExpressionSpecification) =>
    real
      ? { source: 'omt', 'source-layer': layer, ...(filter ? { filter: filter as FilterSpecification } : {}) }
      : {
          source: 'city',
          filter: (filter
            ? ['all', ['==', ['get', 'layer'], layer], filter]
            : ['==', ['get', 'layer'], layer]) as FilterSpecification,
        }
  const sources: Record<string, SourceSpecification> = real
    ? {
        omt: {
          type: 'vector',
          url: OPENFREEMAP,
          attribution:
            '<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
        },
      }
    : { city: { type: 'geojson', data: willowBayFeatures(), attribution: 'Willow Bay is fictional' } }
  if (real && options.relief)
    sources.dem = {
      type: 'raster-dem',
      tiles: [TERRARIUM],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 13,
      attribution: 'Terrain: Mapzen, AWS Open Data',
    }

  const layers: LayerSpecification[] = [
    { id: 'topography:land', type: 'background', paint: { 'background-color': theme.land } },
  ]
  if (real && options.relief)
    layers.push({
      id: 'topography:hillshade',
      type: 'hillshade',
      source: 'dem',
      paint: {
        'hillshade-shadow-color': theme.relief,
        'hillshade-highlight-color': theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.35)',
        'hillshade-accent-color': theme.relief,
        'hillshade-exaggeration': 0.35,
      },
    })
  if (!real)
    layers.push({
      id: 'topography:contours',
      type: 'line',
      ...from('contour'),
      paint: {
        'line-color': theme.relief,
        'line-opacity': ['match', ['get', 'class'], 'major', 0.85, 0.5],
        'line-width': ['match', ['get', 'class'], 'major', 1.1, 0.6],
      },
    } as LayerSpecification)

  layers.push(
    {
      id: 'zones:residential',
      type: 'fill',
      ...from('landuse', classIn('residential', 'suburb', 'neighbourhood')),
      paint: { 'fill-color': theme.residential },
    } as LayerSpecification,
    {
      id: 'green:wood',
      type: 'fill',
      ...from('landcover', classIn('wood', 'forest')),
      paint: { 'fill-color': theme.wood },
    } as LayerSpecification,
    {
      id: 'green:grass',
      type: 'fill',
      ...from('landcover', classIn('grass', 'wetland', 'farmland')),
      paint: { 'fill-color': theme.grass },
    } as LayerSpecification,
    { id: 'green:park', type: 'fill', ...from('park'), paint: { 'fill-color': theme.park } } as LayerSpecification,
    {
      id: 'green:cemetery',
      type: 'fill',
      ...from('landuse', classIn('cemetery', 'pitch', 'playground', 'garden')),
      paint: { 'fill-color': theme.park },
    } as LayerSpecification,
    {
      id: 'zones:commercial',
      type: 'fill',
      ...from('landuse', classIn('commercial', 'retail')),
      paint: { 'fill-color': theme.commercial },
    } as LayerSpecification,
    {
      id: 'zones:industrial',
      type: 'fill',
      ...from('landuse', classIn('industrial', 'railway', 'quarry', 'military')),
      paint: { 'fill-color': theme.industrial },
    } as LayerSpecification,
    {
      id: 'zones:civic',
      type: 'fill',
      ...from('landuse', classIn('school', 'university', 'college', 'hospital', 'stadium')),
      paint: { 'fill-color': theme.civic },
    } as LayerSpecification,
    {
      id: 'zones:airport',
      type: 'fill',
      ...from('aeroway', ['==', ['geometry-type'], 'Polygon']),
      paint: { 'fill-color': theme.industrial },
    } as LayerSpecification,
    {
      id: 'hydrology:water',
      type: 'fill',
      ...from('water'),
      paint: { 'fill-color': theme.water },
    } as LayerSpecification,
    {
      id: 'hydrology:waterways',
      type: 'line',
      ...from('waterway'),
      paint: {
        'line-color': theme.waterway,
        'line-width': widths([
          [10, 0.6],
          [16, 3],
        ]),
      },
    } as LayerSpecification,
    {
      id: 'buildings:footprints',
      type: 'fill',
      ...from('building'),
      paint: {
        'fill-color': [
          'interpolate',
          ['linear'],
          ['coalesce', ['get', 'render_height'], 8],
          0,
          theme.buildingLow,
          90,
          theme.buildingHigh,
        ],
      },
    } as LayerSpecification,
    ...(options.buildings3d
      ? [
          {
            id: 'buildings:extrusion',
            type: 'fill-extrusion',
            ...from('building'),
            minzoom: 13,
            paint: {
              'fill-extrusion-color': [
                'interpolate',
                ['linear'],
                ['coalesce', ['get', 'render_height'], 8],
                0,
                theme.buildingLow,
                90,
                theme.buildingHigh,
              ],
              'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-opacity': 0.92,
            },
          } as LayerSpecification,
        ]
      : []),
    {
      id: 'mobility:runways',
      type: 'line',
      ...from('aeroway', classIn('runway', 'taxiway')),
      paint: {
        'line-color': theme.roadMajor,
        'line-width': widths([
          [10, 1.2],
          [16, 14],
        ]),
      },
    } as LayerSpecification,
    {
      id: 'mobility:minor',
      type: 'line',
      ...from('transportation', classIn('minor', 'service', 'tertiary', 'track')),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': theme.roadMinor,
        'line-width': widths([
          [11, 0.25],
          [13, 0.6],
          [16, 2.4],
          [18, 7],
        ]),
      },
    } as LayerSpecification,
    {
      id: 'mobility:major',
      type: 'line',
      ...from('transportation', classIn('secondary', 'primary', 'trunk')),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': theme.roadMajor,
        'line-width': widths([
          [9, 0.4],
          [12, 1.1],
          [16, 5],
          [18, 12],
        ]),
      },
    } as LayerSpecification,
    {
      id: 'mobility:motorway',
      type: 'line',
      ...from('transportation', classIn('motorway')),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': theme.roadMotorway,
        'line-width': widths([
          [8, 0.6],
          [12, 1.6],
          [16, 6],
          [18, 14],
        ]),
      },
    } as LayerSpecification,
    {
      id: 'mobility:rail',
      type: 'line',
      ...from('transportation', classIn('rail', 'transit')),
      paint: {
        'line-color': theme.rail,
        'line-width': widths([
          [10, 0.6],
          [16, 2.2],
        ]),
        'line-dasharray': [3, 1.5],
      },
    } as LayerSpecification,
  )
  if (real && options.roadLabels)
    layers.push({
      id: 'labels:roads',
      type: 'symbol',
      source: 'omt',
      'source-layer': 'transportation_name',
      minzoom: 13,
      filter: classIn('primary', 'secondary', 'tertiary', 'trunk', 'minor') as FilterSpecification,
      layout: {
        'symbol-placement': 'line',
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-font': ['Noto Sans Regular'],
        'text-size': 10,
      },
      paint: { 'text-color': theme.labelInk, 'text-halo-color': theme.labelHalo, 'text-halo-width': 1.2 },
    })
  if (real && options.placeLabels)
    layers.push({
      id: 'labels:places',
      type: 'symbol',
      source: 'omt',
      'source-layer': 'place',
      filter: classIn('city', 'town', 'suburb', 'quarter', 'neighbourhood') as FilterSpecification,
      layout: {
        'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
        'text-font': ['Noto Sans Regular'],
        'text-size': ['match', ['get', 'class'], 'city', 15, 'town', 13, 11],
        'text-transform': 'uppercase',
        'text-letter-spacing': 0.12,
        'text-max-width': 8,
      },
      paint: { 'text-color': theme.labelInk, 'text-halo-color': theme.labelHalo, 'text-halo-width': 1.4 },
    })
  if (real && options.poiLabels)
    layers.push(
      {
        id: 'labels:poi-dots',
        type: 'circle',
        source: 'omt',
        'source-layer': 'poi',
        minzoom: 13,
        filter: ['<=', ['get', 'rank'], 12] as FilterSpecification,
        paint: {
          'circle-radius': 2.2,
          'circle-color': theme.labelInk,
          'circle-stroke-color': theme.labelHalo,
          'circle-stroke-width': 1,
        },
      },
      {
        id: 'labels:poi',
        type: 'symbol',
        source: 'omt',
        'source-layer': 'poi',
        minzoom: 14,
        filter: ['<=', ['get', 'rank'], 12] as FilterSpecification,
        layout: {
          'text-field': ['coalesce', ['get', 'name:latin'], ['get', 'name']],
          'text-font': ['Noto Sans Regular'],
          'text-size': 9.5,
          'text-anchor': 'top',
          'text-offset': [0, 0.5],
          'text-max-width': 7,
        },
        paint: { 'text-color': theme.labelInk, 'text-halo-color': theme.labelHalo, 'text-halo-width': 1.2 },
      },
    )
  return {
    version: 8,
    name: `Poster · ${theme.label}`,
    ...(real ? { glyphs: GLYPHS } : {}),
    sources,
    layers,
  }
}
