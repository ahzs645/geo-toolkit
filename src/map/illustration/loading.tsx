import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useReducedMotion } from '../../ui/motion.js'

export type MapLoadPhase = 'loading' | 'painting' | 'revealing' | 'ready' | 'error'
interface LoadState<T> {
  phase: MapLoadPhase
  resource?: T
  error?: unknown
}

/** Supply a stable loader. Key the owning component when changing datasets. */
export function useMapAssets<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [attempt, restart] = useState(0)
  const [state, set] = useState<LoadState<T>>({ phase: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function run() {
      set({ phase: 'loading' })
      try {
        const resource = await load(signal)
        if (!signal.aborted) set({ phase: 'painting', resource })
      } catch (error) {
        if (!signal.aborted) set({ phase: 'error', error })
      }
    }
    void run()
    return () => controller.abort()
  }, [attempt, load])
  const retry = useCallback(() => restart((n) => n + 1), [])
  const onFirstPaint = useCallback(() => set((s) => (s.phase === 'painting' ? { ...s, phase: 'revealing' } : s)), [])
  const finish = useCallback(() => set((s) => (s.phase === 'revealing' ? { ...s, phase: 'ready' } : s)), [])
  return { ...state, retry, onFirstPaint, finish }
}

export interface MapRevealProps {
  active: boolean
  onComplete: () => void
  durationMs?: number
  reducedDurationMs?: number
  effect?: 'fade' | 'wipe' | 'iris'
  /** Custom animation gets normalized progress and the overlay element. */
  paint?: (element: HTMLDivElement, progress: number) => void
  className?: string
  children: ReactNode
}

/** Wrap the host's title or loading art. Keep it mounted until onComplete. */
export function MapReveal({
  active,
  onComplete,
  children,
  className,
  effect = 'fade',
  paint,
  durationMs = 600,
  reducedDurationMs = 0,
}: MapRevealProps) {
  const ref = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  const callbacks = useRef({ onComplete, paint })
  useEffect(() => {
    callbacks.current = { onComplete, paint }
  }, [onComplete, paint])
  useEffect(() => {
    const element = ref.current
    if (!active || !element) return
    const duration = reduced ? reducedDurationMs : durationMs
    let last = performance.now(),
      elapsed = 0,
      raf = 0
    function frame(now: number) {
      if (!element) return
      // Avoid losing the entire transition to a single blocked render.
      elapsed += Math.max(0, Math.min(now - last, 180))
      last = now
      const fraction = duration > 0 && Number.isFinite(duration) ? Math.min(1, elapsed / duration) : 1
      if (!reduced && callbacks.current.paint) callbacks.current.paint(element, fraction)
      else if (!reduced && effect === 'wipe') element.style.clipPath = 'inset(0 0 0 ' + fraction * 100 + '%)'
      else if (!reduced && effect === 'iris')
        element.style.maskImage =
          'radial-gradient(ellipse closest-side, transparent ' +
          fraction * 150 +
          '%, black ' +
          (fraction * 150 + 1) +
          '%)'
      else element.style.opacity = String(1 - fraction)
      if (fraction < 1) raf = requestAnimationFrame(frame)
      else callbacks.current.onComplete()
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      element.style.opacity = ''
      element.style.clipPath = ''
      element.style.maskImage = ''
    }
  }, [active, durationMs, reducedDurationMs, effect, reduced])
  return (
    <div ref={ref} className={className} data-phase={active ? 'reveal' : 'title'}>
      {children}
    </div>
  )
}
