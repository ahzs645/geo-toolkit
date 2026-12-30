import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lightenMovingGround } from './moving-ground.js'

function fakeMap() {
  const listeners = new Map<string, Set<() => void>>()
  let moving = false
  let frames = 0
  const painter = { renderToTexture: { rttSize: 2048 } }
  /** A tile as MapLibre keeps it: drawn at the size of the moment when it has no texture. */
  const tile = (size: number) => {
    const drawn = {
      rttObjects: [{ size }] as { size: number }[],
      releaseRTT: vi.fn(() => void (drawn.rttObjects.length = 0)),
    }
    return drawn
  }
  const tiles = [tile(2048), tile(2048), tile(2048)]
  const fire = (type: string) => [...(listeners.get(type) ?? [])].forEach((listener) => listener())
  const map = {
    painter,
    terrain: { qualityFactor: 2, tileManager: { tileSize: 1024, getRenderableTiles: () => tiles } } as object | null,
    on: (type: string, listener: () => void) =>
      void listeners.set(type, (listeners.get(type) ?? new Set()).add(listener)),
    off: (type: string, listener: () => void) => void listeners.get(type)?.delete(listener),
    isMoving: () => moving,
    triggerRepaint: () => void frames++,
  }
  return {
    map,
    painter,
    tiles,
    tile,
    move(next: boolean) {
      moving = next
      fire(next ? 'movestart' : 'moveend')
    },
    drag: () => fire('move'),
    /** Draws the frames the map was asked for, and answers with how many there were. */
    draw() {
      let count = 0
      while (frames > 0 && count < 50) {
        frames = 0
        count++
        for (const one of tiles)
          if (!one.rttObjects.length) one.rttObjects.push({ size: painter.renderToTexture.rttSize })
        fire('render')
      }
      return count
    },
    listening: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  }
}

describe('lightenMovingGround', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('is light again on ground made anew in the middle of a move, but not while the map rests', () => {
    const { map, painter, move, drag } = fakeMap()
    lightenMovingGround(map as never, { size: 1024 })
    vi.advanceTimersByTime(1000)
    drag()
    expect(painter.renderToTexture.rttSize).toBe(2048)
    move(true)
    painter.renderToTexture = { rttSize: 2048 }
    drag()
    expect(painter.renderToTexture.rttSize).toBe(1024)
  })

  it('starts light on new ground, and sharpens it when the map does not move', () => {
    const { map, painter, tiles, tile, draw } = fakeMap()
    tiles.length = 0
    lightenMovingGround(map as never, { size: 1024 })
    expect(painter.renderToTexture.rttSize).toBe(1024)
    tiles.push(tile(1024))
    vi.advanceTimersByTime(1000)
    draw()
    expect(tiles[0].rttObjects[0].size).toBe(2048)
  })

  it('draws new tiles small while the map moves and keeps those already drawn', () => {
    const { map, painter, tiles, move } = fakeMap()
    lightenMovingGround(map as never, { size: 1024 })
    move(true)
    expect(painter.renderToTexture.rttSize).toBe(1024)
    for (const one of tiles) expect(one.releaseRTT).not.toHaveBeenCalled()
  })

  it('draws the small tiles in full once the map rests, one a frame, and then stops', () => {
    const { map, painter, tiles, tile, move, draw } = fakeMap()
    lightenMovingGround(map as never, { size: 1024 })
    move(true)
    tiles.push(tile(1024), tile(1024))
    move(false)
    expect(painter.renderToTexture.rttSize).toBe(1024)
    vi.advanceTimersByTime(200)
    expect(painter.renderToTexture.rttSize).toBe(2048)
    expect(draw()).toBe(3)
    expect(tiles.map((one) => one.rttObjects[0].size)).toEqual([2048, 2048, 2048, 2048, 2048])
    expect(tiles[0].releaseRTT).not.toHaveBeenCalled()
    map.triggerRepaint()
    expect(draw()).toBe(1)
  })

  it('waits through a second pinch', () => {
    const { map, painter, move } = fakeMap()
    lightenMovingGround(map as never, { size: 1024 })
    move(true)
    move(false)
    vi.advanceTimersByTime(150)
    move(true)
    vi.advanceTimersByTime(500)
    expect(painter.renderToTexture.rttSize).toBe(1024)
  })

  it('leaves a map without 3D ground, or with ground that is already as small, alone', () => {
    const { map, painter, move } = fakeMap()
    const stop = lightenMovingGround(map as never, { size: 4096 })
    move(true)
    expect(painter.renderToTexture.rttSize).toBe(2048)
    map.terrain = null
    move(false)
    vi.advanceTimersByTime(200)
    stop()
    expect(painter.renderToTexture.rttSize).toBe(2048)
  })

  it('puts the size back and listens to nothing once stopped', () => {
    const { map, painter, move, listening } = fakeMap()
    const stop = lightenMovingGround(map as never, { size: 1024 })
    move(true)
    stop()
    expect(painter.renderToTexture.rttSize).toBe(2048)
    expect(listening()).toBe(0)
  })
})
