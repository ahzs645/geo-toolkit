'use client'

import type * as MapLibreGL from 'maplibre-gl'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { useMap } from '../../map/map-context.js'
import { headingPoint, viewerConeFeatures, type MapViewer } from '../viewer.js'

/**
 * Where a viewer in another view stands and what it looks at, on a plan map: a translucent wedge (`fovDegrees` wide,
 * `lengthMeters` long) and a dot at the eye. Both are one GeoJSON source, so a moving viewer costs one `setData` per
 * change and the wedge and dot land on the same frame. It sits above the map's other layers and takes no clicks.
 * `viewer={null}` hides it. Its layer ids start `viewer-cone-fill-` and `viewer-cone-eye-`.
 */
export function MapViewerCone({
  viewer,
  lengthMeters = 2000,
  color = '#e11d48',
}: {
  viewer: MapViewer | null
  lengthMeters?: number
  color?: string
}) {
  const { map, isLoaded } = useMap()
  const uid = useId().replace(/:/g, '')
  const ids = useMemo(
    () => ({ source: `viewer-cone-${uid}`, fill: `viewer-cone-fill-${uid}`, eye: `viewer-cone-eye-${uid}` }),
    [uid],
  )
  const data = useMemo(() => viewerConeFeatures(viewer, lengthMeters), [viewer, lengthMeters])

  useEffect(() => {
    if (!map || !isLoaded) return
    map.addSource(ids.source, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    map.addLayer({
      id: ids.fill,
      type: 'fill',
      source: ids.source,
      filter: ['==', ['get', 'kind'], 'cone'],
      paint: { 'fill-color': color, 'fill-opacity': 0.18, 'fill-outline-color': color },
    })
    map.addLayer({
      id: ids.eye,
      type: 'circle',
      source: ids.source,
      filter: ['==', ['get', 'kind'], 'eye'],
      paint: {
        'circle-color': color,
        'circle-radius': 6,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2,
      },
    })
    return () => {
      try {
        if (!map.getStyle()) return
        if (map.getLayer(ids.eye)) map.removeLayer(ids.eye)
        if (map.getLayer(ids.fill)) map.removeLayer(ids.fill)
        if (map.getSource(ids.source)) map.removeSource(ids.source)
      } catch {
        // The map was removed first.
      }
    }
  }, [map, isLoaded, ids, color])

  useEffect(() => {
    if (!map || !isLoaded) return
    ;(map.getSource(ids.source) as MapLibreGL.GeoJSONSource | undefined)?.setData(data)
    // Layers mounted since (a newly shown overlay) would otherwise draw over the viewer.
    const layers = map.getStyle()?.layers ?? []
    if (layers[layers.length - 1]?.id !== ids.eye && map.getLayer(ids.fill)) {
      map.moveLayer(ids.fill)
      map.moveLayer(ids.eye)
    }
  }, [map, isLoaded, ids, data])

  return null
}

/**
 * An eye-level camera's viewer on a plan map: `MapViewerCone` at the pose's ground position (the station, never the eye
 * map's centre, which is kilometres out at the horizon), facing its bearing. Give it a rounded pose
 * (`useEyeLevelPose`), so the plan updates a few times a second rather than every frame.
 */
export function EyeLevelPlanViewer({
  pose,
  fovDegrees = 60,
  lengthMeters,
  color,
}: {
  pose: { lng: number; lat: number; bearing: number } | null
  /** The eye map's horizontal field of view (`horizontalFov` of its vertical field and canvas shape). */
  fovDegrees?: number
  lengthMeters?: number
  color?: string
}) {
  const lng = pose?.lng,
    lat = pose?.lat,
    bearing = pose?.bearing
  const viewer = useMemo<MapViewer | null>(
    () => (lng === undefined || lat === undefined || bearing === undefined ? null : { lng, lat, bearing, fovDegrees }),
    [lng, lat, bearing, fovDegrees],
  )
  return <MapViewerCone viewer={viewer} lengthMeters={lengthMeters} color={color} />
}

/**
 * A plain click on the plan map moves the eye-level view there: `onMove` gets the point, and the application decides
 * where on its line the point lands. Opt-in: mount it only while the eye-level view is open, and pass `onMove={null}`
 * while something else holds the plan's clicks (a drawing, a pick). A click on a feature `ignore` accepts is left to
 * that feature's own handler. Every plan layer that also takes clicks must choose between the two.
 */
export function EyeLevelPlanClickToMove({
  onMove,
  ignore,
}: {
  onMove: ((point: { lng: number; lat: number }) => void) | null
  /** Features whose clicks are theirs, not a move; tested only when given. */
  ignore?: (feature: MapLibreGL.MapGeoJSONFeature) => boolean
}) {
  const { map, isLoaded } = useMap()
  const latest = useRef({ onMove, ignore })
  useEffect(() => {
    latest.current = { onMove, ignore }
  })
  const enabled = !!onMove
  useEffect(() => {
    if (!map || !isLoaded || !enabled) return
    const click = (event: MapLibreGL.MapMouseEvent) => {
      const { onMove: onPoint, ignore: theirs } = latest.current
      if (!onPoint) return
      if (theirs && map.queryRenderedFeatures(event.point).some(theirs)) return
      onPoint({ lng: event.lngLat.lng, lat: event.lngLat.lat })
    }
    map.on('click', click)
    return () => {
      map.off('click', click)
    }
  }, [map, isLoaded, enabled])
  return null
}

/**
 * A flat heading needle for a map whose camera is owned elsewhere (an eye-level view): it turns with the bearing only
 * and is never tilted with the pitch, so it stays readable from eye level, where a compass tilted by the pitch flattens
 * to a sliver. It is an indicator, not a button: resetting north would turn the camera off its line. Put it in
 * `MapControls`' children to stack it under the zoom buttons.
 */
export function MapHeadingIndicator() {
  const { map, isLoaded } = useMap()
  const needle = useRef<SVGSVGElement>(null)
  // The label follows the bearing a few times a turn (by eighth of a circle); the needle every frame, by style.
  const [heading, setHeading] = useState<{ point: string; degrees: number } | null>(null)
  useEffect(() => {
    if (!isLoaded || !map) return
    const update = () => {
      const bearing = map.getBearing()
      if (needle.current) needle.current.style.transform = `rotate(${-bearing}deg)`
      const degrees = Math.round(((bearing % 360) + 360) % 360)
      const point = headingPoint(bearing)
      setHeading((current) =>
        current && current.point === point && Math.abs(current.degrees - degrees) < 5 ? current : { point, degrees },
      )
    }
    update()
    map.on('rotate', update)
    map.on('move', update)
    return () => {
      map.off('rotate', update)
      map.off('move', update)
    }
  }, [isLoaded, map])
  const label = heading ? `Facing ${heading.point} (${heading.degrees}°)` : 'Heading'
  return (
    <div
      role="img"
      aria-label={label}
      title={label}
      data-testid="map-heading-indicator"
      className="flex size-11 items-center justify-center rounded-md border border-border bg-background shadow-sm workspace-desktop:size-8"
    >
      <svg ref={needle} viewBox="0 0 24 24" className="size-5 workspace-desktop:size-4" aria-hidden="true">
        <path d="M12 2L16 12H12V2Z" className="fill-red-500" />
        <path d="M12 2L8 12H12V2Z" className="fill-red-300" />
        <path d="M12 22L16 12H12V22Z" className="fill-muted-foreground/60" />
        <path d="M12 22L8 12H12V22Z" className="fill-muted-foreground/30" />
      </svg>
    </div>
  )
}
