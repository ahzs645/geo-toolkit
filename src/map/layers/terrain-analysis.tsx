import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import * as MapLibreGLRuntime from 'maplibre-gl'
import {
  terrainAnalysisLegend,
  type SlopeClass,
  type TerrainAnalysisFilter,
  type TerrainAnalysisKind,
} from '../../terrain/analysis.js'
import { LegendItem, MapGradientLegendItem } from '../../ui/map-panels.js'
import { cn } from '../../utils.js'
import { MapHandoffNote, MapRasterHandoff, useMapLayerHandoff } from '../map-raster-handoff.js'
import {
  createTerrainAnalysisRenderer,
  createTerrainAnalysisTileHandler,
  TERRAIN_ANALYSIS_PROTOCOL,
  terrainAnalysisTileUrl,
  type TerrainAnalysisDem,
  type TerrainAnalysisRenderer,
  type TerrainAnalysisRgbaImage,
  type TerrainAnalysisTileParams,
} from './terrain-analysis-tiles.js'

/** Below this zoom the analysis is off: a cell is too coarse for a slope to mean much. */
export const DEFAULT_TERRAIN_ANALYSIS_MIN_ZOOM = 10

/** Zooms past the DEM's last with tiles of their own, resampled from it; past these MapLibre enlarges. */
export const TERRAIN_ANALYSIS_OVERZOOM = 3

/** `shadeTime={null}` follows the clock in steps of this, so the sun moves without a reload a frame. */
export const TERRAIN_SHADE_NOW_STEP_MS = 5 * 60_000

/** The worker and the protocol stay this long after the last layer goes, for a layer shown again. */
export const TERRAIN_ANALYSIS_RELEASE_MS = 10_000

export type MapTerrainAnalysisProps = {
  /** The elevation tiles, as `MapTerrain` takes them (Terrarium or Mapbox RGB). */
  dem: {
    tiles: string[]
    encoding: TerrainAnalysisDem['encoding']
    tileSize: number
    maxZoom: number
    minZoom?: number
    attribution?: string
  }
  kind: TerrainAnalysisKind
  /** Fields not passed keep `DEFAULT_TERRAIN_ANALYSIS_FILTER`'s. Only the fields the kind reads reload it. */
  filter?: Partial<TerrainAnalysisFilter>
  /** `slope` only (default `SLOPE_ANGLE_CLASSES`). */
  slopeClasses?: readonly SlopeClass[]
  /** `shade` only: the sun's time (ms or a `Date`); `null` (default) follows now, every `TERRAIN_SHADE_NOW_STEP_MS`. */
  shadeTime?: number | Date | null
  /** Changed in place (`setPaintProperty`); default 0.7. */
  opacity?: number
  visible?: boolean
  beforeId?: string
  /** Least zoom with tiles (default `DEFAULT_TERRAIN_ANALYSIS_MIN_ZOOM`). */
  minZoom?: number
  /** Last zoom with tiles of their own (default the DEM's `maxZoom` + `TERRAIN_ANALYSIS_OVERZOOM`). */
  maxZoom?: number
  /** Pixels a side of an analysis tile (default 512). */
  tileSize?: number
  /**
   * The layer id. A change of kind, filter or time hands over between `id` and `${id}-handoff`
   * (`useMapLayerHandoff`); default `terrain-analysis`.
   */
  id?: string
  /** Crossfade of arriving tiles, ms (default 150). */
  fadeDuration?: number
  /**
   * Said on the map while a change is still computing and the map shows the previous analysis
   * (`MapHandoffNote`). `false` for none, for a host that says it elsewhere.
   */
  handoffNote?: ReactNode | false
}

// One renderer and one protocol for the page: MapLibre's protocols are global.
let shared: { renderer: TerrainAnalysisRenderer; users: number; release: ReturnType<typeof setTimeout> | null } | null =
  null
let registered = false

function sharedRenderer() {
  if (!shared) {
    const startWorker = () =>
      typeof Worker === 'undefined'
        ? null
        : new Worker(new URL('./terrain-analysis.worker.js', import.meta.url), { type: 'module' })
    shared = { renderer: createTerrainAnalysisRenderer(startWorker), users: 0, release: null }
  }
  return shared
}

function toBitmap(image: TerrainAnalysisRgbaImage) {
  if (typeof createImageBitmap !== 'function' || typeof ImageData === 'undefined') return Promise.resolve(image)
  return createImageBitmap(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height))
}

const loadTile = createTerrainAnalysisTileHandler({ renderer: () => sharedRenderer().renderer, toBitmap })

/** Registers the protocol (once however many layers ask) and holds the renderer. Returns the release. */
function retainTerrainAnalysis(): () => void {
  const entry = sharedRenderer()
  entry.users++
  if (entry.release) clearTimeout(entry.release)
  entry.release = null
  if (!registered) {
    registered = true
    MapLibreGLRuntime.addProtocol(
      TERRAIN_ANALYSIS_PROTOCOL,
      loadTile as unknown as Parameters<typeof MapLibreGLRuntime.addProtocol>[1],
    )
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--entry.users > 0) return
    // Kept a while, so a layer turned off and on again finds the DEM tiles decoded.
    entry.release = setTimeout(() => {
      if (entry.users > 0 || shared !== entry) return
      entry.renderer.dispose()
      shared = null
      if (registered) {
        registered = false
        MapLibreGLRuntime.removeProtocol(TERRAIN_ANALYSIS_PROTOCOL)
      }
    }, TERRAIN_ANALYSIS_RELEASE_MS)
  }
}

const stepNow = () => Math.floor(Date.now() / TERRAIN_SHADE_NOW_STEP_MS) * TERRAIN_SHADE_NOW_STEP_MS
const followClock = (notify: () => void) => {
  let timer: ReturnType<typeof setTimeout>
  const arm = () => {
    timer = setTimeout(
      () => {
        notify()
        arm()
      },
      TERRAIN_SHADE_NOW_STEP_MS - (Date.now() % TERRAIN_SHADE_NOW_STEP_MS) + 50,
    )
  }
  arm()
  return () => clearTimeout(timer)
}
const stayStill = () => () => {}

/** The time a `shade` layer draws: the one given, or now in steps while it follows the clock. */
function useShadeTime(kind: TerrainAnalysisKind, shadeTime: number | Date | null | undefined): number | undefined {
  const follows = kind === 'shade' && shadeTime == null
  const now = useSyncExternalStore(follows ? followClock : stayStill, stepNow, stepNow)
  if (kind !== 'shade') return undefined
  return shadeTime == null ? now : +shadeTime
}

/**
 * Terrain analysis from a DEM drawn as raster tiles: slope-angle classes, aspect, an elevation
 * band, flat ground, a combined elevation + slope + aspect filter, or sun and cast shadows at a
 * time. Each tile is computed in a worker from the DEM tiles under it and its neighbours' edges
 * (`terrain-analysis-tiles.ts`), so tiles meet without seams and load while the map moves; past
 * the DEM's last zoom tiles are cut from it and resampled. A change of kind, filter or time keeps
 * the previous analysis drawn until the new one has its tiles (`MapRasterHandoff`); opacity
 * changes in place.
 */
export function MapTerrainAnalysis({
  dem,
  kind,
  filter,
  slopeClasses,
  shadeTime = null,
  opacity = 0.7,
  visible = true,
  beforeId,
  minZoom = DEFAULT_TERRAIN_ANALYSIS_MIN_ZOOM,
  maxZoom,
  tileSize = 512,
  id = 'terrain-analysis',
  fadeDuration = 150,
  handoffNote = 'Computing the new terrain analysis. The map still shows the previous one.',
}: MapTerrainAnalysisProps) {
  const time = useShadeTime(kind, shadeTime)
  const [generation, setGeneration] = useState(0)
  const spec: TerrainAnalysisDem = {
    tiles: dem.tiles,
    encoding: dem.encoding,
    tileSize: dem.tileSize,
    maxZoom: dem.maxZoom,
    ...(dem.minZoom ? { minZoom: dem.minZoom } : {}),
  }
  const params: TerrainAnalysisTileParams = { kind, filter, slopeClasses, time }
  const url = terrainAnalysisTileUrl(spec, tileSize, params)
  // Classes stay sharp when a tile is enlarged; the ramps and the shade blend.
  const resampling: 'linear' | 'nearest' = kind === 'elevation' || kind === 'shade' ? 'linear' : 'nearest'
  const handoff = useMapLayerHandoff(id, visible ? { key: `${generation}|${url}`, value: { url, resampling } } : null)

  useEffect(() => {
    const release = retainTerrainAnalysis()
    // Tiles a failed worker held are asked for again from a new source, drawn on the page.
    const unsubscribe = sharedRenderer().renderer.subscribe(() => setGeneration((n) => n + 1))
    return () => {
      unsubscribe()
      release()
    }
  }, [])

  return (
    <>
      <MapRasterHandoff
        handoff={handoff}
        opacity={opacity}
        layer={(value) => ({
          tiles: [value.url],
          tileSize,
          minZoom,
          maxZoom: maxZoom ?? dem.maxZoom + TERRAIN_ANALYSIS_OVERZOOM,
          resampling: value.resampling,
          fadeDuration,
          beforeId,
          ...(dem.attribution ? { attribution: dem.attribution } : {}),
        })}
      />
      {handoffNote !== false && <MapHandoffNote handoff={handoff}>{handoffNote}</MapHandoffNote>}
    </>
  )
}

export type TerrainAnalysisLegendProps = {
  kind: TerrainAnalysisKind
  filter?: Partial<TerrainAnalysisFilter>
  slopeClasses?: readonly SlopeClass[]
  className?: string
}

/**
 * The key for a `MapTerrainAnalysis` with the same props, from `terrainAnalysisLegend`: a ramp for
 * the elevation band, a square swatch a class for the rest. Put it in a `MapLegendPanel`.
 */
export function TerrainAnalysisLegend({ kind, filter, slopeClasses, className }: TerrainAnalysisLegendProps) {
  const entries = terrainAnalysisLegend(kind, { filter, slopeClasses })
  if (kind === 'elevation')
    return (
      <MapGradientLegendItem
        className={className}
        colors={entries.map((entry) => entry.color)}
        minLabel={entries[0]?.label}
        maxLabel={entries[entries.length - 1]?.label}
      />
    )
  return (
    <div className={cn('space-y-1 text-xs', className)}>
      {entries.map((entry) => (
        <LegendItem
          key={entry.label}
          color={entry.color}
          label={entry.label}
          swatchShape="square"
          swatch={
            kind === 'shade' ? (
              // Shade is black at an alpha: drawn over white, as over a light basemap.
              <span
                className="h-2.5 w-2.5 rounded-sm border border-border bg-white"
                style={{ backgroundImage: `linear-gradient(${entry.color}, ${entry.color})` }}
              />
            ) : undefined
          }
        />
      ))}
    </div>
  )
}
