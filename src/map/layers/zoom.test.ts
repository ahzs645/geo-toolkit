import type { Map } from 'maplibre-gl'
import { expect, it, vi } from 'vitest'
import { inLayerZoomRange, syncLayerZoomRange } from './zoom.js'

it('uses an inclusive lower and exclusive upper zoom, including fractional zooms', () => {
  const range = { minZoom: 7.5, maxZoom: 9 }
  expect([7.49, 7.5, 8.99, 9].map((z) => inLayerZoomRange(z, range))).toEqual([false, true, true, false])
  expect(inLayerZoomRange(0, {})).toBe(true)
})

it('updates every member of a layer group and releases removed limits without changing unbounded layers', () => {
  const setLayerZoomRange = vi.fn()
  const map = {
    getLayer: (id: string) => (id === 'gone' ? undefined : id === 'plain' ? {} : { minzoom: 7, maxzoom: 10 }),
    setLayerZoomRange,
  } as unknown as Map
  const ids = ['fill', 'line', 'selection', 'gone']
  syncLayerZoomRange(map, ids, { minZoom: 7, maxZoom: 10 })
  syncLayerZoomRange(map, ['plain'], {})
  expect(setLayerZoomRange).not.toHaveBeenCalled()
  syncLayerZoomRange(map, ids, {})
  expect(setLayerZoomRange.mock.calls).toEqual([
    ['fill', 0, 24],
    ['line', 0, 24],
    ['selection', 0, 24],
  ])
})
