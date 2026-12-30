import { describe, expect, it, vi } from 'vitest'
import { watchContextLoss } from './map-context-loss.js'

const STYLE = { version: 8, sources: {}, layers: [] }

/** Loses and restores its context as MapLibre does: the style goes at the loss and comes back if there was one to save. */
function fakeMap() {
  // As a browser does it, and Node's EventTarget does not: captured listeners run first.
  const captured = new Set<() => void>()
  const canvas = {
    addEventListener: (_type: string, listener: () => void, capture: boolean) =>
      void (capture && captured.add(listener)),
    removeEventListener: (_type: string, listener: () => void, capture: boolean) =>
      void (capture && captured.delete(listener)),
    getContext: () => ({ isContextLost: () => gone }),
  }
  let gone = false
  let style: object | undefined = STYLE
  let saved: object | undefined
  const order: string[] = []
  const restoredListeners = new Set<() => void>()
  const view = { center: [-122.81, 53.89] as [number, number], zoom: 18.6, bearing: 10, pitch: 38 }
  const map = {
    on: (_type: string, listener: () => void) => void restoredListeners.add(listener),
    off: (_type: string, listener: () => void) => void restoredListeners.delete(listener),
    getCanvas: () => canvas,
    getStyle: () => style,
    setStyle: vi.fn((next: object) => (style = next)),
    getCenter: () => ({ lng: view.center[0], lat: view.center[1] }),
    getZoom: () => view.zoom,
    getBearing: () => view.bearing,
    getPitch: () => view.pitch,
    jumpTo: vi.fn((next: typeof view) => Object.assign(view, next)),
  }
  const watch = watchContextLoss(map as never, {
    takeLayersOff: () => void order.push(style ? 'layers off' : 'layers off without a style'),
    style: () => 'requested.json',
  })
  return {
    map,
    view,
    watch,
    order,
    styleNow: () => style,
    lose() {
      gone = true
      captured.forEach((listener) => listener())
      order.push('style destroyed')
      saved = style
      style = undefined
    },
    /** `loading`: the style is not built yet when the next thing happens. */
    restore(loading = false) {
      gone = false
      style = loading ? undefined : saved
      restoredListeners.forEach((listener) => listener())
    },
    unloaded() {
      style = undefined
    },
  }
}

describe('watchContextLoss', () => {
  it('takes the layers off before MapLibre destroys the style they are on', () => {
    const { lose, restore, watch, order, map } = fakeMap()
    expect(watch.isLost()).toBe(false)
    lose()
    expect(watch.isLost()).toBe(true)
    expect(order).toEqual(['layers off', 'style destroyed'])
    restore()
    expect(watch.isLost()).toBe(false)
    expect(map.setStyle).not.toHaveBeenCalled()
  })

  it('gives the style back when a second loss came before it was built again', () => {
    const { lose, restore, map, styleNow } = fakeMap()
    lose()
    restore(true)
    lose()
    restore()
    expect(map.setStyle).toHaveBeenCalledOnce()
    expect(styleNow()).toBe(STYLE)
  })

  it('asks for the style again when the first one had not loaded', () => {
    const { lose, restore, unloaded, styleNow } = fakeMap()
    unloaded()
    lose()
    restore()
    expect(styleNow()).toBe('requested.json')
  })

  it('goes back to the view of the first loss when the map moved without its ground', () => {
    const { map, view, lose, restore, watch } = fakeMap()
    lose()
    Object.assign(view, { center: [-122.8123, 53.8965], zoom: 15.6 })
    lose()
    restore()
    watch.settle()
    expect(map.jumpTo).toHaveBeenCalledOnce()
    expect(view).toEqual({ center: [-122.81, 53.89], zoom: 18.6, bearing: 10, pitch: 38 })
  })

  it('leaves a map that stayed where it was alone, so a drag goes on', () => {
    const { map, lose, restore, watch } = fakeMap()
    lose()
    restore()
    watch.settle()
    expect(map.jumpTo).not.toHaveBeenCalled()
  })

  it('does nothing for an ordinary change of style, or once stopped', () => {
    const { map, view, lose, watch, order } = fakeMap()
    view.zoom = 12
    watch.settle()
    watch.stop()
    lose()
    expect(order).toEqual(['style destroyed'])
    expect(map.jumpTo).not.toHaveBeenCalled()
  })
})
