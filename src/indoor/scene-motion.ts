// SPDX-License-Identifier: Apache-2.0
import { Box3, MathUtils, Spherical, Vector3, type OrthographicCamera } from 'three'

function orbit(camera: OrthographicCamera, target: Vector3) {
  return new Spherical().setFromVector3(camera.position.clone().sub(target))
}

// MapControls owns the requested pose. Keep the pose on screen separate so
// fast button presses accumulate and a drag can take over at the last paint.
export function sceneMotion(camera: OrthographicCamera, target: Vector3) {
  const view = camera.clone()
  const centre = target.clone()
  let paintedAt: number | undefined
  let animation:
    | {
        start: number
        duration: number
        centre: Vector3
        orbit: Spherical
        zoom: number
        inset: number
      }
    | undefined

  function begin(duration: number, now: number) {
    animation =
      paintedAt !== undefined && duration > 0
        ? {
            // Don't restart the clock at zero on every wheel event when a
            // stream of notches arrives faster than the display can paint.
            start: animation ? Math.max(paintedAt, now - 16) : now,
            duration,
            centre: centre.clone(),
            orbit: orbit(view, centre),
            zoom: view.zoom,
            inset: view.view?.offsetY ?? 0,
          }
        : undefined
  }

  function advance(now: number, reducedMotion: boolean) {
    paintedAt = now
    const from = animation
    const atGoal =
      view.position.distanceToSquared(camera.position) < 1e-12 &&
      centre.distanceToSquared(target) < 1e-12 &&
      view.zoom === camera.zoom &&
      view.view?.offsetY === camera.view?.offsetY
    camera.updateMatrixWorld()
    view.copy(camera)
    if (!from || reducedMotion || atGoal || now >= from.start + from.duration) {
      animation = undefined
      centre.copy(target)
      return false
    }
    const t = Math.max(0, (now - from.start) / from.duration)
    const u = 1 - (1 - t) ** 3
    // Zoom is multiplicative. Interpolating the centre by the change in
    // world units per pixel keeps the destination steady under a wheel zoom.
    const ratio = camera.zoom / from.zoom
    view.zoom = from.zoom * ratio ** u
    const pan = Math.abs(ratio - 1) < 1e-8 ? u : (1 - from.zoom / view.zoom) / (1 - 1 / ratio)
    centre.lerpVectors(from.centre, target, pan)
    const to = orbit(camera, target)
    const turn = to.theta - from.orbit.theta
    view.position
      .setFromSphericalCoords(
        MathUtils.lerp(from.orbit.radius, to.radius, u),
        MathUtils.lerp(from.orbit.phi, to.phi, u),
        from.orbit.theta + Math.atan2(Math.sin(turn), Math.cos(turn)) * u,
      )
      .add(centre)
    view.lookAt(centre)
    if (view.view) view.view.offsetY = MathUtils.lerp(from.inset, view.view.offsetY, u)
    view.updateProjectionMatrix()
    return true
  }

  function interrupt() {
    if (!animation) return
    animation = undefined
    target.copy(centre)
    camera.position.copy(view.position)
    camera.quaternion.copy(view.quaternion)
    camera.zoom = view.zoom
    // Keep the same pixels under a finger even halfway through a sheet
    // transition. The next layout still owns the final viewport offset.
    const dy = (camera.view?.offsetY ?? 0) - (view.view?.offsetY ?? 0)
    if (dy) {
      const shift = new Vector3(0, dy / view.zoom, 0).applyQuaternion(view.quaternion)
      camera.position.add(shift)
      target.add(shift)
    }
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }

  return { view, begin, advance, interrupt }
}

// The camera may be tilted, rotated or shifted around a navigation panel.
// At unit zoom these local coordinates are CSS pixels about the target.
// Keep the requested close-up unless it would clip a vertex or stop.
export function routeZoom(
  camera: OrthographicCamera,
  centre: Vector3,
  points: Vector3[],
  zoom: number,
  safe: { left: number; right: number; top: number; bottom: number },
  minimumSpan = 0,
) {
  const x = (camera.right - camera.left) / 2 - (camera.view?.offsetX ?? 0)
  const y = (camera.top - camera.bottom) / 2 - (camera.view?.offsetY ?? 0)
  const width = Math.max(24, Math.min(x - safe.left, safe.right - x))
  const height = Math.max(24, Math.min(y - safe.top, safe.bottom - y))
  const inverse = camera.quaternion.clone().invert()
  const local = new Vector3()
  let radiusSquared = 0
  let limit = Infinity
  for (const point of points) {
    local.subVectors(point, centre).applyQuaternion(inverse)
    radiusSquared = Math.max(radiusSquared, local.x ** 2 + local.y ** 2)
    if (local.x) limit = Math.min(limit, width / Math.abs(local.x))
    if (local.y) limit = Math.min(limit, height / Math.abs(local.y))
  }
  // Give short, foreshortened legs room for both pins and a visible line.
  // Keep some hallway context even when the stops share a doorway.
  if (radiusSquared && minimumSpan)
    zoom = Math.max(zoom, Math.min(zoom * 2.5, minimumSpan / (2 * Math.sqrt(radiusSquared))))
  return Math.min(limit, zoom)
}

export const topInset = 112 // Mode switch and level picker on a phone.

export function routeFrame(
  camera: OrthographicCamera,
  points: Vector3[],
  fitScale: number,
  bottomInset: number,
  instruction: boolean,
) {
  const w = camera.right - camera.left
  const h = camera.top - camera.bottom
  const box = new Box3().setFromPoints(points)
  const centre = box.getCenter(new Vector3())
  const span = box.getSize(new Vector3()).length()
  const phone = w < 768
  const available = phone ? Math.max(150, h - bottomInset - topInset) : h
  const preferred = instruction
    ? Math.max(fitScale * 1.75, (Math.min(w, h) * 0.65) / Math.max(18, span))
    : Math.max(fitScale * 1.65, (Math.min(w, available) * 0.72) / Math.max(24, span))
  // Leave room for pins, level and camera controls, and the directions card.
  const desktopTop = w < 936 ? 152 : 96
  const scale = routeZoom(
    camera,
    centre,
    points,
    preferred,
    {
      left: phone ? 32 : 420,
      right: w - (phone ? 76 : 86),
      top: phone ? topInset + 20 : desktopTop,
      bottom: phone ? h - bottomInset - 20 : h - 80,
    },
    instruction ? 0 : 48,
  )
  return { centre, scale }
}
