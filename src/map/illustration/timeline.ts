import type { Map as MapLibreMap } from 'maplibre-gl'
import type { DrawingPoint } from './coordinates.js'

export interface StoryCamera {
  center: DrawingPoint
  zoom: number
}
export interface StoryStep {
  durationMs: number
  /** Normalized route progress at the end of this step. Omit to hold. */
  progress?: number
  camera?: StoryCamera
}
export interface StoryFrame {
  elapsedMs: number
  index: number
  progress: number
  fraction: number
  camera: StoryCamera
}

export function storySequence(initial: StoryCamera, steps: readonly StoryStep[]) {
  let durationMs = 0,
    progress = 0,
    camera = initial
  const intervals = steps.map((step) => {
    if (!Number.isFinite(step.durationMs) || step.durationMs < 0) throw new RangeError('Invalid story duration')
    if (step.progress !== undefined && (!Number.isFinite(step.progress) || step.progress < 0 || step.progress > 1))
      throw new RangeError('Progress must be between zero and one')
    const start = durationMs,
      from = progress,
      origin = camera
    durationMs += step.durationMs
    progress = step.progress ?? progress
    camera = step.camera ?? camera
    return { start, end: durationMs, from, to: progress, origin, camera }
  })
  function sample(timeMs: number): StoryFrame {
    const elapsedMs = Math.max(0, Math.min(durationMs, timeMs))
    const index = intervals.findIndex((s) => elapsedMs < s.end)
    if (index < 0) return { elapsedMs, index: steps.length, progress, camera, fraction: 1 }
    const { start, end, from, to, origin, camera: target } = intervals[index]
    const fraction = (elapsedMs - start) / (end - start)
    const t = fraction * fraction * (3 - 2 * fraction)
    const interpolate = (a: number, b: number) => a + (b - a) * t
    return {
      elapsedMs,
      index,
      fraction,
      progress: from + (to - from) * fraction,
      camera: {
        center: [interpolate(origin.center[0], target.center[0]), interpolate(origin.center[1], target.center[1])],
        zoom: interpolate(origin.zoom, target.zoom),
      },
    }
  }
  return { durationMs, sample }
}

/** Partial line and traveler position (last vertex), measured by sheet distance. */
export function storyPath(points: readonly DrawingPoint[], fraction: number): DrawingPoint[] {
  if (points.length < 2 || fraction >= 1) return [...points]
  const lengths = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]))
  let remaining = lengths.reduce((a, b) => a + b, 0) * Math.max(0, fraction)
  const result = [points[0]]
  for (const [i, d] of lengths.entries()) {
    if (remaining < d) {
      const [x, y] = points[i],
        [r, b] = points[i + 1]
      result.push([x + ((r - x) * remaining) / d, y + ((b - y) * remaining) / d])
      break
    }
    remaining -= d
    result.push(points[i + 1])
  }
  return result
}

export interface MapStoryPlayback {
  steps: readonly StoryStep[]
  onFrame: (frame: StoryFrame) => void
  reducedMotion?: boolean
  autoplay?: boolean
  onComplete?: () => void
}

/** One local clock for simultaneous camera and route tracks. External navigation
 * permanently releases this sequence's camera, while progress continues. */
export function playMapStory(
  map: MapLibreMap,
  { steps, onFrame, onComplete, autoplay = true, reducedMotion = false }: MapStoryPlayback,
) {
  const { lng, lat } = map.getCenter()
  const sequence = storySequence({ center: [lng, lat], zoom: map.getZoom() }, steps)
  let elapsed = 0,
    rate = 1,
    raf = 0,
    last = 0
  let disposed = false,
    playing = false,
    following = steps.some((step) => step.camera !== undefined)
  const owner = {}
  const interrupt = (e: object) => {
    if (!('storyOwner' in e) || e.storyOwner !== owner) following = false
  }
  const paint = (seek = false) => {
    const frame = sequence.sample(elapsed)
    const step = steps[frame.index]
    if (following && (seek || step?.camera || frame.index === steps.length || frame.index !== lastIndex))
      map.jumpTo(frame.camera, { storyOwner: owner })
    lastIndex = frame.index
    onFrame(frame)
  }
  let lastIndex = -1
  function tick(now: number) {
    if (!playing || disposed) return
    elapsed = Math.min(sequence.durationMs, elapsed + Math.max(0, now - last) * rate)
    last = now
    paint()
    if (disposed || !playing) return
    if (elapsed >= sequence.durationMs) {
      playing = false
      onComplete?.()
    } else raf = requestAnimationFrame(tick)
  }
  function pause() {
    playing = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }
  function play() {
    if (disposed || playing) return
    if (elapsed >= sequence.durationMs) elapsed = 0
    if (reducedMotion || !sequence.durationMs) {
      elapsed = sequence.durationMs
      paint(true)
      onComplete?.()
      return
    }
    playing = true
    last = performance.now()
    raf = requestAnimationFrame(tick)
  }
  function seek(timeMs: number) {
    if (disposed || !Number.isFinite(timeMs)) return
    elapsed = Math.min(sequence.durationMs, Math.max(0, timeMs))
    last = performance.now()
    paint(true)
  }
  function setRate(speed: number) {
    if (!(speed > 0 && Number.isFinite(speed))) throw new RangeError('Use a positive playback speed')
    rate = speed
  }
  function cancel() {
    disposed = true
    pause()
    map.off('movestart', interrupt)
  }
  map.on('movestart', interrupt)
  if (autoplay) play()
  else paint()
  return {
    play,
    pause,
    seek,
    setRate,
    cancel,
    releaseCamera: () => {
      following = false
    },
    durationMs: sequence.durationMs,
  }
}
