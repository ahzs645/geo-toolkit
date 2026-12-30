import type * as MapLibreGL from 'maplibre-gl'

/**
 * Draws a map's 3D ground with less detail while it moves, and in full once it rests.
 *
 * MapLibre draws the flat layers on 3D ground through textures: one for each ground tile and each run of flat layers
 * between labels and 3D layers. With 512 px elevation tiles a texture is 2048 px a side, 21 MB, and a tilted view that
 * zooms needs over 40 of them for a moment. The UNBC campus map went from 350 MB to 950 MB on every zoom in, all of it
 * let go once the map stopped. A phone may take the page's graphics away for that, or the page itself.
 */

/** What of MapLibre's own objects this reads. Each is optional: without one the ground stays as MapLibre draws it. */
interface GroundTile {
  rttObjects?: readonly ({ size: number } | undefined)[]
  releaseRTT?: (painter: object) => void
}
interface GroundMap {
  painter?: { renderToTexture?: { rttSize: number } | null }
  terrain?: {
    qualityFactor?: number
    tileManager?: { tileSize?: number; getRenderableTiles?: () => readonly GroundTile[] }
  } | null
}

type MovingMap = Pick<MapLibreGL.Map, 'on' | 'off' | 'isMoving' | 'triggerRepaint'>

export interface MovingGroundOptions {
  /** The side of a texture drawn while the map moves, in pixels. */
  size: number
  /** How long the map rests before the ground is drawn in full, so two pinches in a row don't draw it twice. */
  restMs?: number
}

/** How long new ground stays light on a map that does not move. */
const NEW_GROUND_MS = 1000

function groundOf(map: object) {
  const { painter, terrain } = map as GroundMap
  const target = painter?.renderToTexture
  const full = (terrain?.tileManager?.tileSize ?? 0) * (terrain?.qualityFactor ?? 0)
  return painter && target && full > 0 ? { painter, target, full, tiles: terrain?.tileManager } : undefined
}

/** Starts it for a map, until the function it returns is called. */
export function lightenMovingGround(map: MovingMap, { size, restMs = 200 }: MovingGroundOptions): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Draws one tile a frame again, as MapLibre does after a zoom: all at once would hold the map up. */
  const sharpen = () => {
    if (map.isMoving()) return
    const ground = groundOf(map)
    const tile = ground?.tiles
      ?.getRenderableTiles?.()
      .find(({ rttObjects }) => rttObjects?.some((drawn) => drawn && drawn.size < ground.full))
    if (!ground || !tile?.releaseRTT) return void map.off('render', sharpen)
    tile.releaseRTT(ground.painter)
    map.triggerRepaint()
  }
  const rest = () => {
    timer = undefined
    if (map.isMoving()) return
    const ground = groundOf(map)
    if (!ground) return
    ground.target.rttSize = ground.full
    map.off('render', sharpen)
    map.on('render', sharpen)
    map.triggerRepaint()
  }
  const lighten = () => {
    const ground = groundOf(map)
    // What is drawn already stays as it is. Only the tiles that come into view from here on are lighter.
    if (ground && size < ground.full) ground.target.rttSize = size
  }
  const start = () => {
    clearTimeout(timer)
    timer = undefined
    map.off('render', sharpen)
    lighten()
  }
  // The ground can be made anew in the middle of a move, at full size, as after the loss of the graphics context.
  const go = () => {
    if (map.isMoving()) lighten()
  }
  const end = () => {
    clearTimeout(timer)
    timer = setTimeout(rest, restMs)
  }
  map.on('movestart', start)
  map.on('move', go)
  map.on('moveend', end)
  // New ground starts light too. While its heights arrive the view takes in many more tiles than it will keep, and after
  // the loss of the graphics context, which is a loss of memory, that would be the worst moment for a peak.
  lighten()
  if (!map.isMoving()) timer = setTimeout(rest, NEW_GROUND_MS)
  return () => {
    map.off('movestart', start)
    map.off('move', go)
    map.off('moveend', end)
    clearTimeout(timer)
    map.off('render', sharpen)
    const ground = groundOf(map)
    if (ground) ground.target.rttSize = ground.full
  }
}
