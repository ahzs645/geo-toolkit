import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl'
import { Map } from '@pgmaps/geo-toolkit/map'
import { paintPoster, posterFrame, type PosterSizePreset } from '@pgmaps/geo-toolkit/poster'
import { paintGrain, type PaintSettings } from './posterExport'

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
  children?: ReactNode
}

/** The sheet at screen size: a live map in the frame's map rectangle under the painted sheet. */
export function PosterPreview(props: PosterPreviewProps) {
  const stage = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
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
                return () => props.onMap(null)
              }}
              onMoveEnd={(view) => props.onMoveEnd(view.center, view.zoom)}
              containerProps={{ 'aria-label': 'Poster map: drag to choose the area' }}
            />
          </div>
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
