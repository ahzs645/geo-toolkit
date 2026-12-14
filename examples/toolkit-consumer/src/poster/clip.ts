/**
 * A journey clip: the poster with its route drawing itself in, recorded from a canvas with the
 * browser's MediaRecorder (WebM everywhere, MP4 where the browser records it).
 */
import type { Map as MapLibreMap } from 'maplibre-gl'
import { renderMapCanvas } from '@pgmaps/geo-toolkit/map'
import { paintPoster, posterFrame } from '@pgmaps/geo-toolkit/poster'
import { paintMarks, type MarkSettings } from './marks'
import { paintGrain, type PaintSettings } from './posterExport'
import type { ClipFormat, ClipShape } from './JourneyPanel'

export interface ClipOptions {
  journeyId: string
  seconds: number
  format: ClipFormat
  shape: ClipShape
  /** The poster's own ratio, for the `poster` shape. */
  posterRatio: number
  paint: PaintSettings
  grain: number
  marks: MarkSettings
  previewMapWidth: number
  previewFrameWidth: number
  bearing: number
  fps?: number
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** Clip sizes: video encoders want even sides, and 1080 on the short side is plenty. */
export function clipSize(shape: ClipShape, posterRatio: number) {
  const ratio = shape === 'square' ? 1 : shape === 'story' ? 9 / 16 : posterRatio
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2)
  return ratio >= 1
    ? { width: even(1080 * Math.min(ratio, 16 / 9)), height: 1080 }
    : { width: 1080, height: even(1080 / ratio) }
}

function mimeFor(format: ClipFormat) {
  const candidates =
    format === 'mp4'
      ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4']
      : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  const supported = candidates.find((type) => MediaRecorder.isTypeSupported(type))
  if (!supported) throw new Error(`This browser cannot record ${format.toUpperCase()} video`)
  return supported
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function renderClip(
  map: MapLibreMap,
  options: ClipOptions,
): Promise<{ blob: Blob; width: number; height: number }> {
  if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record video')
  const mimeType = mimeFor(options.format)
  const size = clipSize(options.shape, options.posterRatio)
  const frame = posterFrame(size.width, size.height, options.paint.layout)
  const fps = options.fps ?? 30
  const frames = Math.max(2, Math.round(options.seconds * fps))
  // The route finishes drawing at 80% and holds.
  const drawShare = 0.8
  let blob: Blob | null = null

  await renderMapCanvas(map, {
    width: Math.round(frame.map.width),
    height: Math.round(frame.map.height),
    referenceWidth: options.previewMapWidth,
    signal: options.signal,
    overlay: async (context, project) => {
      const base = document.createElement('canvas')
      base.width = context.canvas.width
      base.height = context.canvas.height
      base.getContext('2d')!.drawImage(context.canvas, 0, 0)
      const layer = context
      const sheet = document.createElement('canvas')
      sheet.width = size.width
      sheet.height = size.height
      const sheetContext = sheet.getContext('2d')!
      const stream = sheet.captureStream(0)
      const track = stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
      const chunks: Blob[] = []
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data)
      }
      const stopped = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
      const draw = (index: number) => {
        const time = index / fps
        const fraction = Math.min(1, index / (frames * drawShare))
        layer.clearRect(0, 0, base.width, base.height)
        layer.drawImage(base, 0, 0)
        paintMarks(
          layer,
          { ...options.marks, replay: { journeyId: options.journeyId, fraction } },
          {
            rect: { x: 0, y: 0, width: base.width, height: base.height },
            project,
            scale: frame.map.width / options.previewFrameWidth,
            bearing: options.bearing,
            time,
          },
        )
        paintPoster(sheetContext, { ...options.paint, width: size.width, height: size.height, map: layer.canvas })
        paintGrain(sheetContext, size.width, size.height, options.grain, Math.max(1, size.width / 1400))
        track.requestFrame()
      }
      draw(0)
      recorder.start(250)
      const started = performance.now()
      for (let index = 1; index < frames; index++) {
        if (options.signal?.aborted) break
        // Pace in real time: the recorder stamps frames by the clock.
        const due = started + (index * 1000) / fps
        await wait(Math.max(0, due - performance.now()))
        draw(index)
        options.onProgress?.(index / frames)
      }
      await wait(1000 / fps)
      recorder.stop()
      await stopped
      if (options.signal?.aborted) throw new DOMException('The clip was cancelled', 'AbortError')
      blob = new Blob(chunks, { type: mimeType.split(';')[0] })
    },
  })
  if (!blob) throw new Error('The clip could not be recorded')
  return { blob, ...size }
}
