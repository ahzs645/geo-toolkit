import type * as MapLibreGL from 'maplibre-gl'

/**
 * Brings a map through the loss of its graphics context, which a phone short of memory takes from a page.
 *
 * MapLibre keeps its own sources and layers and builds them again on the new context, but it leaves out every custom
 * layer, and nothing tells the components that added them. So the layers come off at the loss, while the map still has
 * a style to take them from, and go on again after the next `style.load`, as for a change of style.
 *
 * Two things more:
 * - The view. Without its terrain for that moment, MapLibre takes the ground to be at sea level. A drag or pinch that
 *   ends then moves the map's centre and zoom to suit, hundreds of metres away where the ground is high.
 * - A second loss before the style is built again. MapLibre has no style to save then and would stay empty.
 */
export interface ContextLossWatch {
  /** The context is gone now, though its event may not have arrived. Nothing can be added to the map. */
  isLost(): boolean
  /** The layers are back. Puts the map where it was at the loss, if it is no longer there. */
  settle(): void
  stop(): void
}

export interface ContextLossOptions {
  /** Take the layers off the map before this returns: MapLibre destroys the style straight after. */
  takeLayersOff: () => void
  /** The style the map should have, for a loss before the first one loaded. */
  style: () => string | MapLibreGL.StyleSpecification | null
}

type View = { center: [number, number]; zoom: number; bearing: number; pitch: number }

type LossMap = Pick<
  MapLibreGL.Map,
  'on' | 'off' | 'getCanvas' | 'getStyle' | 'setStyle' | 'getCenter' | 'getZoom' | 'getBearing' | 'getPitch' | 'jumpTo'
>

function viewOf(map: LossMap): View {
  const { lng, lat } = map.getCenter()
  return { center: [lng, lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() }
}

const same = (a: View, b: View) =>
  Math.abs(a.center[0] - b.center[0]) < 1e-9 &&
  Math.abs(a.center[1] - b.center[1]) < 1e-9 &&
  Math.abs(a.zoom - b.zoom) < 1e-6 &&
  Math.abs(a.bearing - b.bearing) < 1e-6 &&
  Math.abs(a.pitch - b.pitch) < 1e-6

export function watchContextLoss(map: LossMap, { takeLayersOff, style }: ContextLossOptions): ContextLossWatch {
  const canvas = map.getCanvas()
  let view: View | undefined
  let kept: MapLibreGL.StyleSpecification | undefined
  let unsaved = false
  const lost = () => {
    // A second loss before the layers are back keeps the first view: the one since may already be wrong.
    view ??= viewOf(map)
    takeLayersOff()
    const now = map.getStyle() as MapLibreGL.StyleSpecification | undefined
    unsaved = !now
    kept = now ?? kept
  }
  const restored = () => {
    const next = unsaved && (kept ?? style())
    unsaved = false
    if (next) map.setStyle(next, { diff: false })
  }
  // Captured, so it runs before MapLibre's own listener on the canvas.
  canvas.addEventListener('webglcontextlost', lost, true)
  map.on('webglcontextrestored', restored)
  return {
    isLost: () => !!(canvas.getContext('webgl2') as WebGL2RenderingContext | null)?.isContextLost(),
    settle() {
      const before = view
      view = undefined
      kept = undefined
      if (before && !same(before, viewOf(map))) map.jumpTo(before)
    },
    stop() {
      canvas.removeEventListener('webglcontextlost', lost, true)
      map.off('webglcontextrestored', restored)
    },
  }
}
