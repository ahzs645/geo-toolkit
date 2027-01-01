import { expect, it, vi } from 'vitest'
import { sceneInteractions } from './interactions.js'

it('lets ordinary wheel input reach a scrollable parent when a preview requires a modifier', () => {
  const canvas = Object.assign(new EventTarget(), {
    clientWidth: 640,
    clientHeight: 480,
    getBoundingClientRect: () => ({ left: 8, top: 12 }),
  }) as unknown as HTMLCanvasElement
  const camera = { azimuth: 0, elevation: 30, zoom: 1, panX: 0, panY: 0 }
  const change = vi.fn()
  let requireModifier = true
  const stop = sceneInteractions(
    canvas,
    () => camera,
    change,
    vi.fn(),
    vi.fn(),
    () => requireModifier,
  )
  function scroll(modifiers: Partial<Pick<WheelEvent, 'ctrlKey' | 'metaKey'>> = {}) {
    const event = Object.assign(new Event('wheel', { cancelable: true }), {
      clientX: 328,
      clientY: 252,
      deltaY: -64,
      deltaMode: 0,
      ...modifiers,
    })
    canvas.dispatchEvent(event)
    return event.defaultPrevented
  }

  expect(scroll()).toBe(false)
  expect(change).not.toHaveBeenCalled()
  expect(scroll({ ctrlKey: true })).toBe(true)
  expect(scroll({ metaKey: true })).toBe(true)
  expect(change).toHaveBeenCalledTimes(2)
  for (const [next, moving] of change.mock.calls) {
    expect(next.zoom).toBeGreaterThan(1)
    expect([next.panX, next.panY, moving]).toEqual([0, 0, true])
  }
  requireModifier = false
  expect(scroll()).toBe(true)
  expect(change).toHaveBeenCalledTimes(3)
  stop()
  expect(scroll()).toBe(false)
  expect(change).toHaveBeenCalledTimes(3)
})
