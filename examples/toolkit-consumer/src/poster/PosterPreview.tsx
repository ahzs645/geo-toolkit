import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl'
import { Map } from '@pgmaps/geo-toolkit/map'
import { paintPoster, posterFrame, type PosterSizePreset } from '@pgmaps/geo-toolkit/poster'
import { paintGrain, type PaintSettings } from './posterExport'
import { paintMarks, type MarkSettings } from './marks'

export type Mockup = 'unframed' | 'black' | 'oak' | 'wall'

export const MOCKUPS: readonly { id: Mockup; label: string; hint: string }[] = [
  { id: 'unframed', label: 'Unframed', hint: 'The sheet as it prints' },
  { id: 'black', label: 'Black', hint: 'Matte black frame' },
  { id: 'oak', label: 'Oak', hint: 'Natural oak frame' },
  { id: 'wall', label: 'On wall', hint: 'Framed on a sunlit wall' },
]

interface PosterPreviewProps {
  preset: PosterSizePreset
  settings: PaintSettings
  grain: number
  mockup: Mockup
  style: StyleSpecification
  center: [number, number]
  zoom: number
  /** The map is laid out at 2^detail times its frame and scaled down: denser streets, thinner lines. */
  detail: number
  showWallpaperGuides: boolean
  /** Shown under the sheet: the map data's attribution. */
  attribution: ReactNode
  hidden: boolean
  onMap: (map: MapLibreMap | null) => void
  onMapSize: (size: { width: number; height: number }) => void
  onMoveEnd: (center: [number, number], zoom: number) => void
  /** Pins, journeys, light and weather over the map. */
  marks: MarkSettings
  children?: ReactNode
}

/** The sheet at screen size: a live map in the frame's map rectangle under the painted sheet. */
export function PosterPreview(props: PosterPreviewProps) {
  const stage = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const marksCanvas = useRef<HTMLCanvasElement>(null)
  const [liveMap, setLiveMap] = useState<MapLibreMap | null>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const { preset, settings, mockup, onMapSize } = props

  useEffect(() => {
    const element = stage.current
    if (!element) return
    const observer = new ResizeObserver(() => setRoom({ width: element.clientWidth, height: element.clientHeight }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const framed = mockup !== 'unframed'
  const ratio = preset.width / preset.height
  const padding = mockup === 'wall' ? 0.2 : 0.06
  const availableWidth = Math.max(0, room.width * (1 - 2 * padding))
  const availableHeight = Math.max(0, room.height * (1 - 2 * padding) - (mockup === 'wall' ? room.height * 0.12 : 0))
  const frameShare = framed ? 0.045 : 0
  let width = availableWidth / (1 + 2 * frameShare)
  let height = width / ratio
  if (height * (1 + 2 * frameShare * ratio) > availableHeight) {
    height = availableHeight / (1 + 2 * frameShare * ratio)
    width = height * ratio
  }
  width = Math.max(1, Math.floor(width))
  height = Math.max(1, Math.floor(height))
  const frameWidth = Math.round(width * frameShare)
  const frame = posterFrame(width, height, settings.layout)

  useEffect(() => {
    const factor = 2 ** props.detail
    onMapSize({ width: Math.round(frame.map.width * factor), height: Math.round(frame.map.height * factor) })
  }, [frame.map.width, frame.map.height, onMapSize, props.detail])

  useEffect(() => {
    const canvas = overlay.current
    if (!canvas || width < 2) return
    const scale = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    const context = canvas.getContext('2d')
    if (!context) return
    let live = true
    const paint = () => {
      if (!live) return
      context.setTransform(scale, 0, 0, scale, 0, 0)
      paintPoster(context, { ...settings, width, height })
      paintGrain(context, width, height, props.grain)
    }
    paint()
    void document.fonts?.ready.then(paint)
    return () => {
      live = false
    }
  }, [settings, width, height, props.grain])

  // The marks follow the live map as it moves.
  const { marks } = props
  const mapWidth = Math.round(frame.map.width)
  const mapHeight = Math.round(frame.map.height)
  useEffect(() => {
    const canvas = marksCanvas.current
    if (!canvas || !liveMap || mapWidth < 2) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(mapWidth * ratio)
    canvas.height = Math.round(mapHeight * ratio)
    const context = canvas.getContext('2d')
    if (!context) return
    let pending = 0
    const paint = () => {
      pending = 0
      context.setTransform(1, 0, 0, 1, 0, 0)
      context.clearRect(0, 0, canvas.width, canvas.height)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      const container = liveMap.getContainer()
      const scale = mapWidth / Math.max(1, container.clientWidth)
      paintMarks(context, marks, {
        rect: { x: 0, y: 0, width: mapWidth, height: mapHeight },
        project: (lngLat) => {
          const point = liveMap.project(lngLat)
          return [point.x * scale, point.y * scale]
        },
        scale: 1,
        bearing: liveMap.getBearing(),
      })
    }
    const schedule = () => {
      if (!pending) pending = requestAnimationFrame(paint)
    }
    paint()
    liveMap.on('move', schedule)
    liveMap.on('resize', schedule)
    return () => {
      cancelAnimationFrame(pending)
      liveMap.off('move', schedule)
      liveMap.off('resize', schedule)
    }
  }, [liveMap, marks, mapWidth, mapHeight])

  return (
    <div ref={stage} className={`poster-stage mockup-${mockup}`} data-hidden={props.hidden || undefined}>
      <div
        className="poster-frame"
        style={{ padding: frameWidth }}
        data-testid="poster-sheet"
        data-width={width}
        data-height={height}
      >
        <div className="poster-sheet" style={{ width, height, background: settings.colors.paper }}>
          <div
            className="poster-map"
            style={{
              left: frame.map.x,
              top: frame.map.y,
              width: Math.round(frame.map.width * 2 ** props.detail),
              height: Math.round(frame.map.height * 2 ** props.detail),
              transform: `scale(${(frame.map.width / Math.round(frame.map.width * 2 ** props.detail)).toFixed(6)})`,
            }}
          >
            <Map
              styles={{ light: props.style, dark: props.style }}
              theme="light"
              center={props.center}
              zoom={props.zoom}
              controls={null}
              loader="spinner"
              attributionControl={false}
              onMapCreate={(map) => {
                props.onMap(map)
                setLiveMap(map)
                return () => {
                  props.onMap(null)
                  setLiveMap(null)
                }
              }}
              onMoveEnd={(view) => props.onMoveEnd(view.center, view.zoom)}
              containerProps={{ 'aria-label': 'Poster map: drag to choose the area' }}
            />
          </div>
          <canvas
            ref={marksCanvas}
            className="poster-marks"
            style={{ left: frame.map.x, top: frame.map.y, width: mapWidth, height: mapHeight }}
            data-testid="poster-marks"
            aria-hidden
          />
          <canvas ref={overlay} className="poster-overlay" style={{ width, height }} aria-hidden />
          {props.showWallpaperGuides && (
            <div className="wallpaper-guides" aria-label="Lock screen safe area guides">
              <span className="wallpaper-clock">9:41</span>
              <span className="wallpaper-note">Clock & widgets · preview only</span>
            </div>
          )}
          {framed && <div className="poster-glass" aria-hidden />}
        </div>
      </div>
      {mockup === 'wall' && <div className="poster-console" aria-hidden />}
      <p className="poster-caption">
        <span>Drag to move · scroll to zoom</span>
        <span className="poster-attribution">{props.attribution}</span>
      </p>
      {props.children}
    </div>
  )
}
