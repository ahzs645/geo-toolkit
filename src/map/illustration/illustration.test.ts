import { describe, expect, it, vi, afterEach } from 'vitest'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { createPlanarCoordinates, type DrawingPoint } from './coordinates.js'
import { createLabelLayout } from './labels.js'
import { playMapStory, storyPath, storySequence, type StoryStep } from './timeline.js'

describe('drawing coordinates', () => {
  it('round-trips a rectangular sheet with an offset origin and independent camera', () => {
    const map = createPlanarCoordinates([-12, 8, 812, 624], 2048)
    const view = map.fit(800, 640)
    for (const p of [
      [-12, 8],
      [100, 460],
      [812, 624],
    ] as DrawingPoint[]) {
      const [x, y] = map.fromLngLat(...map.toLngLat(p))
      expect(x).toBeCloseTo(p[0], 8)
      expect(y).toBeCloseTo(p[1], 8)
      const [sx, sy] = map.fromScreen(view, map.screen(view, p))
      expect(sx).toBeCloseTo(x, 8)
      expect(sy).toBeCloseTo(y, 8)
    }
    expect(map.scale(map.zoom(0.75))).toBeCloseTo(0.75)
    expect(map.screen(view, [400, 316])).toEqual([400, 320])
  })
  it('rejects impossible bounds', () => {
    expect(() => createPlanarCoordinates([0, 0, 100, 0])).toThrow()
    expect(() => createPlanarCoordinates([0, 0, 100, 30], 50)).toThrow()
  })
})
describe('label layout', () => {
  const box = (x: number, y = 50) => ({ x, y, width: 50, height: 12 })
  it('reserves controls, moves grouped lines together and only picks the visible placement', () => {
    const layout = createLabelLayout<string>({ width: 300, height: 100, zoom: 4, obstacles: [box(50, 63)] })
    const item = layout.place({
      value: 'place',
      alternatives: [
        [box(50), box(50, 63)],
        [box(150), box(150, 63)],
      ],
    })
    expect(item?.index).toBe(1)
    expect(layout.hit([50, 50])).toBeUndefined()
    expect(layout.hit([150, 63])?.value).toBe('place')
    expect(layout.hit([123, 50], 3)?.value).toBe('place')
  })
  it('resolves priorities and gates ranges before reserving space', () => {
    const layout = createLabelLayout<number>({ width: 300, height: 100, zoom: 4 })
    const alternatives = [[box(80)]]
    layout.placeAll([
      { alternatives, value: 1 },
      { alternatives, value: 2, priority: 2, minZoom: 4 },
      { alternatives, value: 3, priority: 3, maxZoom: 4 },
    ])
    expect(layout.hit([80, 50])?.value).toBe(2)
    expect(layout.place({ alternatives: [[box(2)]] })).toBeUndefined()
  })
  it('uses rotated glyphs for picking and gives actual ink precedence over touch padding', () => {
    const layout = createLabelLayout<number>({ width: 300, height: 100, zoom: 1 })
    layout.place({ alternatives: [[{ ...box(80), angle: Math.PI / 2 }]], value: 1 })
    layout.place({ alternatives: [[box(112)]], value: 2 })
    expect(layout.hit([82, 70])?.value).toBe(1)
    expect(layout.hit([85, 50], 10)?.value).toBe(1)
    expect(layout.hit([65, 50])).toBeUndefined()
  })
})
describe('story sequences', () => {
  const initial = { center: [0, 0] as DrawingPoint, zoom: 2 }
  const steps: StoryStep[] = [
    { durationMs: 200, progress: 0.5 },
    { durationMs: 100, camera: { center: [3, 5], zoom: 6 } },
    { durationMs: 400 },
    { durationMs: 200, camera: initial, progress: 1 },
  ]
  afterEach(() => vi.unstubAllGlobals())
  it('samples a hold and a simultaneous camera and path segment, including the exact endpoint', () => {
    const sequence = storySequence(initial, steps)
    expect(sequence.durationMs).toBe(900)
    expect(sequence.sample(250)).toMatchObject({ progress: 0.5, camera: { zoom: 4 } })
    expect(sequence.sample(680)).toMatchObject({ progress: 0.5, camera: { zoom: 6 } })
    expect(sequence.sample(800)).toMatchObject({ progress: 0.75, camera: { zoom: 4 } })
    expect(sequence.sample(900)).toMatchObject({ progress: 1, camera: initial })
    expect(() => storySequence(initial, [{ durationMs: -1 }])).toThrow()
    expect(
      storyPath(
        [
          [0, 0],
          [0, 0],
          [0, 3],
          [7, 3],
        ],
        0.5,
      ),
    ).toEqual([
      [0, 0],
      [0, 0],
      [0, 3],
      [2, 3],
    ])
  })
  function fixture() {
    let listener: (event: object) => void = () => {}
    const jumpTo = vi.fn((_: unknown, event: object) => listener(event))
    const map = {
      getCenter: () => ({ lng: 0, lat: 0 }),
      getZoom: () => 2,
      jumpTo,
      on: (_: string, handler: typeof listener) => {
        listener = handler
      },
      off: vi.fn(),
    }
    return { map: map as unknown as MapLibreMap, jumpTo, manual: () => listener({}) }
  }
  it('keeps the camera released across future cues and disposes its listener', () => {
    const { map, jumpTo, manual } = fixture()
    const onFrame = vi.fn()
    const player = playMapStory(map, { steps, onFrame, autoplay: false })
    player.seek(300)
    expect(jumpTo.mock.lastCall?.[0]).toEqual({ center: [3, 5], zoom: 6 })
    const count = jumpTo.mock.calls.length
    manual()
    player.seek(900)
    expect(jumpTo).toHaveBeenCalledTimes(count)
    expect(onFrame.mock.lastCall?.[0].progress).toBe(1)
    player.cancel()
    player.seek(0)
    expect(map.off).toHaveBeenCalledOnce()
    expect(onFrame.mock.lastCall?.[0].progress).toBe(1)
  })
  it('supports speed, pause, resume and deterministic cleanup', () => {
    const { map } = fixture()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('performance', { now: () => 1000 })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const onFrame = vi.fn()
    const player = playMapStory(map, { steps, onFrame })
    player.setRate(2)
    frames.shift()!(1050)
    expect(onFrame.mock.lastCall?.[0].progress).toBe(0.25)
    player.pause()
    frames.shift()!(1100)
    expect(onFrame).toHaveBeenCalledOnce()
    player.play()
    frames.shift()!(1050)
    expect(onFrame.mock.lastCall?.[0].progress).toBe(0.5)
    player.cancel()
  })
  it('settles reduced motion without scheduling frames', () => {
    const { map, jumpTo } = fixture()
    const onFrame = vi.fn(),
      onComplete = vi.fn()
    playMapStory(map, { steps, onFrame, onComplete, reducedMotion: true })
    expect(onFrame.mock.lastCall?.[0].progress).toBe(1)
    expect(jumpTo).toHaveBeenCalledOnce()
    expect(onComplete).toHaveBeenCalledOnce()
  })
})
