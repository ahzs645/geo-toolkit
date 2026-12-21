import type { CSSProperties } from 'react'
import { cn } from '../../utils.js'
import { useMap } from '../map-context.js'
import { MapMarker, MarkerContent } from '../map-markers.js'
import { useMapViewport } from '../use-map-viewport.js'
import { inLayerZoomRange, type MapLayerZoomRange } from './zoom.js'

export interface MapPolygonLabelsProps<T> extends MapLayerZoomRange {
  /** Earlier items win collisions. Pass the same filtered records as the geometry. */
  items: readonly T[]
  getId: (item: T) => string | number
  getLabel: (item: T) => string | null
  /** Host-supplied point inside the polygon, in longitude and latitude. */
  getAnchor: (item: T) => readonly [number, number] | null
  visible?: boolean
  className?: string
  /** Opt-in per-label look, such as a value badge in its class colour. Applied after `className`. */
  getClassName?: (item: T) => string | undefined
  getStyle?: (item: T) => CSSProperties | undefined
  /** Estimated width in screen pixels, including spacing. */
  labelWidth?: (label: string) => number
  labelHeight?: number
}

const defaultWidth = (label: string) => label.length * 7 + 16

/** Collision-aware HTML markers also work with raster or offline styles without glyphs. */
export function MapPolygonLabels<T>({
  items,
  getId,
  getLabel,
  getAnchor,
  visible = true,
  minZoom,
  maxZoom,
  className,
  getClassName,
  getStyle,
  labelWidth = defaultWidth,
  labelHeight = 30,
}: MapPolygonLabelsProps<T>) {
  const { map, isLoaded } = useMap()
  const viewport = useMapViewport(isLoaded && visible ? map : null, { initial: 'always' })
  if (!visible || !map || !isLoaded || !viewport || !inLayerZoomRange(viewport.zoom, { minZoom, maxZoom })) return null

  const placed: { x: number; y: number; width: number }[] = []
  const labels = []
  for (const item of items) {
    const anchor = getAnchor(item)
    if (!anchor) continue
    const [longitude, latitude] = anchor
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || Math.abs(latitude) > 90) continue
    const { x, y } = map.project([longitude, latitude])
    if (!(x >= 0 && y >= 0 && x <= viewport.width && y <= viewport.height)) continue
    const label = getLabel(item)
    if (!label) continue
    const width = labelWidth(label)
    if (placed.some((pt) => Math.abs(pt.y - y) < labelHeight && Math.abs(pt.x - x) < (width + pt.width) / 2)) continue
    placed.push({ x, y, width })
    labels.push(
      <MapMarker key={getId(item)} longitude={longitude} latitude={latitude} className="pointer-events-none">
        <MarkerContent
          className={cn(
            'pointer-events-none whitespace-nowrap rounded bg-background/80 px-1 text-[10px] font-semibold tracking-wide text-foreground',
            className,
            getClassName?.(item),
          )}
          style={getStyle?.(item)}
        >
          {label}
        </MarkerContent>
      </MapMarker>,
    )
  }
  return <>{labels}</>
}
