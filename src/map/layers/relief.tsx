import { useEffect, useRef, useState, type ReactNode } from 'react'
import { reliefMeasureKey } from '../../terrain/relief-params.js'
import { reliefViewInfo, type ReliefLook, type ReliefQuality, type ReliefSettings } from '../../terrain/relief.js'
import { MapGradientLegendItem } from '../../ui/map-panels.js'
import { cn } from '../../utils.js'
import { MapHandoffNote, MapRasterHandoff, useMapLayerHandoff } from '../map-raster-handoff.js'
import { askReliefStretch, useTerrainTileProtocol } from './terrain-analysis-protocol.js'
import type { MapTerrainAnalysisProps } from './terrain-analysis.js'
import { terrainAnalysisTileUrl, type ReliefStretch, type TerrainAnalysisDem } from './terrain-analysis-tiles.js'

/** Below this zoom relief is off: a cell is wider than what the views look for. */
export const DEFAULT_RELIEF_MIN_ZOOM = 10

export type MapReliefProps = {
  /** The elevation tiles, as `MapTerrain` takes them, with the zoom of full precision where known. */
  dem: MapTerrainAnalysisProps['dem'] & { fullPrecisionZoom?: number }
  settings: ReliefSettings
  /** The ramp, its range, gamma and any water level. Changing it recolours without reading ground. */
  look: ReliefLook
  /** `light` for a phone: fewer directions, shorter reach. */
  quality?: ReliefQuality
  /** Changed in place; default 1. */
  opacity?: number
  visible?: boolean
  beforeId?: string
  minZoom?: number
  /** Last zoom with tiles of their own (default the DEM's); MapLibre enlarges them past it. */
  maxZoom?: number
  tileSize?: number
  /** The layer id; a change hands over between `id` and `${id}-handoff`. Default `relief`. */
  id?: string
  fadeDuration?: number
  /** Said on the map while it still shows the previous view; `false` for none. */
  handoffNote?: ReactNode | false
}

const demSpec = (dem: MapReliefProps['dem']): TerrainAnalysisDem => ({
  tiles: dem.tiles,
  encoding: dem.encoding,
  tileSize: dem.tileSize,
  maxZoom: dem.maxZoom,
  ...(dem.minZoom ? { minZoom: dem.minZoom } : {}),
  ...(dem.fullPrecisionZoom ? { fullPrecisionZoom: dem.fullPrecisionZoom } : {}),
})

/** How long a view stays still before its contrast is measured, ms. */
export const RELIEF_STRETCH_QUIET_MS = 200

export interface ReliefStretchOptions {
  dem: MapReliefProps['dem']
  settings: ReliefSettings
  quality?: ReliefQuality
  tileSize?: number
  /** The part of the map to suit, once it is still; null for none. `round`: only the circle inside. */
  area: { bounds: { west: number; south: number; east: number; north: number }; zoom: number; round?: boolean } | null
}

/**
 * The values on show in part of a map, for an automatic contrast and for notes on how fine the
 * ground is there. `key` says which view the answer is for (`reliefMeasureKey`): the last answer
 * stays until the next one, so check it before using `range` for another view.
 */
export function useReliefStretch({ dem, settings, quality, tileSize = 512, area }: ReliefStretchOptions): {
  answer: { key: string; stretch: ReliefStretch | null } | null
  failed: boolean
} {
  const generation = useTerrainTileProtocol()
  const key = reliefMeasureKey(settings, quality)
  const [state, setState] = useState<{
    answer: { key: string; stretch: ReliefStretch | null } | null
    failed: boolean
  }>({ answer: null, failed: false })
  const ask = area ? JSON.stringify([generation, demSpec(dem), key, tileSize, area]) : null
  const latest = useRef({ dem, settings, quality, tileSize, area })
  // Before the effect that reads it.
  useEffect(() => {
    latest.current = { dem, settings, quality, tileSize, area }
  })
  useEffect(() => {
    if (!ask) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      const { dem: source, settings: view, quality: effort, tileSize: size, area: part } = latest.current
      if (!part) return
      askReliefStretch({ dem: demSpec(source), settings: view, quality: effort, size, ...part }, abort.signal).then(
        (stretch) => {
          if (!abort.signal.aborted)
            setState({ answer: { key: reliefMeasureKey(view, effort), stretch }, failed: false })
        },
        () => {
          if (!abort.signal.aborted) setState((current) => ({ ...current, failed: true }))
        },
      )
    }, RELIEF_STRETCH_QUIET_MS)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [ask])
  return state
}

/**
 * A relief view of bare ground (`terrain/relief.ts`) as raster tiles, computed in the same worker
 * as `MapTerrainAnalysis` from the same elevation tiles. Tiles meet without seams and load while
 * the map moves; a change of view, light or colour keeps the previous picture until the new one has
 * its tiles.
 */
export function MapRelief({
  dem,
  settings,
  look,
  quality,
  opacity = 1,
  visible = true,
  beforeId,
  minZoom = DEFAULT_RELIEF_MIN_ZOOM,
  maxZoom,
  tileSize = 512,
  id = 'relief',
  fadeDuration = 150,
  handoffNote = 'Drawing the new relief. The map still shows the previous one.',
}: MapReliefProps) {
  const generation = useTerrainTileProtocol()
  const url = terrainAnalysisTileUrl(demSpec(dem), tileSize, { kind: 'relief', settings, look, quality })
  const handoff = useMapLayerHandoff(id, visible ? { key: `${generation}|${url}`, value: url } : null)
  return (
    <>
      <MapRasterHandoff
        handoff={handoff}
        opacity={opacity}
        layer={(value) => ({
          tiles: [value],
          tileSize,
          minZoom,
          maxZoom: maxZoom ?? dem.maxZoom,
          resampling: 'linear',
          fadeDuration,
          beforeId,
          ...(dem.attribution ? { attribution: dem.attribution } : {}),
        })}
      />
      {handoffNote !== false && <MapHandoffNote handoff={handoff}>{handoffNote}</MapHandoffNote>}
    </>
  )
}

const FACINGS = [
  ['N', '#ff0000'],
  ['E', '#80ff00'],
  ['S', '#00ffff'],
  ['W', '#8000ff'],
] as const

const figure = (value: number, unit: string) => {
  const digits = unit === '°' ? 0 : Math.abs(value) < 1 ? 2 : 1
  const text = `${value > 0 && unit === 'm' ? '+' : ''}${value.toFixed(digits)}`
  return unit === '°' ? `${text}°` : unit ? `${text} ${unit}` : text
}

export type ReliefLegendProps = {
  settings: Pick<ReliefSettings, 'view' | 'positionScale'>
  look: ReliefLook
  className?: string
}

/** What the colours of a `MapRelief` mean: put it in a `MapLegendPanel`. */
export function ReliefLegend({ settings, look, className }: ReliefLegendProps) {
  const info = reliefViewInfo(settings.view)
  const [low, high] = info.unit ? look.range.map((value) => figure(value, info.unit)) : ['', '']
  const coloursBySize = settings.view === 'topographic-position' && settings.positionScale === 'colours'
  const swatches: readonly (readonly [string, string])[] = coloursBySize
    ? [
        ['1–5 m', '#0000ff'],
        ['5–50 m', '#00ff00'],
        ['50–500 m', '#ff0000'],
        ['Every size', '#ffffff'],
      ]
    : settings.view === 'aspect'
      ? FACINGS
      : []
  const ramp = settings.view === 'red-relief' ? ['#000000', '#803326', '#ffffff'] : look.ramp
  return (
    <div className={cn('space-y-1 text-xs', className)}>
      {swatches.length > 0 ? (
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {swatches.map(([label, color]) => (
            <li key={label} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm border border-border" style={{ backgroundColor: color }} />
              {label}
            </li>
          ))}
        </ul>
      ) : (
        <MapGradientLegendItem
          colors={[...ramp]}
          minLabel={[info.ends[0], low].filter(Boolean).join(' ')}
          maxLabel={[info.ends[1], high].filter(Boolean).join(' ')}
        />
      )}
      {settings.view === 'red-relief' && <p className="text-muted-foreground">Redder is steeper.</p>}
      {look.waterLevel != null && (
        <p className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm border border-border" style={{ backgroundColor: '#3f7fb8' }} />
          Below {look.waterLevel.toFixed(1)} m
        </p>
      )}
    </div>
  )
}
