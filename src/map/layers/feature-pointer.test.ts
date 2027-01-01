import type { Map as MapLibreMap } from 'maplibre-gl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_MAP_FEATURE_CLICK_EVENT } from '../../workspace/workspace-events.js'
import { registerMapInteractions } from '../map-context.js'
import { attachFeaturePointer } from './feature-pointer.js'

const popups = vi.hoisted(() => new Set<string>())
vi.mock('maplibre-gl', () => ({
  Popup: class {
    html = ''
    setLngLat() {
      return this
    }
    setHTML(value: string) {
      popups.delete(this.html)
      this.html = value
      return this
    }
    getElement() {
      return { querySelector: () => null }
    }
    on(_event: string, callback: () => void) {
      this.onClose = callback
    }
    onClose?: () => void
    addTo() {
      popups.add(this.html)
      return this
    }
    remove() {
      popups.delete(this.html)
      this.onClose?.()
    }
  },
}))

function fixture() {
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('window', new EventTarget())
  const canvas = Object.assign(new EventTarget(), { style: { cursor: '' } })
  const listeners = new Map<string, Set<(event: unknown) => void>>()
  const source = {}
  const state = new Map<string, Record<string, unknown>>()
  function zoom() {
    let enabled = true
    return {
      isEnabled: () => enabled,
      disable: () => {
        enabled = false
      },
      enable: () => {
        enabled = true
      },
    }
  }
  const target = {
    getContainer: () => ({ ownerDocument: { defaultView: window } }),
    getCanvas: () => canvas,
    getSource: vi.fn(() => source),
    getStyle: vi.fn((): object | undefined => ({})),
    isMoving: vi.fn(() => false),
    boxZoom: zoom(),
    doubleClickZoom: zoom(),
    getFeatureState: ({ id }: { id: string }) => state.get(String(id)) ?? {},
    setFeatureState: vi.fn(({ id }: { id: string }, values: Record<string, unknown>) => {
      state.set(String(id), { ...state.get(String(id)), ...values })
    }),
    removeFeatureState: vi.fn(({ id }: { id: string }, key: string) => {
      delete state.get(String(id))![key]
    }),
    on: (event: string, ...args: Array<(event: unknown) => void>) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)!.add(args[args.length - 1])
    },
    off: (event: string, ...args: Array<(event: unknown) => void>) => {
      const handlers = listeners.get(event)!
      expect(handlers.delete(args[args.length - 1])).toBe(true)
      if (!handlers.size) listeners.delete(event)
    },
  }
  function emit(name: string, properties: Record<string, unknown> = {}, buttons = 0) {
    const originalEvent = Object.assign(new Event('click', { cancelable: true }), { buttons, shiftKey: true })
    listeners
      .get(name)
      ?.forEach((listener) => listener({ features: [{ properties }], lngLat: { lng: -100, lat: 50 }, originalEvent }))
    return originalEvent
  }
  return { map: target as unknown as MapLibreMap, target, canvas, emit, listeners }
}

afterEach(() => {
  vi.unstubAllGlobals()
  popups.clear()
})

describe('shared marker, fill and extrusion interactions', () => {
  it('dispatches a tap without prior hover using the current property and callback', () => {
    const f = fixture()
    const workspace = new EventTarget()
    const onMobile = vi.fn()
    workspace.addEventListener(MOBILE_MAP_FEATURE_CLICK_EVENT, onMobile)
    const unregister = registerMapInteractions(f.map, workspace)
    const initial = vi.fn()
    const current = vi.fn()
    const pointer = attachFeaturePointer(f.map, 'circle', { idProperty: 'id', onFeatureClick: initial })
    pointer.update({ idProperty: 'code', onFeatureClick: current })
    expect(f.emit('click', { id: 1 }).defaultPrevented).toBe(false)
    const feature = { id: 1, code: 0 }
    expect(f.emit('click', feature).defaultPrevented).toBe(true)
    expect(current).toHaveBeenCalledWith('0', expect.objectContaining({ shiftKey: true, lngLat: [-100, 50] }), feature)
    expect(initial).not.toHaveBeenCalled()
    expect(onMobile).toHaveBeenCalledOnce()
    pointer.dispose()
    unregister()
    expect(f.listeners.size).toBe(0)
  })

  it('dismisses the circle tooltip during a drag, on blur and when opening a click popup', () => {
    const f = fixture()
    const pointer = attachFeaturePointer(f.map, 'circle', {
      idProperty: 'id',
      hoverHtml: () => 'hover',
      clickHtml: () => 'click',
    })
    f.emit('mousemove', { id: 1 })
    expect(popups.has('hover')).toBe(true)
    f.emit('mousemove', { id: 1 }, 1)
    expect(popups.size).toBe(0)
    f.emit('mousemove', { id: 1 })
    window.dispatchEvent(new Event('blur'))
    expect(popups.size).toBe(0)
    f.emit('mousemove', { id: 1 })
    f.emit('click', { id: 1 })
    expect([...popups]).toEqual([expect.stringContaining('>click<button')])
    pointer.dispose()
    expect(popups.size).toBe(0)
    expect(f.target.setFeatureState).not.toHaveBeenCalled()
    expect(f.canvas.style.cursor).toBe('')
  })

  it('dismisses hidden hits on filter edits without flickering on equivalent inline filters', () => {
    const f = fixture()
    const options = (kind: string) => ({
      idProperty: 'id',
      hoverHtml: () => 'block',
      filter: ['==', ['get', 'kind'], kind],
    })
    const pointer = attachFeaturePointer(f.map, 'roof', options('shop'), 'blocks')
    f.emit('mousemove', { id: 'A', kind: 'shop' })
    pointer.update(options('shop'))
    expect(popups.has('block')).toBe(true)
    expect(f.target.removeFeatureState).not.toHaveBeenCalled()
    pointer.update(options('home'))
    expect(popups.size).toBe(0)
    expect(f.target.removeFeatureState).toHaveBeenCalledWith({ source: 'blocks', id: 'A' }, 'roof')
    pointer.dispose()
  })

  it('scopes hover state to the layer and forgets stale source IDs on a style teardown', () => {
    const f = fixture()
    const pointer = attachFeaturePointer(f.map, 'roof', { idProperty: 'code' }, 'blocks')
    f.emit('mousemove', { code: 0 })
    f.emit('mousemove', { code: 0 })
    expect(f.target.setFeatureState).toHaveBeenCalledOnce()
    expect(f.target.setFeatureState).toHaveBeenCalledWith({ source: 'blocks', id: 0 }, { roof: true })
    f.emit('mousemove', { code: 'A' })
    expect(f.target.removeFeatureState).toHaveBeenCalledWith({ source: 'blocks', id: 0 }, 'roof')
    f.emit('movestart')
    expect(f.target.removeFeatureState).toHaveBeenLastCalledWith({ source: 'blocks', id: 'A' }, 'roof')
    f.emit('mousemove', { code: 'B' })
    f.target.getStyle.mockReturnValue(undefined)
    pointer.dispose()
    expect(f.target.removeFeatureState).toHaveBeenCalledTimes(2)
    expect(f.canvas.style.cursor).toBe('')
    expect(f.listeners.size).toBe(0)
  })

  it('preserves sibling hover, gestures and a prior cursor until the last hit releases them', () => {
    const f = fixture()
    f.canvas.style.cursor = 'crosshair'
    f.target.boxZoom.disable()
    const fill = { idProperty: 'id', fill: true }
    const a = attachFeaturePointer(f.map, 'a', fill, 'shared')
    const b = attachFeaturePointer(f.map, 'b', fill, 'shared')
    const c = attachFeaturePointer(f.map, 'roof', { idProperty: 'id' }, 'shared')
    f.emit('mouseenter')
    f.emit('mousemove', { id: 'one' })
    const state = () => f.target.getFeatureState({ id: 'one' })
    a.dispose()
    expect(state()).toEqual({ hover: true, roof: true })
    expect(f.canvas.style.cursor).toBe('pointer')
    expect(f.target.doubleClickZoom.isEnabled()).toBe(false)
    b.dispose()
    expect(state()).toEqual({ hover: false, roof: true })
    expect(f.canvas.style.cursor).toBe('pointer')
    expect(f.target.doubleClickZoom.isEnabled()).toBe(true)
    expect(f.target.boxZoom.isEnabled()).toBe(false)
    c.dispose()
    expect(state()).toEqual({ hover: false })
    expect(f.canvas.style.cursor).toBe('crosshair')
    expect(f.listeners.size).toBe(0)
  })

  it('does not delete a stale hover key on a replacement source with the same name', () => {
    const f = fixture()
    const pointer = attachFeaturePointer(f.map, 'roof', { idProperty: 'id' }, 'buildings')
    f.emit('mousemove', { id: 'original' })
    f.target.getSource.mockReturnValue({})
    pointer.update({ idProperty: 'custom' })
    expect(f.target.removeFeatureState).not.toHaveBeenCalled()
    f.emit('mousemove', { custom: 0 })
    pointer.dispose()
    expect(f.target.removeFeatureState).toHaveBeenCalledExactlyOnceWith({ source: 'buildings', id: 0 }, 'roof')
  })

  it('keeps valid hits over a new collection on selection, and releases stale hits after actual edits', () => {
    const f = fixture()
    const options = (height: number, selected: boolean) => {
      const data: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { id: 0, height, selected },
            geometry: { type: 'Point', coordinates: [0, 1] },
          },
        ],
      }
      return {
        idProperty: 'id',
        fill: true,
        data,
        hoverHtml: (p: Record<string, unknown>) => String(p.height),
        clickHtml: () => 'details',
      }
    }
    const pointer = attachFeaturePointer(f.map, 'fill', options(10, false), 'lots')
    f.emit('mousemove', { id: 0, height: 10 })
    pointer.update(options(10, true))
    expect(popups.has('10')).toBe(true)
    expect(f.target.doubleClickZoom.isEnabled()).toBe(false)
    expect(f.target.setFeatureState).toHaveBeenCalledOnce()
    pointer.update(options(12, true))
    expect(popups.size).toBe(0)
    expect(f.target.doubleClickZoom.isEnabled()).toBe(true)
    expect(f.canvas.style.cursor).toBe('')
    f.emit('mousemove', { id: 0, height: 12 })
    f.emit('click', { id: 0, height: 12 })
    pointer.update(options(12, false))
    expect([...popups]).toEqual([expect.stringContaining('>details<button')])
    pointer.update({ ...options(12, false), clickHtml: undefined })
    expect(popups.size).toBe(0)
    pointer.update({ ...options(12, false), data: { type: 'FeatureCollection', features: [] } })
    expect(f.target.getFeatureState({ id: '0' }).hover).toBe(false)
    expect(f.target.doubleClickZoom.isEnabled()).toBe(true)
    pointer.dispose()
  })
})
