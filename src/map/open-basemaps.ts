import type { LayerSpecification, SourceSpecification, StyleSpecification } from 'maplibre-gl'
import { TERRARIUM_TILE_URL } from '../terrain/terrain.js'

export type OpenBasemapId =
  | 'imagery'
  | 'imagery-hybrid'
  | 'streets'
  | 'streets-night'
  | 'topographic'
  | 'terrain'
  | 'light-gray'
  | 'dark-gray'

/** The layers under the data, and the place names (with borders and roads over imagery) above it. */
export type OpenBasemapPart = 'base' | 'reference'

export interface OpenBasemapCredit {
  text: string
  url: string
}

export interface OpenBasemap {
  id: OpenBasemapId
  name: string
  about: string
  /** The basemap's layers from the top down, by the name to list them under. */
  parts: Partial<Record<OpenBasemapPart, string>>
  /** Has to be on show wherever the basemap is, on screen, in a picture and on paper. */
  credits: OpenBasemapCredit[]
}

const osm: OpenBasemapCredit[] = [
  { text: 'OpenFreeMap', url: 'https://openfreemap.org/' },
  { text: '© OpenMapTiles', url: 'https://openmaptiles.org/' },
  { text: 'Data from OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' },
]
const sentinel: OpenBasemapCredit[] = [
  {
    text: 'EOxCloudless by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016)',
    url: 'https://cloudless.eox.at',
  },
  { text: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
]
const elevation: OpenBasemapCredit = {
  text: 'Terrain tiles: Mapzen and others',
  url: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
}

/**
 * World basemaps from open services that ask for no key and allow use in any application, with
 * credit: OpenFreeMap (OpenStreetMap), the 2016 Sentinel-2 mosaic of EOX (CC BY 4.0; that
 * of 2017 has only Europe, and later years are for non-commercial use only) and the terrain tiles in AWS Open Data.
 */
export const OPEN_BASEMAPS: readonly OpenBasemap[] = [
  {
    id: 'imagery',
    name: 'Satellite Imagery',
    about: 'Satellite pictures of the world without clouds, taken in 2016 with 10 metre pixels.',
    parts: { base: 'Satellite Imagery' },
    credits: sentinel,
  },
  {
    id: 'imagery-hybrid',
    name: 'Satellite Imagery Hybrid',
    about: 'Satellite pictures with roads, borders and place names.',
    parts: { reference: 'Hybrid Reference', base: 'Satellite Imagery' },
    credits: [...sentinel, ...osm],
  },
  {
    id: 'streets',
    name: 'Streets',
    about: 'Roads, buildings, land cover and places.',
    parts: { base: 'Streets' },
    credits: osm,
  },
  {
    id: 'streets-night',
    name: 'Streets (Night)',
    about: 'Roads and places in dark blue.',
    parts: { base: 'Streets (Night)' },
    credits: osm,
  },
  {
    id: 'topographic',
    name: 'Topographic',
    about: 'Roads, land cover and places on shaded relief.',
    parts: { base: 'Topographic' },
    credits: [...osm, elevation],
  },
  {
    id: 'terrain',
    name: 'Terrain with Labels',
    about: 'Shaded relief with water, borders and place names.',
    parts: { reference: 'Terrain Reference', base: 'Terrain' },
    credits: [...osm, elevation],
  },
  {
    id: 'light-gray',
    name: 'Light Gray',
    about: 'A quiet light background for your own data.',
    parts: { reference: 'Light Gray Reference', base: 'Light Gray Base' },
    credits: osm,
  },
  {
    id: 'dark-gray',
    name: 'Dark Gray',
    about: 'A quiet dark background for your own data.',
    parts: { reference: 'Dark Gray Reference', base: 'Dark Gray Base' },
    credits: osm,
  },
]

export const openBasemap = (id: string): OpenBasemap | undefined => OPEN_BASEMAPS.find((b) => b.id === id)

/** In this order: the first whose words are in the name. */
const nearest: [RegExp, OpenBasemapId][] = [
  [/hybrid|imagery.*(label|reference|road|transport)|satellite.*label/, 'imagery-hybrid'],
  [/imagery|satellite|clarity|orthophoto|firefly|aerial/, 'imagery'],
  [/dark.?gr[ae]y|dark.?canvas|human geography.*dark|nova|blueprint|carto.*dark/, 'dark-gray'],
  [/light.?gr[ae]y|gr[ae]y canvas|canvas|human geography|newspaper|outline|positron/, 'light-gray'],
  [/night/, 'streets-night'],
  [/topo|usa_?topo|national geographic|natgeo|outdoor/, 'topographic'],
  [/terrain|hillshade|relief|physical|elevation|ocean/, 'terrain'],
  [
    /street|navigation|open ?street ?map|osm|transport|road|community|charted|mid-century|colou?red pencil|modern antique/,
    'streets',
  ],
]

/**
 * The open basemap that looks most like one of ArcGIS Pro's, by its name or that of a service or
 * layer ("Topographic", "World_Imagery", "World Light Gray Reference"). Null where the name is not
 * that of a basemap; `None` is one of those.
 */
export function nearestOpenBasemap(proName: string): OpenBasemapId | null {
  const name = proName
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')
    .trim()
  return nearest.find(([words]) => words.test(name))?.[1] ?? null
}

const HOST = 'https://tiles.openfreemap.org'
/** Noto Sans Regular, Bold and Italic for every script. */
export const OPEN_BASEMAP_GLYPHS = HOST + '/fonts/{fontstack}/{range}.pbf'
const styleOf: Partial<Record<OpenBasemapId, string>> = {
  'imagery-hybrid': 'liberty',
  streets: 'liberty',
  'streets-night': 'fiord',
  topographic: 'liberty',
  terrain: 'positron',
  'light-gray': 'positron',
  'dark-gray': 'dark',
}
/** Where a basemap's style is, for one that has one. */
export const openBasemapStyleUrl = (id: OpenBasemapId) => (styleOf[id] ? `${HOST}/styles/${styleOf[id]}` : null)

export interface OpenBasemapLayers {
  sources: Record<string, SourceSpecification>
  base: LayerSpecification[]
  reference: LayerSpecification[]
  /** Images the layers ask for by `<prefix>:<name>`. */
  sprite?: { id: string; url: string }
}

type Loose = LayerSpecification & {
  source?: string
  'source-layer'?: string
  layout?: Record<string, unknown>
  paint?: Record<string, unknown>
}

/** An image name of a style, or an expression that gives one, as the name in a sprite of its own. */
function inSprite(id: string, value: unknown): unknown {
  if (typeof value === 'string') return value && `${id}:${value}`
  if (!Array.isArray(value)) return value
  const [kind, ...rest] = value as [string, ...unknown[]]
  const at = (outputs: (index: number) => boolean) => [
    kind,
    ...rest.map((part, i) => (outputs(i) ? inSprite(id, part) : part)),
  ]
  // The result of each branch: `zoom` has to stay at the outside, so the name goes in them.
  if (kind === 'step') return at((i) => i % 2 === 1)
  if (kind === 'match') return at((i) => i > 0 && (i % 2 === 0 || i === rest.length - 1))
  if (kind === 'case') return at((i) => i % 2 === 1 || i === rest.length - 1)
  return ['concat', id + ':', value]
}

const imagery: SourceSpecification = {
  type: 'raster',
  tiles: ['https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg'],
  tileSize: 256,
  maxzoom: 14,
}
const dem: SourceSpecification = {
  type: 'raster-dem',
  tiles: [TERRARIUM_TILE_URL],
  encoding: 'terrarium',
  tileSize: 256,
  maxzoom: 14,
}
const hillshade = (paint: Record<string, unknown>) =>
  ({ id: 'hillshade', type: 'hillshade', source: 'elevation', paint }) as unknown as Loose

/** The layers that make a basemap from its OpenFreeMap style. Every id begins with `prefix`. */
export function openBasemapLayers(
  id: OpenBasemapId,
  style: StyleSpecification | null,
  prefix: string,
): OpenBasemapLayers {
  const all = (style?.layers ?? []) as Loose[]
  // Buildings with walls are for a tilted view; seen from above they hide the streets behind them.
  const flat = all.filter((l) => l.type !== 'fill-extrusion')
  const ground = flat.filter((l) => l.type !== 'symbol')
  const labels = flat.filter((l) => l.type === 'symbol')
  const sources: Record<string, SourceSpecification> = {}
  let base: Loose[]
  let reference: Loose[] = []
  if (id === 'imagery' || id === 'imagery-hybrid') {
    sources.imagery = imagery
    base = [{ id: 'imagery', type: 'raster', source: 'imagery' } as unknown as Loose]
    if (id === 'imagery-hybrid')
      reference = [...ground.filter(overImagery).map(faint), ...labels.filter(isPlace).map(light)]
  } else if (id === 'topographic') {
    sources.elevation = dem
    const water = flat.findIndex((l) => l['source-layer'] === 'waterway' || l['source-layer'] === 'water')
    const shade = hillshade({
      'hillshade-exaggeration': 0.45,
      'hillshade-shadow-color': '#5b5340',
      'hillshade-highlight-color': '#ffffff',
      'hillshade-accent-color': '#8a7f66',
    })
    base = [...flat.slice(0, water), shade, ...flat.slice(water)].map((l) =>
      l['source-layer'] === 'water' ? blue(l) : l,
    )
  } else if (id === 'terrain') {
    sources.elevation = dem
    const shade = hillshade({
      'hillshade-exaggeration': 0.6,
      'hillshade-shadow-color': '#4f5a55',
      'hillshade-highlight-color': '#fffdf5',
      'hillshade-accent-color': '#7d8a80',
    })
    base = [
      { id: 'background', type: 'background', paint: { 'background-color': '#ebe8dc' } } as Loose,
      shade,
      ...ground.filter((l) => ['water', 'waterway'].includes(l['source-layer'] ?? '')).map(blue),
    ]
    reference = [...ground.filter((l) => l['source-layer'] === 'boundary'), ...labels.filter(isPlace)]
  } else if (id === 'light-gray' || id === 'dark-gray') {
    const tone = id === 'dark-gray' ? charcoal : (l: Loose) => l
    base = ground.map(tone)
    reference = labels.map(tone)
  } else {
    base = flat
  }
  const sprite = typeof style?.sprite === 'string' ? { id: prefix, url: style.sprite } : undefined
  const named = (layer: Loose): LayerSpecification => {
    const next = { ...layer, id: `${prefix}-${layer.id}` } as Loose
    if (layer.source) {
      next.source = `${prefix}-${layer.source}`
      if (style?.sources[layer.source]) sources[layer.source] = style.sources[layer.source]
    }
    const images = (group: 'layout' | 'paint') => {
      const from = layer[group] as Record<string, unknown> | undefined
      if (!from) return
      const entries = Object.entries(from).map(([key, value]) => [
        key,
        /-(image|pattern)$/.test(key) ? inSprite(prefix, value) : value,
      ])
      Object.assign(next, { [group]: Object.fromEntries(entries) })
    }
    images('layout')
    images('paint')
    return next
  }
  const drawn = { base: base.map(named), reference: reference.map(named) }
  return {
    ...drawn,
    sources: Object.fromEntries(Object.entries(sources).map(([name, source]) => [`${prefix}-${name}`, source])),
    ...(sprite ? { sprite } : {}),
  }
}

const isPlace = (l: Loose) =>
  ['place', 'water_name', 'transportation_name', 'aerodrome_label'].includes(l['source-layer'] ?? '')
/** Roads without their casings, and borders. */
const overImagery = (l: Loose) =>
  l.type === 'line' &&
  (l['source-layer'] === 'boundary' ||
    (l['source-layer'] === 'transportation' &&
      /motorway|trunk|primary|secondary|minor|street/.test(l.id) &&
      !/casing|tunnel/.test(l.id)))
const faint = (l: Loose) =>
  ({
    ...l,
    paint: {
      ...l.paint,
      'line-color': l['source-layer'] === 'boundary' ? '#ffffff' : '#ffe9a8',
      'line-opacity': l['source-layer'] === 'boundary' ? 0.8 : 0.45,
    },
  }) as Loose
const light = (l: Loose) =>
  ({
    ...l,
    paint: {
      ...l.paint,
      'text-color': '#ffffff',
      'text-halo-color': 'rgba(0,0,0,0.75)',
      'text-halo-width': 1.4,
      'text-halo-blur': 0.5,
    },
  }) as Loose
const blue = (l: Loose) =>
  ({ ...l, paint: { ...l.paint, [l.type === 'line' ? 'line-color' : 'fill-color']: '#a9cbd9' } }) as Loose

/** The dark style is close to black, with names too faint to read: these are the greys of a dark canvas. */
const charcoal = (l: Loose) => {
  const layer = l['source-layer'] ?? ''
  const line = /casing|dashline/.test(l.id) ? '#26282a' : '#484b4f'
  const color =
    l.type === 'background'
      ? { 'background-color': '#2d2f31' }
      : l.type === 'symbol'
        ? { 'text-color': '#c6c9cc', 'text-halo-color': '#1f2123', 'text-halo-width': 1.2 }
        : l.type === 'line'
          ? { 'line-color': layer === 'boundary' ? '#75797d' : layer === 'waterway' ? '#1f2123' : line }
          : l.type === 'fill' && {
              'fill-color': layer === 'water' ? '#1f2123' : layer === 'building' ? '#37393c' : '#323437',
            }
  return { ...l, paint: { ...l.paint, ...color } } as Loose
}

const styles = new Map<string, Promise<StyleSpecification>>()
/** A basemap's layers, with its style fetched once for the page. A style that failed is asked for again next time. */
export async function loadOpenBasemap(
  id: OpenBasemapId,
  prefix: string,
  get: typeof fetch = (...args) => fetch(...args),
): Promise<OpenBasemapLayers> {
  const url = openBasemapStyleUrl(id)
  if (!url) return openBasemapLayers(id, null, prefix)
  let style = styles.get(url)
  if (!style) {
    style = get(url).then((response) => {
      if (!response.ok) throw new Error(`The basemap answered ${response.status}.`)
      return response.json() as Promise<StyleSpecification>
    })
    styles.set(url, style)
    style.catch(() => styles.delete(url))
  }
  return openBasemapLayers(id, await style, prefix)
}
