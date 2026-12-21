import { describe, expect, it, vi } from 'vitest'
import { storyProgress, bindStoryScroll } from './scrollTrack.js'
describe('scroll position and scene stops', () => {
  it('measures uneven stops in both directions, including the reading pauses', () => {
    const stops = [100, 300, 800, 900]
    const at = (y: number) =>
      storyProgress(y, stops, [
        [0.1, 0.9],
        [0.2, 0.8],
        [0, 1],
      ])
    const positions = [0, 120, 200, 290, 400, 550, 800, 850, 905]
    expect(positions.map(at)).toEqual([0, 0, 0.5, 1, 1, expect.closeTo(1.5), 2, 2.5, 3])
    expect([...positions].reverse().map(at).reverse()).toEqual(positions.map(at))
    expect(storyProgress(12, [10])).toBe(0)
  })
  it('rejects ambiguous stops and intervals', () => {
    for (const stops of [[], [0, 0], [10, 9], [NaN]]) expect(() => storyProgress(0, stops)).toThrow(RangeError)
    expect(() => storyProgress(2, [1, 2], [[0.5, 0.5]])).toThrow(RangeError)
    expect(() => storyProgress(2, [1, 2], [])).toThrow(RangeError)
  })
  it('uses the current layout and releases listeners', () => {
    const target = Object.assign(new EventTarget(), {
      scrollY: 5,
      scrollTo({ top }: { top: number }) {
        this.scrollY = top
      },
    })
    const update = vi.fn(),
      disconnect = vi.fn()
    vi.stubGlobal('window', target)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        disconnect = disconnect
      },
    )
    try {
      let end = 10
      const track = bindStoryScroll({ measure: () => [0, end], update })
      track.follow()
      target.dispatchEvent(new Event('scroll'))
      expect(update.mock.calls).toEqual([[0.5]])
      end = 20
      target.dispatchEvent(new Event('resize'))
      expect(update).toHaveBeenLastCalledWith(0.15625)
      track.go(1, 'instant')
      expect(target.scrollY).toBe(20)
      expect(update).toHaveBeenLastCalledWith(1)
      expect(() => track.go(2)).toThrow(RangeError)
      track.dispose()
      target.scrollY = 0
      target.dispatchEvent(new Event('scroll'))
      expect(update).toHaveBeenCalledTimes(3)
      expect(disconnect).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
