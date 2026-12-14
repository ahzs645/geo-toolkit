import createGlobe, { type COBEOptions } from 'cobe'
import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react'

export type { Arc as GlobeArc, Marker as GlobeMarker } from 'cobe'
type Settings = Partial<Omit<COBEOptions, 'width' | 'height' | 'devicePixelRatio' | 'context'>>
export type GlobeMapProps = Settings & {
  theme?: 'light' | 'dark'
  interactive?: boolean
  /** True for default speed, or radians per second. */
  autoRotate?: boolean | number
  devicePixelRatio?: number
  context?: WebGLContextAttributes
  className?: string
  style?: CSSProperties
  label?: string
  fallback?: ReactNode
  children?: ReactNode
  /** Freeze the onFrame clock and redraw only when needed. */
  paused?: boolean
  /** Animate COBE properties without re-rendering React. Time pauses while off screen. */
  onFrame?: (seconds: number) => Settings
}

function appearance({
  theme = 'light',
  phi: _phi,
  theta: _theta,
  flatten = 0,
  markers = [],
  arcs = [],
  ...props
}: Settings & { theme?: GlobeMapProps['theme'] }) {
  const dark = theme === 'dark'
  return {
    mapSamples: 24000,
    mapBrightness: 6,
    mapBaseBrightness: 0,
    diffuse: 1.2,
    dark: dark ? 1 : 0,
    baseColor: [1, 1, 1],
    glowColor: dark ? [0.18, 0.32, 0.5] : [1, 1, 1],
    markerColor: [1, 0.45, 0.1],
    arcColor: [0.2, 0.55, 1],
    arcHeight: 0.2,
    arcWidth: 1,
    opacity: 1,
    scale: 1,
    offset: [0, 0],
    markerElevation: 0,
    markerSurface: undefined,
    ...props,
    flatten: Math.min(1, Math.max(0, flatten)),
    markers,
    arcs,
  } satisfies Settings
}

export function GlobeMap({
  className,
  style,
  label = 'World map',
  fallback = 'WebGL is unavailable.',
  children,
  devicePixelRatio,
  context,
  interactive = true,
  autoRotate = false,
  paused = false,
  onFrame,
  theme,
  ...settings
}: GlobeMapProps) {
  const host = useRef<HTMLDivElement>(null)
  const [failed, setFailed] = useState(false)
  const config = {
    interactive,
    autoRotate,
    paused,
    onFrame,
    options: appearance({ ...settings, theme }),
    phi: settings.phi ?? 0,
    theta: settings.theta ?? 0.2,
  }
  const latest = useRef(config)
  const refresh = useRef<() => void>(() => {})
  useEffect(() => {
    latest.current = config
    refresh.current()
  })
  // COBE wraps its canvas in a new element. Give it a dedicated DOM subtree.
  const contextKey = JSON.stringify(context)
  useEffect(() => {
    const root = host.current!
    const canvas = document.createElement('canvas')
    canvas.style.cssText = 'display:block;width:100%;height:100%'
    root.append(canvas)
    const initial = latest.current
    let { phi, theta } = initial
    let previous = initial
    let geometry = initial.options
    const globe = createGlobe(canvas, {
      ...initial.options,
      phi,
      theta,
      width: root.clientWidth || 1,
      height: root.clientHeight || 1,
      devicePixelRatio: devicePixelRatio ?? Math.min(window.devicePixelRatio || 1, 2),
      context: contextKey ? JSON.parse(contextKey) : undefined,
    })
    const unavailable = canvas.parentElement === root
    setFailed(unavailable)
    if (unavailable) {
      canvas.remove()
      globe.destroy()
      return
    }
    let frame = 0,
      elapsed = 0,
      last = 0,
      visible = true
    let drag: { id: number; x: number; y: number } | undefined
    function schedule() {
      if (visible && !frame) frame = requestAnimationFrame(draw)
    }
    function draw(now: number) {
      frame = 0
      const current = latest.current
      const { autoRotate, onFrame, options, paused } = current
      if (previous.phi !== current.phi) phi = current.phi
      if (previous.theta !== current.theta) theta = current.theta
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0
      if (!paused && onFrame) elapsed += dt
      const spinning = autoRotate && !drag && options.flatten < 1
      if (spinning) phi += dt * (autoRotate === true ? 0.14 : Number(autoRotate)) * (1 - options.flatten)
      const animation = onFrame?.(elapsed)
      const update: Settings = { ...(previous !== current ? options : {}), phi, theta, ...animation }
      // COBE uploads arc buffers before applying geometry settings. Update those
      // settings first only when they change, including on paused or static maps.
      const { arcWidth, arcHeight, markerElevation } = { ...options, ...animation }
      if (
        geometry.arcWidth !== arcWidth ||
        geometry.arcHeight !== arcHeight ||
        geometry.markerElevation !== markerElevation
      ) {
        globe.update({ arcWidth, arcHeight, markerElevation })
        update.arcs ??= options.arcs
        geometry = { ...options, arcWidth, arcHeight, markerElevation }
      }
      globe.update(update)
      previous = current
      last = spinning || (onFrame && !paused) ? now : 0
      if (last) schedule()
    }
    refresh.current = schedule
    const resize = new ResizeObserver(() => {
      if (root.clientWidth && root.clientHeight) globe.update({ width: root.clientWidth, height: root.clientHeight })
    })
    resize.observe(root)
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      if (visible) schedule()
      else {
        cancelAnimationFrame(frame)
        frame = last = 0
      }
    })
    observer.observe(root)
    function rotate(dx: number, dy: number) {
      phi += dx
      theta = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, theta + dy))
      schedule()
    }
    canvas.onpointerdown = (e) => {
      if (!latest.current.interactive || e.button !== 0 || drag) return
      canvas.setPointerCapture(e.pointerId)
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
    }
    canvas.onpointermove = (e) => {
      if (!drag || drag.id !== e.pointerId) return
      const speed = 3 / Math.max(1, Math.min(root.clientHeight, root.clientWidth))
      rotate((e.clientX - drag.x) * speed, (e.clientY - drag.y) * speed)
      drag.x = e.clientX
      drag.y = e.clientY
    }
    canvas.onlostpointercapture = () => {
      drag = undefined
      schedule()
    }
    root.onkeydown = (e) => {
      if (!latest.current.interactive) return
      const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')
      const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp')
      if (dx || dy) {
        e.preventDefault()
        rotate(dx * 0.12, dy * 0.12)
      }
    }
    schedule()
    return () => {
      refresh.current = () => {}
      cancelAnimationFrame(frame)
      observer.disconnect()
      resize.disconnect()
      root.onkeydown = null
      globe.destroy()
      root.replaceChildren()
    }
  }, [devicePixelRatio, contextKey])
  return (
    <div className={className} style={{ position: 'relative', overflow: 'hidden', aspectRatio: '1.6', ...style }}>
      <div
        ref={host}
        role="img"
        aria-label={label}
        tabIndex={interactive && !failed ? 0 : undefined}
        style={{
          position: 'absolute',
          inset: 0,
          touchAction: interactive ? 'none' : 'auto',
          cursor: interactive ? 'grab' : undefined,
        }}
      />
      {failed ? <div role="status">{fallback}</div> : children}
    </div>
  )
}

/** Anchor a child overlay to a marker or the midpoint of an arc. COBE
 * sets the visibility variable to an invalid opacity when facing the viewer.
 * The fallback zero hides points on the other side of the globe. */
export function globeAnchorStyle(id: string, kind: 'marker' | 'arc' = 'marker'): CSSProperties {
  const key = kind === 'arc' ? 'arc-' + id : id
  return {
    position: 'absolute',
    positionAnchor: '--cobe-' + key,
    left: 'anchor(center)',
    top: 'anchor(center)',
    opacity: 'var(--cobe-visible-' + key + ', 0)',
  } as CSSProperties
}
