// SPDX-License-Identifier: Apache-2.0
// Adapted from the OpenIndoorMaps visitor. Uses an injected directory,
// drawing source and abortable routing service for any string floor IDs.
import type { IndoorProfile } from './accessibility.js'
import type { IndoorDirectory, IndoorPlace } from './directory.js'
import type { IndoorDrawing } from './geometry.js'
import { indoorOverview, type IndoorProjection, type IndoorRouteShape } from './floors.js'
import type { IndoorGuide, IndoorRoomLabels, IndoorSceneStatus, createIndoorScene } from './rendering.js'
import { selectIndoorJourney } from './journey.js'

/** Metres across the ground along a step. */
const walked = (points: number[][]) =>
  points.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - points[i][0], y - points[i][1]), 0) * 0.3048

export interface IndoorDirections {
  path: IndoorRouteShape
  warnings: string[]
  instructions: { levelId: number; message: string; pointsFeet: number[][] }[]
  metres: number
}
type ShownStep = Pick<IndoorDirections['instructions'][number], 'levelId' | 'pointsFeet'>
export interface IndoorVisitorOptions<F extends string> {
  directory: IndoorDirectory<IndoorPlace<F>>
  initial: F
  floors: readonly F[]
  projection: IndoorProjection<F>
  label: (place: IndoorPlace<F>) => string
  buildingFloor?: (building: string, current: F) => F
  createView: (
    host: HTMLElement,
    initial: F,
    notify: (status: IndoorSceneStatus) => void,
    select: (number: string) => void,
    onBuilding: (id: string) => void,
    layout: 'docked',
    onOutline?: (drawing: IndoorDrawing) => void,
    roomLabels?: IndoorRoomLabels<F>,
  ) => ReturnType<typeof createIndoorScene<F>>
  directions: (from: string, to: string, mode: IndoorProfile, signal: AbortSignal) => Promise<IndoorDirections>
  /** Trusted stylesheet provided by the embedding application. */
  style?: string
}

export function createIndoorVisitor<F extends string>(options: IndoorVisitorOptions<F>) {
  const { directory, projection, floors } = options
  if (!floors.includes(options.initial)) throw new Error('Unknown initial floor')
  function place(key: string) {
    const p = directory.get(key)
    if (!p) throw new Error('Unknown indoor destination.')
    return p
  }
  return {
    version: 2 as const,
    directory,
    floors,
    selectIndoorJourney,
    mount(
      host: HTMLElement,
      notify: (status: IndoorSceneStatus) => void,
      select: (place: IndoorPlace<F>) => void,
      onFloor: (floor: F) => void,
      onOutline?: (drawing: IndoorDrawing) => void,
      roomLabels?: IndoorRoomLabels<F>,
    ) {
      let floor = options.initial
      function visitBuilding(id: string) {
        if (options.buildingFloor) setFloor(options.buildingFloor(id, floor))
      }
      const view = options.createView(
        host,
        floor,
        notify,
        (number) => {
          const selected = directory.pick(number, floor)
          if (selected) select(selected)
        },
        visitBuilding,
        'docked',
        onOutline,
        roomLabels,
      )
      const style = document.createElement('style')
      if (options.style) {
        style.textContent = options.style
        host.append(style)
      }
      host.classList.add('scene-viewport')
      function setFloor(next: F) {
        if (next === floor) return
        if (!floors.includes(next)) throw new Error('Unknown floor')
        view.setFloor(next)
        floor = next
        onFloor(next)
      }
      /** With a guide the camera travels to the step, facing the way it goes. */
      function shown(path: IndoorRouteShape, steps: readonly ShownStep[]) {
        return (index?: number, guide?: IndoorGuide<F>) => {
          const step = index === undefined ? undefined : steps[index]
          view.follow(step && guide)
          view.setRoute(path)
          setFloor((step && guide?.floor) ?? projection.floorOf(step?.levelId ?? path.nodes[0].levelId))
          if (step) view.focusStep(step, guide)
        }
      }
      return {
        setFloor,
        setPlan: view.setPlan,
        setBearing: view.setBearing,
        setSteps: view.setSteps,
        zoom: view.zoom,
        tilt: view.tilt,
        fit: view.fit,
        retry: view.retry,
        focusBuilding(id: string) {
          visitBuilding(id)
          view.focusBuilding(id)
        },
        focus(key: string) {
          const p = place(key)
          setFloor(p.floor)
          view.focusPlace(options.label(p), p.local)
        },
        /** Shows a walk that was worked out elsewhere, such as one under rules the visitor does not know. */
        drawRoute(path: IndoorRouteShape, steps: readonly ShownStep[]) {
          if (!path.nodes.length || path.nodes.length !== path.edges.length + 1)
            throw new Error('Invalid indoor route shape')
          return { show: shown(path, steps) }
        },
        clearRoute() {
          view.follow(undefined)
          view.setRoute(undefined)
        },
        async directions(from: string, to: string, profile: IndoorProfile, signal: AbortSignal) {
          signal.throwIfAborted()
          const { path, warnings, instructions, metres } = await options.directions(
            place(from).key,
            place(to).key,
            profile,
            signal,
          )
          signal.throwIfAborted()
          return {
            line: indoorOverview(path, projection),
            metres,
            warnings,
            steps: instructions.map((s) => ({
              floor: projection.floorOf(s.levelId),
              message: s.message,
              metres: walked(s.pointsFeet),
            })),
            show: shown(path, instructions),
          }
        },
        dispose() {
          view.dispose()
          style.remove()
          host.classList.remove('scene-viewport')
        },
      }
    },
  }
}
