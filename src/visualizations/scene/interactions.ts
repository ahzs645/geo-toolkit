import { orbit, translate, zoomAt } from './camera.js'
import type { SceneCamera } from './types.js'

export function keyboardCamera(camera: SceneCamera, key: string, shift: boolean) {
  const dx = Number(key === 'ArrowRight') - Number(key === 'ArrowLeft')
  const dy = Number(key === 'ArrowDown') - Number(key === 'ArrowUp')
  if (dx || dy) return shift ? translate(camera, dx * 20, dy * 20) : orbit(camera, dx * 5, -dy * 5)
  if (key === '+' || key === '=') return zoomAt(camera, 1.25)
  if (key === '-' || key === '_') return zoomAt(camera, 0.8)
  if (key === 'Home') return { azimuth: -30, elevation: 28, zoom: 1, panX: 0, panY: 0 }
  return null
}

interface Point {
  x: number
  y: number
}
const distance = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y)

/** Track all input on this canvas. Never install page-level wheel or keyboard shortcuts. */
export function sceneInteractions(
  canvas: HTMLCanvasElement,
  getCamera: () => SceneCamera,
  change: (camera: SceneCamera, continuous: boolean) => void,
  pick: (x: number, y: number, touch: boolean) => void,
  clear: () => void,
  requireZoomModifier: () => boolean = () => false,
) {
  const pointers = new Map<number, Point>()
  let start: Point,
    pan = false,
    moved = false
  const local = (event: MouseEvent): Point => {
    const box = canvas.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const down = (e: PointerEvent) => {
    if (pointers.size >= 2) return
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(e.pointerId)
    start = local(e)
    pan = e.shiftKey || e.button !== 0
    moved = pointers.size > 0
    pointers.set(e.pointerId, start)
    canvas.style.cursor = 'grabbing'
  }
  const move = (e: PointerEvent) => {
    const last = pointers.get(e.pointerId)
    if (!last) return
    const next = local(e)
    const camera = getCamera()
    if (!moved && distance(start, next) < 4) return
    moved = true
    pointers.set(e.pointerId, next)
    const dx = next.x - last.x,
      dy = next.y - last.y
    if (pointers.size === 2) {
      const other = [...pointers.values()].find((p) => p !== next)!
      const factor = Math.max(8, distance(next, other)) / Math.max(8, distance(last, other))
      const x = (last.x + other.x - canvas.clientWidth) / 2
      const y = (last.y + other.y - canvas.clientHeight) / 2
      change(translate(zoomAt(camera, factor, x, y), dx / 2, dy / 2), true)
    } else change(pan ? translate(camera, dx, dy) : orbit(camera, dx * 0.4, dy * 0.4), true)
  }
  const finish = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return
    if (!pointers.size) canvas.style.cursor = 'grab'
    const p = local(e)
    if (e.type === 'pointerup' && !pan && !moved && distance(start, p) < 4) pick(p.x, p.y, e.pointerType === 'touch')
  }
  const wheel = (e: WheelEvent) => {
    if (requireZoomModifier() && !e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    const { x, y } = local(e)
    const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1)
    const factor = Math.exp(Math.min(1, Math.max(-1, -delta * (e.ctrlKey ? 0.008 : 0.0018))))
    change(zoomAt(getCamera(), factor, x - canvas.clientWidth / 2, y - canvas.clientHeight / 2), true)
  }
  const key = (e: KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const next = keyboardCamera(getCamera(), e.key, e.shiftKey)
    if (next) change(next, e.repeat)
    else if (e.key === 'Enter') pick(canvas.clientWidth / 2, canvas.clientHeight / 2, false)
    else if (e.key === 'Escape') clear()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const preventMenu = (e: MouseEvent) => e.preventDefault()
  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', finish)
  canvas.addEventListener('pointercancel', finish)
  canvas.addEventListener('lostpointercapture', finish)
  canvas.addEventListener('wheel', wheel, { passive: false })
  canvas.addEventListener('contextmenu', preventMenu)
  canvas.addEventListener('keydown', key)
  return () => {
    canvas.removeEventListener('pointerdown', down)
    canvas.removeEventListener('pointermove', move)
    canvas.removeEventListener('pointerup', finish)
    canvas.removeEventListener('pointercancel', finish)
    canvas.removeEventListener('lostpointercapture', finish)
    canvas.removeEventListener('wheel', wheel)
    canvas.removeEventListener('contextmenu', preventMenu)
    canvas.removeEventListener('keydown', key)
  }
}
