import { afterEach, describe, expect, it, vi } from 'vitest'
import { layoutRasterTileSnapshot, renderRasterTileSnapshot, type RasterTileLayoutOptions } from './raster-snapshot.js'

const oneTile = { width: 256, height: 256, minZoom: 0, maxZoom: 0 }
const points = [[0, 0]] as const

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('layoutRasterTileSnapshot', () => {
  it('lays out exact tile boundaries and projects without browser globals', () => {
    expect(typeof document).toBe('undefined')
    const layout = layoutRasterTileSnapshot(points, { ...oneTile, scale: 2 })
    expect(layout.tiles).toEqual([{ x: 0, y: 0, z: 0, left: 0, top: 0 }])
    expect([layout.pixelWidth, layout.pixelHeight]).toEqual([512, 512])
    expect(layout.project([0, 0])).toEqual({ x: 128, y: 128 })
  })

  it('keeps dateline neighbors together and wraps XYZ columns', () => {
    const west = [179.8, 10] as const
    const east = [-179.8, 10] as const
    const layout = layoutRasterTileSnapshot([west, east], {
      width: 580,
      height: 220,
      maxZoom: 15,
      paddingRatio: { x: 0.72, y: 0.68 },
    })
    expect(layout.zoom).toBe(10)
    expect(layout.project(west).x).toBeGreaterThan(0)
    expect(layout.project(east).x).toBeLessThan(580)
    expect(layout.project(east).x - layout.project(west).x).toBeCloseTo((0.4 / 360) * 256 * 2 ** 10)
    expect(layout.tiles.some(({ x }) => x === 0)).toBe(true)
    expect(layout.tiles.some(({ x }) => x === 2 ** layout.zoom - 1)).toBe(true)
    expect(layout.tiles.every(({ x, y }) => x >= 0 && x < 2 ** layout.zoom && y >= 0 && y < 2 ** layout.zoom)).toBe(
      true,
    )
  })

  it('filters invalid coordinates, clamps valid polar latitudes, and rejects projecting invalid points', () => {
    const layout = layoutRasterTileSnapshot(
      [
        [0, 90],
        [0, -90],
        [181, 0],
        [0, 91],
        [NaN, 0],
      ],
      oneTile,
    )
    expect(layout.project([0, 90]).y).toBeCloseTo(0)
    expect(layout.project([0, -90]).y).toBeCloseTo(256)
    expect(layout.tiles).toHaveLength(1)
    expect(() => layout.project([Infinity, 0])).toThrow('invalid')
    expect(() => layoutRasterTileSnapshot([], oneTile)).toThrow('at least one valid')
    expect(() =>
      layoutRasterTileSnapshot(
        [
          [NaN, 0],
          [0, 91],
        ],
        oneTile,
      ),
    ).toThrow('at least one valid')
  })

  it('honors maximum zoom for a point and the minimum zoom lower bound for a large network', () => {
    expect(layoutRasterTileSnapshot(points, { width: 580, height: 220, maxZoom: 15 }).zoom).toBe(15)
    expect(
      layoutRasterTileSnapshot(
        [
          [0, 0],
          [100, 60],
        ],
        { width: 100, height: 100, minZoom: 3, maxZoom: 15 },
      ).zoom,
    ).toBe(3)
  })

  it.each<Partial<RasterTileLayoutOptions>>([
    { width: NaN },
    { height: Infinity },
    { width: 0 },
    { height: -1 },
    { scale: 0 },
    { scale: 5 },
    { minZoom: -1 },
    { maxZoom: 23 },
    { minZoom: 2, maxZoom: 1 },
    { maxZoom: 1.5 },
    { paddingRatio: { x: 0, y: 0.8 } },
    { paddingRatio: { x: 0.8, y: Infinity } },
  ])('rejects invalid dimensions or framing: %j', (options) => {
    expect(() => layoutRasterTileSnapshot(points, { ...oneTile, ...options })).toThrow(RangeError)
  })

  it('bounds image memory and tile request count separately', () => {
    expect(() => layoutRasterTileSnapshot(points, { width: 5000, height: 5000 })).toThrow('pixel limit')
    expect(() => layoutRasterTileSnapshot(points, { width: 5000, height: 100, scale: 2 })).toThrow('pixel limit')
    expect(() => layoutRasterTileSnapshot(points, { width: 4096, height: 4096, minZoom: 10, maxZoom: 10 })).toThrow(
      '128-tile limit',
    )
  })
})

function browser() {
  vi.useFakeTimers()
  const images: FakeImage[] = []
  class FakeImage {
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    crossOrigin = ''
    decoding = ''
    url = ''
    corsAtRequest = ''
    removeAttribute = vi.fn((name: string) => {
      if (name === 'src') this.url = ''
    })
    constructor() {
      images.push(this)
    }
    set src(url: string) {
      this.url = url
      this.corsAtRequest = this.crossOrigin
    }
  }
  const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() }
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toDataURL: vi.fn(() => 'data:image/png;base64,picture'),
  }
  vi.stubGlobal('Image', FakeImage)
  vi.stubGlobal('document', { createElement: vi.fn(() => canvas) })
  return { images, context, canvas }
}

const tileUrl = ({ x, y, z }: { x: number; y: number; z: number }) => `https://tiles.example/${z}/${x}/${y}.png`

describe('renderRasterTileSnapshot', () => {
  it('draws anonymous images at output scale and keeps projection in logical pixels', async () => {
    const { images, context, canvas } = browser()
    const result = renderRasterTileSnapshot(points, { ...oneTile, scale: 2, tileUrl, background: '#ffffff' })
    expect(images).toHaveLength(1)
    expect(images[0].corsAtRequest).toBe('anonymous')
    expect(images[0].url).toBe('https://tiles.example/0/0/0.png')
    images[0].onload?.()
    const picture = await result
    expect([canvas.width, canvas.height]).toEqual([512, 512])
    expect(context.drawImage).toHaveBeenCalledWith(images[0], 0, 0, 512, 512)
    expect(context.fillStyle).toBe('#ffffff')
    expect(picture).toMatchObject({
      tileCount: 1,
      loadedTileCount: 1,
      failedTileCount: 0,
      imageDataUrl: 'data:image/png;base64,picture',
    })
    expect(picture.project([0, 0])).toEqual({ x: 128, y: 128 })
    expect(images[0].onload).toBeNull()
    expect(images[0].onerror).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports partial coverage instead of calling missing tiles a complete basemap', async () => {
    const { images, context } = browser()
    const result = renderRasterTileSnapshot(points, { ...oneTile, width: 512, tileUrl })
    expect(images.length).toBeGreaterThan(1)
    images[0].onload?.()
    for (const image of images.slice(1)) image.onerror?.()
    expect(await result).toMatchObject({
      tileCount: images.length,
      loadedTileCount: 1,
      failedTileCount: images.length - 1,
    })
    expect(context.drawImage).toHaveBeenCalledTimes(1)
    expect(images.slice(1).every((image) => image.url === '' && image.onload === null && image.onerror === null)).toBe(
      true,
    )
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds stalled loads and reports all tiles failed without hanging', async () => {
    const { images, context } = browser()
    const result = renderRasterTileSnapshot(points, { ...oneTile, tileUrl, timeoutMs: 25 })
    await vi.advanceTimersByTimeAsync(25)
    expect(await result).toMatchObject({ tileCount: 1, loadedTileCount: 0, failedTileCount: 1 })
    expect(context.drawImage).not.toHaveBeenCalled()
    expect(images[0].removeAttribute).toHaveBeenCalledWith('src')
    expect(images[0].onload).toBeNull()
    expect(images[0].onerror).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects pre-aborted requests before requiring browser APIs', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      renderRasterTileSnapshot(points, { ...oneTile, tileUrl, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('cancels outstanding requests and removes handlers and deadlines on abort', async () => {
    const { images, canvas } = browser()
    const controller = new AbortController()
    const remove = vi.spyOn(controller.signal, 'removeEventListener')
    const result = renderRasterTileSnapshot(points, { ...oneTile, width: 512, tileUrl, signal: controller.signal })
    const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    images[0].onload?.()
    controller.abort()
    await rejected
    expect(images.slice(1).every((image) => image.url === '' && image.onload === null && image.onerror === null)).toBe(
      true,
    )
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(canvas.toDataURL).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts an undecodable image as a failure and propagates an unexportable canvas', async () => {
    const { images, context, canvas } = browser()
    context.drawImage.mockImplementationOnce(() => {
      throw new Error('Bad image')
    })
    const result = renderRasterTileSnapshot(points, { ...oneTile, tileUrl })
    images[0].onload?.()
    expect(await result).toMatchObject({ loadedTileCount: 0, failedTileCount: 1 })
    canvas.toDataURL.mockImplementationOnce(() => {
      throw new Error('Canvas cannot be exported')
    })
    const blocked = renderRasterTileSnapshot(points, { ...oneTile, tileUrl })
    images[1].onload?.()
    await expect(blocked).rejects.toThrow('Canvas cannot be exported')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('validates the provider and deadline before starting image loads', async () => {
    const { images } = browser()
    await expect(renderRasterTileSnapshot(points, { ...oneTile, tileUrl: () => '' })).rejects.toThrow('nonempty URL')
    await expect(renderRasterTileSnapshot(points, { ...oneTile, tileUrl, timeoutMs: Infinity })).rejects.toThrow(
      'timeoutMs',
    )
    expect(images).toHaveLength(0)
  })
})
