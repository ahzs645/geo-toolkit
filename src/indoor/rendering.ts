// SPDX-License-Identifier: Apache-2.0
// Adapted from OpenIndoorMaps scene-view. Drawing I/O, annotations, floor
// identity and projection are supplied by the host. See NOTICE-OpenIndoorMaps.md.
import * as THREE from 'three'
import { createLocalMesh, createLocalScene, facing } from '../local-scene.js'
import { distanceFromJourney, floorJourney, type IndoorProjection, type IndoorRouteShape } from './floors.js'
import type { IndoorDrawing } from './geometry.js'

export type IndoorSceneStatus = 'outline' | 'loading' | 'ready' | 'failed' | 'unavailable'
type Marker = { x: number; y: number; z: number }
/** What a room's label says, and how it is written. */
export interface IndoorRoomName {
  /** One line, or more split at a line break. */
  text: string
  /** CSS pixels, 11 unless given. */
  size?: number
  weight?: number
}
export interface IndoorBox {
  x0: number
  y0: number
  x1: number
  y1: number
}
/** A room label on screen: its middle and its size, in CSS pixels. */
export type IndoorLabelCandidate<T extends IndoorRoomName = IndoorRoomName> = T & {
  id: string
  x: number
  y: number
  width: number
  height: number
  /** It was on the last frame. */
  shown: boolean
  /** Metres from the walk on this floor, while there is one. */
  fromRoute?: number
}
/** A host's own names for rooms, and its choice of which to show. */
export interface IndoorRoomLabels<F extends string, T extends IndoorRoomName = IndoorRoomName> {
  /** Undefined leaves a room without a label, and not selectable on the map. */
  name(floor: F, id: string): T | undefined
  /**
   * Positions in `labels` to draw, given the pixels a metre takes and the boxes already in use.
   * It runs on every frame. The chosen room is drawn regardless.
   */
  choose(labels: readonly IndoorLabelCandidate<T>[], scale: number, taken: readonly IndoorBox[]): readonly number[]
}
export interface IndoorSceneOptions<F extends string> {
  initial: F
  /** Null requests the shell. Positions of annotations and labels use millimetres. */
  loadDrawing: (floor: F | null, signal: AbortSignal) => Promise<IndoorDrawing>
  floors: Record<
    F,
    {
      lifts?: readonly (Marker & { name: string; uncertain?: boolean })[]
      notes?: readonly (Marker & { text: string; type?: string })[]
    }
  >
  projection: IndoorProjection<F>
  onStatus: (status: IndoorSceneStatus) => void
  onSelect: (label: string) => void
  onBuilding: (id: string) => void
  onOutline?: (drawing: IndoorDrawing) => void
  labelColor?: (floor: F, label: string) => string | undefined
  /** Without these, every room number that fits is drawn once the map is close enough. */
  roomLabels?: IndoorRoomLabels<F>
  layout?: 'overlay' | 'docked'
  labels?: { plan: string; scene: string }
  bearing?: { landscape: number; portrait: number }
}
type Step = { pointsFeet: number[][] }
/** How a step is followed: from above or at an angle, turned so the way ahead is up the screen. */
export interface IndoorGuide<F extends string = string> {
  plan: boolean
  /** Screen covered by the host's cards, in CSS pixels. */
  top?: number
  bottom?: number
  /** The floor to show, when it is not the step's own: where a lift arrives, for one. */
  floor?: F
  /** Milliseconds the camera takes; 0 for a reader who prefers less motion. */
  ms?: number
  /** The direction to put at the top instead of the way the step goes, as in `setBearing`. */
  bearing?: number
}
/** Degrees clockwise from the top of the drawing, as the camera's side of its target. */
const azimuthOf = (bearing: number) => (-bearing * Math.PI) / 180
type Point = [number, number, number]
const FADE = 160
/** A named room can be selected near its middle, label or not, from this many pixels to a metre. */
const ROOMS_FROM = 5

function createMesh(data: IndoorDrawing) {
  const mesh = createLocalMesh(data)
  const g = mesh.object.geometry
  function mode(steps: boolean) {
    g.clearGroups()
    const hasSteps = data.solidEnd < data.indices.length
    if (steps && hasSteps) {
      g.addGroup(0, data.common, 0)
      g.addGroup(data.solidEnd, data.indices.length - data.solidEnd, 0)
    } else g.addGroup(0, data.solidEnd, 0)
  }
  mode(false)
  return { ...mesh, labels: data.labels, mode }
}
type Drawing = ReturnType<typeof createMesh>

export function createIndoorScene<F extends string>(host: HTMLElement, options: IndoorSceneOptions<F>) {
  const {
    initial,
    onStatus: notify,
    onSelect: select,
    onBuilding,
    layout = 'docked',
    onOutline,
    projection,
    labels = { scene: '3D indoor map', plan: '2D floor plan' },
  } = options
  const routePoint = projection.project
  if (!Object.hasOwnProperty.call(options.floors, initial)) throw new Error('Unknown floor')
  const viewport = createLocalScene({
    label: labels.scene,
    onChange: change,
    near: 1,
    far: 3000,
    minTilt: 0.08,
    maxTilt: 1.2,
  })
  const { canvas, scene, controls, camera, project, focus } = viewport
  const overlay = document.createElement('canvas')
  const ctx = overlay.getContext('2d')!
  overlay.setAttribute('aria-hidden', 'true')
  overlay.style.pointerEvents = 'none'
  const liftLayer = document.createElement('div')
  liftLayer.className = 'scene-lifts'
  host.append(canvas, liftLayer, overlay)
  let w = 0,
    h = 0,
    frame = 0,
    disposed = false,
    level = initial,
    steps = false
  let shell: Drawing | undefined, active: Drawing | undefined
  let firstFrame = 0,
    request: AbortController | undefined,
    shown = false
  let route: IndoorRouteShape | undefined, journey: ReturnType<typeof floorJourney> | undefined
  let selected: { number: string; anchor: Point } | undefined
  let step: Step | undefined
  let guide: IndoorGuide<F> | undefined
  let building: string | undefined
  function anchor() {
    const label = active?.labels.find(([n]) => n === selected?.number)
    return label ? ([label[1] / 1000, label[2] / 1000, label[3] / 1000] as Point) : selected?.anchor
  }
  const cache = new Map<F, Drawing>()
  let hits: { x: number; y: number; text: string; point: Point; reach?: [number, number]; middle?: true }[] = []
  const names = new Map<string, (IndoorRoomName & { width: number; height: number }) | undefined>()
  let alphas = new Map<string, number>()
  let painted = 0
  let distances = new Map<string, number | undefined>()
  let reveal = false
  let plan = false
  let turned: number | undefined
  let fitScale = 1
  let hovered = false
  function drawText(text: string, x: number, y: number, major: boolean) {
    ctx.font = major ? '600 12px system-ui' : '600 11px system-ui'
    const width = ctx.measureText(text).width + 14
    ctx.fillStyle = major ? 'rgba(255,255,255,.94)' : (options.labelColor?.(level, text) ?? 'rgba(255,255,255,.82)')
    ctx.beginPath()
    ctx.roundRect(x - width / 2, y - 10, width, 20, 6)
    ctx.fill()
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#203f49'
    ctx.fillText(text, x, y)
  }
  /** The host's name for a room on this floor, measured once. */
  function named(rooms: IndoorRoomLabels<F>, id: string) {
    const key = level + '/' + id
    if (!names.has(key)) {
      const name = rooms.name(level, id)
      if (name) {
        ctx.font = roomFont(name)
        const lines = name.text.split('\n')
        names.set(key, {
          ...name,
          width: Math.max(...lines.map((line) => ctx.measureText(line).width)) + 12,
          height: lines.length * ((name.size ?? 11) + 2) + 6,
        })
      } else names.set(key, undefined)
    }
    return names.get(key)
  }
  const roomFont = ({ weight = 600, size = 11 }: IndoorRoomName) => `${weight} ${size}px system-ui`
  /** Draws the rooms the host chose, fading each in and out. */
  function drawRooms(rooms: IndoorRoomLabels<F>, drawing: Drawing, lifts: number[][]) {
    const now = performance.now()
    const step = Math.min(48, now - painted) / FADE
    painted = now
    const before = alphas
    alphas = new Map()
    const taken: IndoorBox[] = lifts.map(([x, y]) => ({ x0: x - 14, y0: y - 14, x1: x + 14, y1: y + 14 }))
    for (const { label, point } of journey?.stops ?? []) {
      const [x, y] = project(point)
      const reach = label.length > 1 ? 34 : 13
      taken.push({ x0: x - reach, y0: y - 13, x1: x + reach, y1: y + 13 })
    }
    if (selected) {
      const [x, y] = project(anchor()!)
      taken.push({ x0: x - 36, y0: y - 14, x1: x + 36, y1: y + 14 })
    }
    const seen: (IndoorLabelCandidate & { point: Point })[] = []
    for (const [id, px, py, pz] of drawing.labels) {
      if (id === selected?.number) continue
      const name = named(rooms, id)
      if (!name) continue
      const point: Point = [px / 1000, py / 1000, pz / 1000]
      const [x, y] = project(point)
      if (x < 15 || x > w - 15 || y < 8 || y > h - 8) continue
      if (journey && !distances.has(id)) distances.set(id, distanceFromJourney(journey, point))
      seen.push({ ...name, id, x, y, point, shown: before.has(level + '/' + id), fromRoute: distances.get(id) })
    }
    const kept = new Set(rooms.choose(seen, camera.zoom, taken))
    let fading = false
    seen.forEach((label, i) => {
      const { id, x, y, width, height, point } = label
      const key = level + '/' + id
      const alpha = Math.max(0, Math.min(1, (before.get(key) ?? 0) + (kept.has(i) ? step : -step)))
      if (alpha !== (kept.has(i) ? 1 : 0)) fading = true
      if (kept.has(i)) hits.push({ x, y, text: id, point, reach: [width / 2 + 4, height / 2 + 4] })
      if (!alpha) return
      alphas.set(key, alpha)
      ctx.globalAlpha = alpha
      ctx.fillStyle = options.labelColor?.(level, id) ?? 'rgba(255,255,255,.88)'
      ctx.beginPath()
      ctx.roundRect(x - width / 2, y - height / 2, width, height, 6)
      ctx.fill()
      ctx.font = roomFont(label)
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#203f49'
      const lines = label.text.split('\n')
      lines.forEach((line, n) => ctx.fillText(line, x, y + (n - (lines.length - 1) / 2) * ((label.size ?? 11) + 2)))
    })
    ctx.globalAlpha = 1
    if (camera.zoom >= ROOMS_FROM) {
      const reach = Math.min(44, 2.2 * camera.zoom)
      for (const { id, x, y, point } of seen) hits.push({ x, y, text: id, point, reach: [reach, reach], middle: true })
    }
    if (fading) change()
  }
  /** A label under the pointer, or else the room whose middle is nearest to it. */
  function hitAt(x: number, y: number) {
    const near = hits.filter((t) => {
      const [across, down] = t.reach ?? [shown ? 32 : 45, 14]
      return Math.abs(t.x - x) < across && Math.abs(t.y - y) < down
    })
    const away = (t: (typeof hits)[number]) => Math.hypot(t.x - x, t.y - y)
    return near.find((t) => !t.middle) ?? near.sort((a, b) => away(a) - away(b))[0]
  }
  function liftButtons(floor: F) {
    liftLayer.replaceChildren()
    return (options.floors[floor].lifts ?? []).map((lift) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'scene-lift'
      const caption = lift.name + (lift.uncertain ? ' · Check service' : '')
      button.setAttribute('aria-label', caption)
      button.setAttribute('aria-expanded', 'false')
      button.dataset.uncertain = String(!!lift.uncertain)
      button.textContent = '↑↓'
      const detail = document.createElement('span')
      detail.textContent = caption
      button.append(detail)
      button.addEventListener('click', () => {
        button.focus({ preventScroll: true })
        button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'))
      })
      button.addEventListener('blur', () => button.setAttribute('aria-expanded', 'false'))
      button.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') button.setAttribute('aria-expanded', 'false')
      })
      button.hidden = true
      liftLayer.append(button)
      return {
        button,
        point: [lift.x / 1000, lift.y / 1000, lift.z / 1000] as Point,
      }
    })
  }
  let lifts = liftButtons(level)
  function paint() {
    if (!shell || disposed) return
    shown = !!active && (plan || camera.zoom >= fitScale * 1.5)
    shell.object.visible = !shown
    if (active) active.object.visible = shown
    const current = shown && active ? active : shell
    host.dataset.layer = shown ? 'interior' : 'outline'
    viewport.render()
    ctx.clearRect(0, 0, w, h)
    hits = []
    // Keep lifts visible one zoom earlier than the room numbers. The
    // graph locations are door-side lobbies, not physical shaft volumes.
    const liftPositions: number[][] = []
    for (const { button, point } of lifts) {
      const [a, b] = project(point)
      button.hidden =
        !shown || camera.zoom < Math.min(3, Math.min(w, h) / 115) || a < 14 || b < 14 || a > w - 14 || b > h - 14
      if (button.hidden) continue
      button.style.transform = 'translate(' + Math.round(a - 14) + 'px,' + Math.round(b - 14) + 'px)'
      button.style.setProperty('--shift', Math.max(0, Math.min(w - 180, a - 90)) - a + 14 + 'px')
      button.classList.toggle('below', b < 60)
      liftPositions.push([a, b])
    }
    if (shown && active && options.roomLabels) drawRooms(options.roomLabels, active, liftPositions)
    else if (!shown || camera.zoom >= Math.min(7, Math.min(w, h) / 80)) {
      for (const [n, x, y, z] of current.labels) {
        const point: Point = [x / 1000, y / 1000, z / 1000]
        const [a, b] = project(point)
        if (a < 15 || a > w - 15 || b < 8 || b > h - 8) continue
        // At phone scale two neighbouring buildings can project onto the
        // same row. Move a callout by at most one row and keep its real
        // anchor for zoom. Place numbers keep their floor anchors.
        const nearTools = layout === 'overlay' && w < 768 && b > h - 438 && b < h - 176
        const left = shown ? a : Math.max(46, Math.min(w - (nearTools ? 107 : 46), a))
        const besideLift = shown && liftPositions.some(([x, y]) => Math.abs(x - left) < 49 && Math.abs(y - b) < 26)
        // At close range, give adjacent door and reception numbers a
        // second row with a leader instead of losing the later one.
        const roomRows = besideLift ? [b - 30, b + 30] : [b]
        if (!besideLift && camera.zoom >= 16) roomRows.push(b + 27, b - 27)
        const row = (shown ? roomRows : [b, b - 29, b + 29]).find(
          (v) =>
            v >= 8 &&
            v <= h - 8 &&
            !liftPositions.some(([x, y]) => Math.abs(x - left) < 49 && Math.abs(y - v) < 26) &&
            !hits.some((t) => Math.abs(t.x - left) < (shown ? 68 : 92) && Math.abs(t.y - v) < (shown ? 23 : 28)),
        )
        if (row === undefined) continue
        if (row !== b || left !== a) {
          ctx.beginPath()
          ctx.moveTo(a, b)
          ctx.lineTo(left, row)
          ctx.lineWidth = 1.5
          ctx.strokeStyle = '#496574'
          ctx.stroke()
        }
        drawText(shown ? n : 'Building ' + n, left, row, !shown)
        hits.push({ x: left, y: row, text: n, point })
      }
    }
    // Captions never enter the hit list, search or route directory.
    if (shown && camera.zoom >= Math.min(6, Math.min(w, h) / 80)) {
      for (const note of options.floors[level].notes ?? []) {
        const cutaway = note.type === 'cutaway'
        const [a, b] = project([note.x / 1000, note.y / 1000, note.z / 1000])
        const radius = cutaway ? 76 : 32
        if (a < radius || a > w - radius) continue
        const row = (cutaway ? [b, b - 23, b + 23] : [b, b - 24, b + 24]).find(
          (v) =>
            v >= 12 &&
            v <= h - 12 &&
            !hits.some((t) => Math.abs(t.x - a) < radius + 32 && Math.abs(t.y - v) < 24) &&
            !liftPositions.some(([x, y]) => Math.abs(x - a) < radius + 19 && Math.abs(y - v) < 27),
        )
        if (row !== undefined) drawText(note.text, a, row, false)
      }
    }
    if (shown && selected) {
      const [x, y] = project(anchor()!)
      ctx.strokeStyle = '#00629d'
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.roundRect(x - 35, y - 13, 70, 26, 8)
      ctx.stroke()
      drawText(selected.number, x, y, true)
    }
    if (journey && shown) {
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      for (const segment of journey.segments)
        segment.forEach((p, i) => {
          const [a, b] = project(p)
          if (i === 0) ctx.moveTo(a, b)
          else ctx.lineTo(a, b)
        })
      ctx.lineWidth = 6
      ctx.strokeStyle = '#fff'
      ctx.stroke()
      ctx.lineWidth = 3.5
      ctx.strokeStyle = '#073bb9'
      ctx.stroke()
      if (step?.pointsFeet.length) {
        ctx.beginPath()
        for (const point of step.pointsFeet) {
          const [x, y] = project(routePoint(point, level))
          ctx.lineTo(x, y)
        }
        ctx.lineWidth = 6
        ctx.strokeStyle = '#0088eb'
        ctx.stroke()
        const [x, y] = project(routePoint(step.pointsFeet[0], level))
        ctx.beginPath()
        ctx.arc(x, y, 15, 0, Math.PI * 2)
        ctx.lineWidth = 3
        ctx.stroke()
      }
      for (const stop of journey.stops) {
        const [x, y] = project(stop.point)
        if (stop.label.length > 1) {
          drawText(stop.label, x, y, true)
          continue
        }
        ctx.beginPath()
        ctx.arc(x, y, 11, 0, Math.PI * 2)
        ctx.fillStyle = stop.label === 'A' ? '#00665b' : '#9c3155'
        ctx.fill()
        ctx.lineWidth = 2
        ctx.strokeStyle = '#fff'
        ctx.stroke()
        ctx.font = '700 12px system-ui'
        ctx.fillStyle = '#fff'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(stop.label, x, y)
      }
    }
  }
  function change() {
    if (disposed || frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      paint()
    })
  }
  const usable = () => ({
    width: layout === 'overlay' && w >= 768 ? w - 374 : w,
    height: layout === 'overlay' && w < 768 ? h - 246 : h,
  })
  /** The host supplies the orientation best suited to its drawing, or the one its visitor stands in. */
  function ownAzimuth() {
    if (turned !== undefined) return azimuthOf(turned)
    const { width, height } = usable()
    return (width > height * 1.1 ? options.bearing?.landscape : options.bearing?.portrait) ?? 0
  }
  /** Back to that orientation, after a walk or a visitor turned the view. */
  const turnBack = () =>
    viewport.move(
      { target: controls.target.clone(), zoom: camera.zoom, tilt: controls.getPolarAngle(), azimuth: ownAzimuth() },
      0,
    )
  function fit() {
    if (!shell) return
    const { width, height } = usable()
    const angle = ownAzimuth()
    fitScale =
      viewport.frame(shell.object.geometry, {
        width: Math.max(1, width - 68),
        height: Math.max(1, height - 70),
        offset: new THREE.Vector3(650 * Math.sin(angle), 680, 650 * Math.cos(angle)),
      }) * 0.91
    fitScale = Math.max(0.15, fitScale)
    controls.minZoom = fitScale * 0.75
    controls.maxZoom = Math.max(42, fitScale * 24)
    focus(controls.target, fitScale)
  }
  let bottomInset = 0
  const topInset = 112 // Mode switch and level picker on a phone.
  function frameMap() {
    if (!w || !h) return
    // Keep camera projection, canvas labels and ray picks in the same frame.
    const shift = bottomInset > 0 ? Math.max(70, (bottomInset - topInset) / 2) : 24
    if (layout === 'overlay') camera.setViewOffset(w, h, w >= 768 ? -178 : 0, w >= 768 ? 0 : shift, w, h)
    camera.updateProjectionMatrix()
    change()
  }
  function resize() {
    const old = w
    w = host.clientWidth
    h = host.clientHeight
    if (!w || !h) return
    const scale = Math.min(window.devicePixelRatio, 2)
    viewport.resize(w, h, scale)
    overlay.width = w * scale
    overlay.height = h * scale
    ctx.setTransform(scale, 0, 0, scale, 0, 0)
    frameMap()
    if (layout === 'docked' && journey && !step) focusJourney()
    if (
      old &&
      (!shown || (plan && camera.zoom <= fitScale * 1.01)) &&
      !journey &&
      !reveal &&
      camera.zoom < fitScale * 1.5
    )
      fit()
    change()
  }
  function focusJourney() {
    journey = route ? floorJourney(route, level, projection) : undefined
    distances = new Map()
    // A followed step moves the camera itself, once its floor is here.
    if (!shell || !journey || guide) {
      change()
      return
    }
    const points = [...journey.segments.flat(), ...journey.stops.map((s) => s.point)].map(
      (p) => new THREE.Vector3(...p),
    )
    if (points.length === 0) {
      change()
      return
    }
    const box = new THREE.Box3().setFromPoints(points),
      span = box.getSize(new THREE.Vector3()).length()
    const available = layout === 'overlay' && w < 768 ? Math.max(150, h - bottomInset - topInset) : h
    focus(
      box.getCenter(new THREE.Vector3()),
      Math.max(fitScale * 1.65, (Math.min(w, available) * 0.72) / Math.max(24, span)),
    )
  }
  /** Frames a step between the host's cards, the way it goes pointing up the screen. */
  function follow(value: Step, { plan: above, top = 0, bottom = 0, ms = 600, bearing }: IndoorGuide<F>) {
    const points = value.pointsFeet.map((p) => new THREE.Vector3(...routePoint(p, level)))
    if (!points.length) return
    const way = points.at(-1)!.clone().sub(points[0])
    const azimuth =
      bearing !== undefined
        ? azimuthOf(bearing)
        : Math.hypot(way.x, way.z) > 1
          ? facing(way.x, way.z)
          : Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z)
    const up = new THREE.Vector3(-Math.sin(azimuth), 0, -Math.cos(azimuth))
    const right = new THREE.Vector3(Math.cos(azimuth), 0, -Math.sin(azimuth))
    const along = points.map((p) => p.dot(up))
    const across = points.map((p) => p.dot(right))
    const middle = (all: number[]) => (Math.min(...all) + Math.max(...all)) / 2
    const span = (all: number[]) => Math.max(...all) - Math.min(...all)
    const room = Math.max(120, h - top - bottom)
    // Enough around a short step to see where it is; never so far out that the rooms are hidden.
    const zoom = Math.max(
      fitScale * 1.6,
      Math.min(
        (room * 0.7) / Math.max(above ? 26 : 40, span(along)),
        (w * 0.7) / Math.max(above ? 14 : 22, span(across)),
      ),
    )
    const tilt = above ? 1e-6 : 0.9
    const target = up
      .clone()
      .multiplyScalar(middle(along) - (bottom - top) / 2 / (zoom * Math.cos(tilt)))
      .addScaledVector(right, middle(across))
    target.y = points[0].y
    plan = above
    canvas.setAttribute('aria-label', plan ? labels.plan : labels.scene)
    viewport.move({ target, zoom, tilt, azimuth }, ms)
  }
  function focusSelection() {
    if (!shell) return
    if (guide && step) return follow(step, guide)
    if (selected) {
      focus(new THREE.Vector3(...anchor()!), Math.max(fitScale * 3, Math.min(w, h) / 25, 16))
    } else if (building) {
      const label = shell.labels.find(([id]) => id === building)
      if (label)
        focus(new THREE.Vector3(label[1] / 1000, 2, label[3] / 1000), Math.max(fitScale * 2.2, Math.min(w, h) / 75))
    } else if (step?.pointsFeet.length) {
      const points = step.pointsFeet.map((p) => new THREE.Vector3(...routePoint(p, level)))
      const box = new THREE.Box3().setFromPoints(points)
      focus(
        box.getCenter(new THREE.Vector3()),
        Math.max(fitScale * 1.75, (Math.min(w, h) * 0.65) / Math.max(18, box.getSize(new THREE.Vector3()).length())),
      )
    }
  }
  function showDrawing(d: Drawing) {
    active = d
    d.mode(steps)
    scene.add(d.object)
    if (reveal && !journey?.segments.length && !journey?.stops.length) {
      const box = d.object.geometry.boundingBox!
      const t = controls.target
      if (camera.zoom < fitScale * 1.5 || t.x < box.min.x || t.x > box.max.x || t.z < box.min.z || t.z > box.max.z) {
        const span = box.getSize(new THREE.Vector3()).length()
        focus(box.getCenter(new THREE.Vector3()), Math.max(fitScale * 1.55, (Math.min(w, h) * 0.83) / span))
      }
    }
    if (route) focusJourney()
    focusSelection()
    reveal = false
    // Warm vertex/index buffers without ever showing both layers on screen.
    shell!.object.visible = false
    d.object.visible = true
    viewport.warm()
    paint()
    notify('ready')
  }
  function keep(id: F, drawing: Drawing) {
    cache.get(id)?.dispose()
    cache.delete(id)
    while (cache.size >= Math.max(2, ahead.size)) {
      const victim = [...cache.keys()].find((f) => f !== level && !ahead.has(f)) ?? cache.keys().next().value!
      cache.get(victim)!.dispose()
      cache.delete(victim)
    }
    cache.set(id, drawing)
  }
  /** The floors of a followed trip are read before they are reached, so a lift does not open on nothing. */
  let ahead: ReadonlySet<F> = new Set()
  let reading: AbortController | undefined
  function prepare(floors: ReadonlySet<F>) {
    reading?.abort()
    const current = (reading = new AbortController())
    ahead = floors
    for (const id of floors) {
      if (cache.has(id) || id === level) continue
      void options
        .loadDrawing(id, current.signal)
        .then((data) => {
          if (!current.signal.aborted && !disposed && !cache.has(id)) keep(id, createMesh(data))
        })
        // It is asked for again, with its own notice, when it is needed.
        .catch(() => {})
    }
  }
  function load(id: F | null) {
    request?.abort()
    const current = new AbortController()
    request = current
    void options
      .loadDrawing(id, current.signal)
      .then((data) => {
        if (current.signal.aborted || disposed) return
        const drawing = createMesh(data)
        if (id === null) {
          shell = drawing
          scene.add(drawing.object)
          fit()
          paint()
          onOutline?.(data)
          // Wait for a real frame before beginning the floor download, even when
          // both binaries and the module are already in the HTTP cache.
          firstFrame = requestAnimationFrame(() => {
            firstFrame = requestAnimationFrame(() => {
              if (!disposed) {
                firstFrame = 0
                notify('loading')
                load(level)
              }
            })
          })
        } else {
          keep(id, drawing)
          showDrawing(drawing)
        }
      })
      .catch(() => {
        if (!current.signal.aborted && !disposed) notify('failed')
      })
  }
  function setFloor(id: F) {
    if (!Object.hasOwnProperty.call(options.floors, id)) throw new Error('Unknown floor')
    selected = undefined
    building = undefined
    step = undefined
    level = id
    lifts = liftButtons(level)
    reveal = true
    if (!shell || firstFrame) return

    request?.abort()
    request = undefined
    if (active) scene.remove(active.object)
    active = undefined
    focusJourney()
    const cached = cache.get(id)
    if (cached) showDrawing(cached)
    else {
      paint()
      notify('loading')
      load(id)
    }
  }
  let down = [0, 0]
  const start = (e: PointerEvent) => {
    down = [e.clientX, e.clientY]
  }
  function click(e: MouseEvent) {
    if (Math.hypot(down[0] - e.clientX, down[1] - e.clientY) > 5) return
    const hit = hitAt(e.offsetX, e.offsetY)
    if (hit && shown) select(hit.text)
    if (shown) return
    const point = hit ? new THREE.Vector3(...hit.point) : shell && viewport.pick(shell.object, e.offsetX, e.offsetY)
    if (point) {
      if (hit) onBuilding(hit.text)
      reveal = false
      point.y = 2
      focus(point, Math.max(fitScale * 2.2, Math.min(w, h) / 75))
    }
  }
  function pointer(e: PointerEvent) {
    const on = !!hitAt(e.offsetX, e.offsetY)
    if (on !== hovered) {
      canvas.style.cursor = on ? 'pointer' : 'grab'
      hovered = on
    }
  }
  resize()
  const watcher = new ResizeObserver(resize)
  watcher.observe(host)
  canvas.addEventListener('pointerdown', start)
  canvas.addEventListener('click', click)
  canvas.addEventListener('pointermove', pointer)
  notify('outline')
  load(null)
  return {
    setSheetHeight(height: number) {
      if (height === bottomInset) return
      bottomInset = height
      frameMap()
      if (route && !step) focusJourney()
    },
    setPlan(value: boolean) {
      if (plan === value) return
      plan = value
      canvas.setAttribute('aria-label', plan ? labels.plan : labels.scene)
      if (guide && step) {
        guide = { ...guide, plan }
        follow(step, guide)
        return
      }
      viewport.setPlan(plan, 0.76)
      if (shell && camera.zoom <= fitScale * 1.01) fit()
    },
    /**
     * Puts a direction at the top of the view, in degrees clockwise from the top of the drawing, such as the way
     * somebody at a fixed screen faces. Left out, the drawing's own. Called again, it undoes a visitor's turning.
     */
    setBearing(value?: number) {
      if (value !== undefined && !Number.isFinite(value)) throw new RangeError('Expected a bearing in degrees.')
      turned = value
      if (!shell || (guide && step)) return
      if (camera.zoom <= fitScale * 1.01) fit()
      else turnBack()
    },
    focusPlace(number: string, coordinates: number[]) {
      building = undefined
      selected = { number, anchor: [coordinates[0], 1, coordinates[1]] }
      focusSelection()
    },

    focusBuilding(id: string) {
      selected = undefined
      building = id
      focusSelection()
    },
    focusStep(value?: Step, how?: IndoorGuide<F>) {
      step = value
      guide = value && how
      if (value) focusSelection()
      else focusJourney()
    },
    fit() {
      building = undefined
      step = undefined
      selected = undefined
      reveal = false
      fit()
    },
    setFloor,
    zoom(factor: number) {
      reveal = false
      focus(controls.target, camera.zoom * factor)
    },
    tilt: viewport.tiltBy,
    setSteps(value: boolean) {
      steps = value
      active?.mode(value)
      change()
    },
    /** Reads a trip's floors ahead and leaves the camera to `focusStep`. */
    follow(how?: IndoorGuide<F>) {
      const followed = guide
      guide = how
      if (how && route && !ahead.size) prepare(new Set(route.nodes.map((n) => projection.floorOf(n.levelId))))
      if (how || !followed) return
      ahead = new Set()
      // The view a trip turned goes back to the drawing's own.
      viewport.setPlan(plan, 0.76)
      turnBack()
    },
    setRoute(value: IndoorRouteShape | undefined) {
      if (guide && value && value === route) return
      selected = undefined
      building = undefined
      step = undefined
      route = value
      ahead = new Set()
      if (guide && value) prepare(new Set(value.nodes.map((n) => projection.floorOf(n.levelId))))
      focusJourney()
    },
    retry() {
      if (shell) setFloor(level)
      else {
        notify('outline')
        load(null)
      }
    },
    dispose() {
      disposed = true
      cancelAnimationFrame(frame)
      cancelAnimationFrame(firstFrame)
      watcher.disconnect()
      request?.abort()
      reading?.abort()
      shell?.dispose()
      for (const d of cache.values()) d.dispose()
      canvas.removeEventListener('pointerdown', start)
      canvas.removeEventListener('click', click)
      canvas.removeEventListener('pointermove', pointer)
      viewport.dispose()
      overlay.remove()
      liftLayer.remove()
    },
  }
}

export { createIndoorVisitor, type IndoorVisitorOptions, type IndoorDirections } from './controls.js'
