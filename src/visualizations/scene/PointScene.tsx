import { forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { boxScale, projectPoint, sceneView } from './camera.js'
import { sceneInteractions } from './interactions.js'
import { isDense, sceneRenderer } from './renderer.js'
import type { PointSceneHandle, PointSceneProps } from './types.js'

export type { PointSceneHandle, PointSceneProps, SceneCamera, SceneGeometry, SceneTile } from './types.js'

const unavailable = 'The 3D view is not ready.'
const message = (error: unknown) => (error instanceof Error ? error.message : 'Unable to render the 3D view.')

function attachScene(canvas: HTMLCanvasElement, getProps: () => PointSceneProps, report: (status: string) => void) {
  let renderer: ReturnType<typeof sceneRenderer> | null = null
  let frame = 0,
    presentation = 0,
    settle = 0
  const inGesture = () => !!(presentation || settle)
  const redraw = () => {
    if (!renderer || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      try {
        if (renderer?.render(getProps(), inGesture() && !!getProps().gesturePreview)) report('')
      } catch (error) {
        report(message(error))
      }
    })
  }
  const cancelSettlement = () => {
    cancelAnimationFrame(presentation)
    window.clearTimeout(settle)
    presentation = 0
    settle = 0
  }
  const finishGesture = () => {
    if (!inGesture()) return
    cancelSettlement()
    redraw()
  }
  const setup = () => {
    try {
      renderer = sceneRenderer(canvas)
      redraw()
    } catch (error) {
      report(message(error))
    }
  }
  const lost = (e: Event) => {
    e.preventDefault()
    // WebGL invalidates all its resource handles. Restoration recreates the program and uploads current data.
    renderer = null
    report('The 3D graphics context was lost. Waiting for it to recover…')
  }
  const pick = (x: number, y: number, touch: boolean) => {
    const props = getProps()
    if (!renderer || !props.onPick) return
    finishGesture()
    try {
      const view = sceneView(props, canvas.clientWidth, canvas.clientHeight)
      props.onPick(renderer.pick(props, view, x, y, touch))
    } catch (error) {
      report(message(error))
    }
  }
  const stopInteractions = sceneInteractions(
    canvas,
    () => getProps().camera,
    (next, continuous) => {
      const props = getProps()
      if (continuous && props.gesturePreview && isDense(props)) {
        cancelSettlement()
        // Allow a preview frame to present before starting the idle delay. On a busy or software
        // GPU, a single frame may take longer than the delay even during uninterrupted input.
        presentation = requestAnimationFrame(() => {
          presentation = requestAnimationFrame(() => {
            presentation = 0
            settle = window.setTimeout(finishGesture, 180)
          })
        })
      } else finishGesture()
      props.onCameraChange(next)
    },
    pick,
    () => getProps().onPick?.(null),
    () => !!getProps().requireZoomModifier,
  )
  const observer = new ResizeObserver(redraw)
  observer.observe(canvas)
  window.addEventListener('resize', redraw)
  canvas.addEventListener('webglcontextlost', lost)
  canvas.addEventListener('webglcontextrestored', setup)
  setup()
  const measured = <T,>(read: (view: ReturnType<typeof sceneView>) => T) => {
    if (!renderer || !canvas.clientWidth || !canvas.clientHeight) return null
    try {
      return read(sceneView(getProps(), canvas.clientWidth, canvas.clientHeight))
    } catch {
      return null
    }
  }
  return {
    redraw,
    project: (position: [number, number, number], beyond?: boolean) =>
      measured((view) => projectPoint(view, position, beyond)),
    scaleOf: (box: PointSceneProps['bounds']) => measured((view) => boxScale(view, box)),
    async capture() {
      // Redraw and copy synchronously. Keeping the default framebuffer alive between frames wastes memory.
      if (!renderer?.render(getProps())) throw Error(unavailable)
      const image = document.createElement('canvas')
      image.width = canvas.width
      image.height = canvas.height
      const ctx = image.getContext('2d')
      if (!ctx) throw Error('Could not prepare the PNG image.')
      const style = getComputedStyle(canvas)
      if (getProps().backgroundTop) {
        const sky = ctx.createLinearGradient(0, 0, 0, image.height)
        sky.addColorStop(0, style.color)
        sky.addColorStop(1, style.backgroundColor)
        ctx.fillStyle = sky
      } else ctx.fillStyle = style.backgroundColor
      ctx.fillRect(0, 0, image.width, image.height)
      ctx.drawImage(canvas, 0, 0)
      return new Promise<Blob>((resolve, reject) => {
        image.toBlob((blob) => (blob ? resolve(blob) : reject(Error('PNG encoding failed.'))), 'image/png')
      })
    },
    release() {
      cancelSettlement()
      cancelAnimationFrame(frame)
      observer.disconnect()
      stopInteractions()
      window.removeEventListener('resize', redraw)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', setup)
      renderer?.release()
      renderer = null
    },
  }
}

const sameTiles = (a: PointSceneProps['tiles'], b: PointSceneProps['tiles']) =>
  a === b ||
  ((a?.length ?? 0) === (b?.length ?? 0) &&
    !a?.some((tile, i) => tile.positions !== b![i].positions || tile.colors !== b![i].colors))

// Ignore unrelated host updates, including new callback closures, without retaining stale handlers.
function needsFrame(a: PointSceneProps, b: PointSceneProps) {
  return (
    a.positions !== b.positions ||
    a.colors !== b.colors ||
    a.columnHeights !== b.columnHeights ||
    a.overlayPoints?.positions !== b.overlayPoints?.positions ||
    a.overlayPoints?.colors !== b.overlayPoints?.colors ||
    a.overlayPoints?.pickIndices !== b.overlayPoints?.pickIndices ||
    a.lines?.positions !== b.lines?.positions ||
    a.lines?.colors !== b.lines?.colors ||
    a.lines?.pickIndices !== b.lines?.pickIndices ||
    a.triangles?.positions !== b.triangles?.positions ||
    a.triangles?.colors !== b.triangles?.colors ||
    a.triangles?.pickIndices !== b.triangles?.pickIndices ||
    a.eyeDomeLighting !== b.eyeDomeLighting ||
    a.edlStrength !== b.edlStrength ||
    a.edlRadius !== b.edlRadius ||
    a.edlStyle !== b.edlStyle ||
    a.pointSize !== b.pointSize ||
    a.fieldOfView !== b.fieldOfView ||
    a.shape !== b.shape ||
    a.fillGaps !== b.fillGaps ||
    a.fillScale !== b.fillScale ||
    !sameTiles(a.tiles, b.tiles) ||
    a.voxelSize !== b.voxelSize ||
    a.selected !== b.selected ||
    a.bounds.some((v, i) => v !== b.bounds[i]) ||
    a.camera.azimuth !== b.camera.azimuth ||
    a.camera.elevation !== b.camera.elevation ||
    a.camera.zoom !== b.camera.zoom ||
    a.camera.panX !== b.camera.panX ||
    a.camera.panY !== b.camera.panY
  )
}

/** A controlled local metric scene. Points also support perspective projection. */
export const PointScene = forwardRef<PointSceneHandle, PointSceneProps>(function PointScene(props, ref) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const current = useRef(props)
  const scene = useRef<ReturnType<typeof attachScene> | null>(null)
  const [error, setError] = useState('')
  const help = useId()
  useLayoutEffect(() => {
    const previous = current.current
    current.current = props
    if (needsFrame(previous, props)) scene.current?.redraw()
  })
  useLayoutEffect(() => {
    if (!canvas.current) return
    scene.current = attachScene(canvas.current, () => current.current, setError)
    return () => {
      scene.current?.release()
      scene.current = null
    }
  }, [])
  useImperativeHandle(
    ref,
    () => ({
      capture: () => scene.current?.capture() ?? Promise.reject(Error(unavailable)),
      project: (position, beyond) => scene.current?.project(position, beyond) ?? null,
      scaleOf: (box) => scene.current?.scaleOf(box) ?? null,
    }),
    [],
  )
  return (
    <div
      className={props.className}
      style={{ position: 'relative', width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}
    >
      <canvas
        ref={canvas}
        role="application"
        aria-label={props.label}
        aria-describedby={help}
        tabIndex={0}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          touchAction: 'none',
          cursor: 'grab',
          outlineOffset: -3,
          backgroundColor: props.background ?? '#101827',
          color: props.backgroundTop,
          // A plain colour is a gradient too. Chrome does not repaint a canvas that gets its first gradient later.
          backgroundImage: `linear-gradient(${props.backgroundTop ?? props.background ?? '#101827'}, ${props.background ?? '#101827'})`,
        }}
      />
      <span id={help} hidden>
        {props.positions.length / 3} {props.voxelSize ? (props.columnHeights ? 'columns' : 'voxels') : 'points'}.
        {props.overlayPoints && ` ${props.overlayPoints.positions.length / 3} overlay points.`}
        {props.lines && ` ${props.lines.positions.length / 6} line segments.`}
        {props.triangles && ` ${props.triangles.positions.length / 9} triangles.`} Drag or use arrow keys to orbit.
        Shift and drag or Shift and arrows to pan. Pinch,
        {props.requireZoomModifier ? ' hold Control or Command while scrolling,' : ' scroll'} or use plus and minus to
        zoom. Home resets the camera.
        {props.onPick && ' Click to select or press Enter to inspect the centre. Escape clears the selection.'}
      </span>
      {error && (
        <div
          role="alert"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            padding: '1rem',
            color: '#fff',
            background: '#111827',
            fontSize: '0.875rem',
            overflow: 'auto',
          }}
        >
          {error}
        </div>
      )}
    </div>
  )
})
