import { useEffect, useMemo, useRef } from 'react'
import * as MapLibreGLRuntime from 'maplibre-gl'
import { decodeTerrariumTile } from '../../terrain/demLoader.js'
import {
  drawSurfaceTile,
  enlargeSurfaceTile,
  surfaceTileRgba,
  surfaceTouches,
  surfaceZoom,
} from '../../terrain/surface.js'
import type { SurfaceGrid } from '../../terrain/surface.js'
import { TERRARIUM_TILE_URL } from '../../terrain/terrain.js'
import { createTerrainTileCache } from '../../terrain/terrainTileCache.js'
import { useMap } from '../map-context.js'
import { registerMapLayerOrder } from '../map-layer-order.js'
import { MapTerrain } from './terrain.js'

const PROTOCOL = 'ground-surface'
const SIZE = 256
/** The closest zoom of the world's tiles. */
const WORLD_ZOOM = 14

type Tile = { z: number; x: number; y: number }
export type GroundSurfaceStatus = 'ready' | 'failed'
type Ground = { grids: readonly SurfaceGrid[]; world: boolean; say: (status: GroundSurfaceStatus) => void }

// MapLibre's protocols are global, so the grounds of every map on the page are asked for by their key.
const grounds = new Map<string, Ground>()
const worldTiles = createTerrainTileCache(64)
let next = 0
let registered = false

const worldTile = ({ z, x, y }: Tile, signal: AbortSignal) =>
  worldTiles.get(
    `${z}/${x}/${y}`,
    async (own) => {
      const url = TERRARIUM_TILE_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
      const response = await fetch(url, { signal: own })
      if (!response.ok) throw new Error(`The elevation service answered ${response.status}.`)
      return decodeTerrariumTile(await response.arrayBuffer())
    },
    signal,
  )

/** The ground of a tile: flat where the world's heights cannot be reached, with the grids drawn over it. */
async function heightsOf(ground: Ground, tile: Tile, signal: AbortSignal): Promise<Float32Array> {
  let heights: Float32Array = new Float32Array(SIZE * SIZE)
  if (ground.world) {
    const up = Math.max(0, tile.z - WORLD_ZOOM)
    const from = { z: tile.z - up, x: tile.x >> up, y: tile.y >> up }
    try {
      const world = await worldTile(from, signal)
      heights = up ? enlargeSurfaceTile(world, from, tile, SIZE) : world.slice()
      ground.say('ready')
    } catch (error) {
      if (signal.aborted) throw error
      ground.say('failed')
    }
  }
  drawSurfaceTile(
    heights,
    SIZE,
    tile,
    ground.grids.filter((grid) => surfaceTouches(grid, tile)),
  )
  return heights
}

async function loadTile({ url }: { url: string }, { signal }: AbortController) {
  const [, key, z, x, y] = /^[\w-]+:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(url) ?? []
  const ground = grounds.get(key)
  const heights = ground
    ? await heightsOf(ground, { z: Number(z), x: Number(x), y: Number(y) }, signal)
    : new Float32Array(SIZE * SIZE)
  return { data: await createImageBitmap(new ImageData(surfaceTileRgba(heights), SIZE, SIZE)) }
}

export type MapGroundSurfaceProps = {
  /** Height grids, the first on top. Keep the array while its grids are the same. */
  grids?: readonly SurfaceGrid[]
  /** The world's public elevation tiles where no grid has a height. Off, the ground there is at 0. */
  world?: boolean
  exaggeration?: number
  /** Shades the ground by a light at an azimuth and an altitude in degrees, over the basemap and under the layers. */
  shade?: { azimuth: number; altitude: number } | null
  /** Where the shade stands among the layers with a `layerOrder`. Default -1. */
  shadeOrder?: number
  /** Prefix of the source ids. */
  id?: string
  /** `failed` when a tile of the world cannot be reached; the ground there is flat. */
  onStatus?: (status: GroundSurfaceStatus) => void
}

const none: readonly SurfaceGrid[] = []

/** Has the ground ready under its key. It is drawn before `MapTerrain`, so that its effect is done when tiles are asked for. */
function Held({
  name,
  grids,
  world,
  onStatus,
}: Omit<Ground, 'say'> & { name: string } & Pick<MapGroundSurfaceProps, 'onStatus'>) {
  const say = useRef(onStatus)
  useEffect(() => {
    say.current = onStatus
  })
  useEffect(() => {
    if (!registered) MapLibreGLRuntime.addProtocol(PROTOCOL, loadTile)
    registered = true
    grounds.set(name, { grids, world, say: (status) => say.current?.(status) })
    return () => {
      grounds.delete(name)
    }
  }, [name, grids, world])
  return null
}

type Dem = { tiles: string[]; maxZoom: number }
function Shade({
  id,
  dem,
  azimuth,
  altitude,
  order,
}: {
  id: string
  dem: Dem
  azimuth: number
  altitude: number
  order: number
}) {
  const { map, isLoaded } = useMap()
  const layer = `${id}-shade`
  const light = useRef({ azimuth, altitude })
  useEffect(() => {
    light.current = { azimuth, altitude }
    if (!map?.getLayer(layer)) return
    map.setPaintProperty(layer, 'hillshade-illumination-direction', azimuth % 360)
    map.setPaintProperty(layer, 'hillshade-illumination-altitude', altitude)
  }, [map, layer, azimuth, altitude])
  useEffect(() => {
    if (!map || !isLoaded) return
    // Its own source: MapLibre asks for other tiles for the terrain than for a layer.
    map.addSource(layer, {
      type: 'raster-dem',
      tiles: dem.tiles,
      encoding: 'terrarium',
      tileSize: SIZE,
      maxzoom: dem.maxZoom,
    })
    map.addLayer({
      id: layer,
      type: 'hillshade',
      source: layer,
      paint: {
        'hillshade-method': 'combined',
        'hillshade-illumination-anchor': 'map',
        'hillshade-illumination-direction': light.current.azimuth % 360,
        'hillshade-illumination-altitude': light.current.altitude,
        'hillshade-exaggeration': 0.6,
      },
    })
    const release = registerMapLayerOrder(map, [layer], order)
    return () => {
      release()
      try {
        if (map.getLayer(layer)) map.removeLayer(layer)
        if (map.getSource(layer)) map.removeSource(layer)
      } catch {
        // The map was removed first.
      }
    }
  }, [map, isLoaded, layer, dem, order])
  return null
}

/**
 * Lifts the map onto the ground: the world's elevation tiles, the host's own height grids over them, or either alone.
 * Without either, or without a network, the map stays flat and nothing fails.
 */
export function MapGroundSurface({
  grids = none,
  world = true,
  exaggeration = 1,
  shade = null,
  shadeOrder = -1,
  id = 'map-ground',
  onStatus,
}: MapGroundSurfaceProps) {
  const key = useMemo(() => {
    void [grids, world]
    return `g${next++}`
  }, [grids, world])
  const dem = useMemo(
    () => ({
      tiles: [`${PROTOCOL}://${key}/{z}/{x}/{y}`],
      encoding: 'terrarium' as const,
      tileSize: SIZE,
      maxZoom: surfaceZoom(grids, world ? WORLD_ZOOM : 0),
    }),
    [key, grids, world],
  )
  const any = world || grids.length > 0
  return (
    <>
      <Held name={key} grids={grids} world={world} onStatus={onStatus} />
      <MapTerrain dem={dem} id={id} terrain={any} terrainOnly exaggeration={exaggeration} />
      {any && shade && <Shade id={id} dem={dem} {...shade} order={shadeOrder} />}
    </>
  )
}
