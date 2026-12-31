// SPDX-License-Identifier: Apache-2.0
import { OrthographicCamera, Quaternion, Vector3 } from 'three'

// Translation and zoom of an orthographic camera move all elevations by the
// same screen transform. Reuse the last image while it covers the viewport.
// Markers, labels and picks still use the live camera on every frame.
export function sceneBuffer(canvas: HTMLCanvasElement) {
  const base = new OrthographicCamera()
  const offset = new Vector3()
  const inverse = new Quaternion()
  let valid = false
  function reset() {
    if (canvas.style.transform) canvas.style.transform = ''
    valid = false
  }

  function reuse(view: OrthographicCamera) {
    const scale = view.zoom / base.zoom
    if (scale <= 1 || scale > 1.5 || base.quaternion.angleTo(view.quaternion) >= 1e-6) return false
    offset.subVectors(base.position, view.position).applyQuaternion(inverse.copy(view.quaternion).invert())
    const x = offset.x * view.zoom + (base.view?.offsetX ?? 0) * scale - (view.view?.offsetX ?? 0)
    const y = -offset.y * view.zoom + (base.view?.offsetY ?? 0) * scale - (view.view?.offsetY ?? 0)
    // Leave a pixel at each edge for rounding on fractional device scales.
    if (
      Math.abs(x) + 1 > ((view.right - view.left) * (scale - 1)) / 2 ||
      Math.abs(y) + 1 > ((view.top - view.bottom) * (scale - 1)) / 2
    )
      return false
    canvas.style.transform = `translate3d(${x}px,${y}px,0) scale(${scale})`
    return true
  }

  function frame(view: OrthographicCamera, moving: boolean) {
    if (moving && valid && reuse(view)) return null
    base.copy(view)
    valid = true
    if (!moving) {
      // Always settle at native resolution, including after pointercancel.
      canvas.style.transform = ''
      return view
    }
    // A small margin in the existing canvas avoids a larger GPU allocation.
    const scale = 1.25
    base.zoom /= scale
    if (base.view) {
      base.view.offsetX /= scale
      base.view.offsetY /= scale
    }
    base.updateProjectionMatrix()
    canvas.style.transform = `scale(${scale})`
    return base
  }
  return {
    frame,
    reset,
    get active() {
      return !!canvas.style.transform
    },
  }
}
