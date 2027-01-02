import { describe, expect, it } from 'vitest'
import { mapSize } from './map-size.js'

const container = (read: () => void) => () => {
  read()
  return { clientWidth: 640, clientHeight: 480 }
}

describe('mapSize', () => {
  it.each([
    ['MapLibre 5', { transform: { width: 800, height: 600 } }],
    ['MapLibre 6.19', { _camera: { renderedState: { width: 800, height: 600 } } }],
    ['MapLibre 6.0', { _camera: { transform: { width: 800, height: 600 } } }],
  ])('takes the size %s drew at, without measuring the page', (_, map) => {
    let measured = 0
    const size = mapSize({ ...map, getContainer: container(() => measured++) })
    expect(size).toEqual({ width: 800, height: 600 })
    expect(measured).toBe(0)
  })

  it('follows a resize at once', () => {
    const transform = { width: 800, height: 600 }
    const map = { _camera: { transform }, getContainer: container(() => undefined) }
    mapSize(map)
    transform.width = 500
    expect(mapSize(map).width).toBe(500)
  })

  it('measures the container where there is no drawn size', () => {
    const getContainer = container(() => undefined)
    expect(mapSize({ getContainer })).toEqual({ width: 640, height: 480 })
    expect(mapSize({ getContainer, transform: { width: 0, height: 0 } } as never)).toEqual({ width: 640, height: 480 })
  })
})
