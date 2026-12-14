import * as MapLibreGL from 'maplibre-gl'

export interface RenderMapCanvasOptions {
  /** Output size in device pixels. */
  width: number
  height: number
  /**
   * The CSS width the output should look like: the map is laid out at this width and drawn at
   * `width / referenceWidth` device pixels per CSS pixel, so lines, labels and the area shown
   * match a preview of that width. Defaults to the source map's container width.
   */
  referenceWidth?: number
  /** Camera; defaults to the source map's. */
  center?: [number, number]
  zoom?: number
  bearing?: number
  pitch?: number
  /** Change the source map's style for this render, such as hiding layers. */
  transformStyle?: (style: MapLibreGL.StyleSpecification) => MapLibreGL.StyleSpecification
  /** Give up waiting for tiles after this long and draw what has loaded (default 20000 ms). */
  timeoutMs?: number
  signal?: AbortSignal
  /**
   * Draw over the map before it's returned, such as a route or a pin, with `project` turning a
   * [lng, lat] into this output's pixels (the rendered map's own projection, so tilt and
   * bearing are honoured). It may return a promise: the hidden map stays alive until it settles,
   * so an animation can draw many frames from one render.
   */
  overlay?: (
    context: CanvasRenderingContext2D,
    project: (lngLat: [number, number]) => [number, number],
  ) => void | Promise<void>
}

export interface RenderMapCanvasResult {
  canvas: HTMLCanvasElement
  /** False when the timeout drew the map before every tile had loaded. */
  complete: boolean
}

function abortError() {
  return new DOMException('The map render was cancelled', 'AbortError')
}

/** The largest canvas side this browser's WebGL allows (0 if WebGL is unavailable). */
export function maxRenderSide(): number {
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
  if (!gl) return 0
  const side = Math.min(
    gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
    gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
  )
  gl.getExtension('WEBGL_lose_context')?.loseContext()
  return side
}

/**
 * Render the map's style at an exact pixel size, independent of the screen: a hidden map of
 * the reference CSS size is drawn at the needed pixel ratio, waited on until its tiles load
 * and copied to a 2D canvas. For print posters and wallpapers. Images the host added with
 * `map.addImage` are not part of `getStyle()` and are missing unless the style lists a sprite.
 * Throws a RangeError when the size exceeds what this device's WebGL can draw.
 */
export async function renderMapCanvas(
  map: MapLibreGL.Map,
  options: RenderMapCanvasOptions,
): Promise<RenderMapCanvasResult> {
  const { width, height } = options
  if (!(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0))
    throw new RangeError('width and height must be positive whole numbers of pixels')
  const limit = maxRenderSide()
  if (!limit) throw new Error('WebGL is unavailable in this browser')
  if (Math.max(width, height) > limit)
    throw new RangeError(`This device can draw up to ${limit} px a side; choose a smaller size`)
  if (options.signal?.aborted) throw abortError()

  const referenceWidth = options.referenceWidth ?? map.getContainer().clientWidth
  if (!(referenceWidth > 0)) throw new RangeError('referenceWidth must be positive')
  const pixelRatio = width / referenceWidth
  const cssWidth = referenceWidth
  const cssHeight = height / pixelRatio

  const style = map.getStyle()
  const container = document.createElement('div')
  Object.assign(container.style, {
    position: 'fixed',
    left: '0px',
    top: '0px',
    width: `${cssWidth}px`,
    height: `${cssHeight}px`,
    visibility: 'hidden',
    pointerEvents: 'none',
    zIndex: '-1',
  })
  document.body.appendChild(container)
  let offscreen: MapLibreGL.Map | undefined
  try {
    const center = map.getCenter()
    offscreen = new MapLibreGL.Map({
      container,
      style: options.transformStyle ? options.transformStyle(style) : style,
      center: options.center ?? [center.lng, center.lat],
      zoom: options.zoom ?? map.getZoom(),
      bearing: options.bearing ?? map.getBearing(),
      pitch: options.pitch ?? map.getPitch(),
      pixelRatio,
      maxCanvasSize: [limit, limit],
      interactive: false,
      attributionControl: false,
      fadeDuration: 0,
      canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true },
    })
    const rendered = offscreen
    const complete = await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => resolve(false), options.timeoutMs ?? 20_000)
      const abort = () => {
        clearTimeout(timer)
        reject(abortError())
      }
      options.signal?.addEventListener('abort', abort, { once: true })
      rendered.once('idle', () => {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', abort)
        resolve(true)
      })
      rendered.on('error', () => undefined)
    })
    if (options.signal?.aborted) throw abortError()
    const source = rendered.getCanvas()
    if (source.width !== width || Math.abs(source.height - height) > 1)
      throw new RangeError('This device could not draw the map at that size; choose a smaller size')
    const output = document.createElement('canvas')
    output.width = width
    output.height = height
    const context = output.getContext('2d')
    if (!context) throw new Error('A 2D canvas is unavailable')
    rendered.triggerRepaint()
    await new Promise<void>((resolve) => rendered.once('render', () => resolve()))
    context.drawImage(source, 0, 0, width, height)
    if (options.overlay) {
      const scale = width / cssWidth
      await options.overlay(context, (lngLat) => {
        const point = rendered.project(lngLat)
        return [point.x * scale, point.y * scale]
      })
    }
    return { canvas: output, complete }
  } finally {
    offscreen?.remove()
    container.remove()
  }
}
