import type { Map as MapLibreMap } from 'maplibre-gl'
import { renderMapCanvas, maxRenderSide } from '@pgmaps/geo-toolkit/map'
import {
  fitLayerStack,
  layerStackPlacements,
  paintLayerStack,
  paintPoster,
  posterFrame,
  type LayerStackMode,
  type PaintPosterOptions,
  type PosterSizePreset,
} from '@pgmaps/geo-toolkit/poster'
import { sliceStyle, type PosterSlice } from './posterStyle'
import type { PosterTheme } from './themes'
import { hasMarks, paintMarks, type MarkSettings } from './marks'

let grainTile: HTMLCanvasElement | null = null

/** Paper texture: a fixed noise tile laid over the picture. */
export function paintGrain(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  amount: number,
  scale = 1,
) {
  if (!(amount > 0)) return
  if (!grainTile) {
    grainTile = document.createElement('canvas')
    grainTile.width = grainTile.height = 160
    const tile = grainTile.getContext('2d')!
    const pixels = tile.createImageData(160, 160)
    let seed = 7
    for (let i = 0; i < pixels.data.length; i += 4) {
      seed = (seed * 16807) % 2147483647
      const value = (110 + (seed / 2147483647) * 145) | 0
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = value
      pixels.data[i + 3] = 255
    }
    tile.putImageData(pixels, 0, 0)
  }
  const pattern = context.createPattern(grainTile, 'repeat')
  if (!pattern) return
  pattern.setTransform(new DOMMatrix().scale(scale))
  context.save()
  context.globalAlpha = amount
  context.globalCompositeOperation = 'multiply'
  context.fillStyle = pattern
  context.fillRect(0, 0, width, height)
  context.restore()
}

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('A 2D canvas is unavailable')
  return { canvas, context }
}

export function canvasBlob(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the PNG'))), 'image/png'),
  )
}

export type PaintSettings = Omit<PaintPosterOptions, 'width' | 'height' | 'map'>

export interface RenderPosterOptions {
  grain: number
  /** Width of the live map's container (street detail makes it larger than the frame). */
  previewMapWidth: number
  /** Width of the preview sheet's map frame, in CSS pixels: marks are drawn relative to it. */
  previewFrameWidth: number
  marks?: MarkSettings
  /** The map's bearing, for the low sun's glow. */
  bearing?: number
  signal?: AbortSignal
}

/** The finished poster at the preset's exact pixel size. */
export async function renderPoster(
  map: MapLibreMap,
  preset: { width: number; height: number },
  settings: PaintSettings,
  options: RenderPosterOptions,
) {
  const frame = posterFrame(preset.width, preset.height, settings.layout)
  const marks = options.marks
  const rendered = await renderMapCanvas(map, {
    width: Math.round(frame.map.width),
    height: Math.round(frame.map.height),
    referenceWidth: options.previewMapWidth,
    signal: options.signal,
    overlay:
      marks && hasMarks(marks)
        ? (context, project) =>
            paintMarks(context, marks, {
              rect: { x: 0, y: 0, width: context.canvas.width, height: context.canvas.height },
              project,
              scale: frame.map.width / options.previewFrameWidth,
              bearing: options.bearing ?? 0,
            })
        : undefined,
  })
  const { canvas, context } = canvasOf(preset.width, preset.height)
  paintPoster(context, { ...settings, width: preset.width, height: preset.height, map: rendered.canvas })
  paintGrain(context, preset.width, preset.height, options.grain, Math.max(1, preset.width / 1400))
  return { canvas, complete: rendered.complete }
}

/** One slice of the city, alone, on a transparent background (the bottom slice is opaque). */
export async function renderSlice(
  map: MapLibreMap,
  slice: PosterSlice['id'],
  width: number,
  height: number,
  referenceWidth: number,
  signal?: AbortSignal,
) {
  const { canvas } = await renderMapCanvas(map, {
    width,
    height,
    referenceWidth,
    transformStyle: (style) => sliceStyle(style, slice),
    signal,
  })
  return canvas
}

/** The centre square of an image, for circular plates. */
export function centreSquare(image: HTMLCanvasElement) {
  const side = Math.min(image.width, image.height)
  const { canvas, context } = canvasOf(side, side)
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, side, side)
  return canvas
}

export interface StackPosterSettings {
  mode: LayerStackMode
  shape: 'plate' | 'circle'
  spread: number
  tilt: number
  rotate: number
  slices: readonly PosterSlice[]
  theme: PosterTheme
  title: string
  subtitle: string
  coordinates: string
  signature: string
  font: PaintPosterOptions['font']
  labels: boolean
}

/** The deconstructed city as a poster: the plates fitted above a title. */
export async function renderStackPoster(
  map: MapLibreMap,
  preset: PosterSizePreset,
  settings: StackPosterSettings,
  previewMapWidth: number,
  previewMapHeight: number,
  onProgress: (done: number, total: number) => void,
  signal?: AbortSignal,
) {
  const { width, height } = preset
  const short = Math.min(width, height)
  const margin = short * 0.07
  const titleBand = settings.title || settings.subtitle || settings.coordinates ? height * 0.2 : 0
  const labelBand = settings.labels && settings.mode !== 'unfold' ? width * 0.16 : 0
  const area = { x: margin, y: margin, width: width - 2 * margin - labelBand, height: height - 2 * margin - titleBand }
  const circle = settings.shape === 'circle'
  const plateWidth = circle ? Math.min(previewMapWidth, previewMapHeight) : previewMapWidth
  const plateHeight = circle ? plateWidth : previewMapHeight
  const placements = layerStackPlacements({
    mode: settings.mode,
    count: settings.slices.length,
    plateWidth,
    plateHeight,
    spread: settings.spread,
    tilt: settings.tilt,
    rotate: settings.rotate,
  })
  const fit = fitLayerStack(placements, plateWidth, plateHeight, area)
  // Each plate at the pixels it covers on the sheet, so prints stay sharp.
  const limit = maxRenderSide() || 4096
  const scale = Math.min(fit.scale, limit / Math.max(previewMapWidth, previewMapHeight))
  const sliceWidth = Math.max(1, Math.round(previewMapWidth * scale))
  const sliceHeight = Math.max(1, Math.round(previewMapHeight * scale))
  const images: HTMLCanvasElement[] = []
  for (const [index, slice] of settings.slices.entries()) {
    onProgress(index, settings.slices.length)
    const image = await renderSlice(map, slice.id, sliceWidth, sliceHeight, previewMapWidth, signal)
    images.push(circle ? centreSquare(image) : image)
  }
  onProgress(settings.slices.length, settings.slices.length)
  const { canvas, context } = canvasOf(width, height)
  const theme = settings.theme
  context.fillStyle = theme.stage
  context.fillRect(0, 0, width, height)
  paintLayerStack(context, {
    placements,
    images,
    plateWidth,
    plateHeight,
    area,
    shape: settings.shape,
    plateFill: theme.dark ? 'rgba(255, 255, 255, 0.05)' : 'rgba(255, 255, 255, 0.6)',
    plateStroke: theme.dark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(20, 28, 36, 0.18)',
    shadow: theme.dark ? 'rgba(0, 0, 0, 0.5)' : 'rgba(20, 28, 36, 0.16)',
    labels:
      settings.labels && settings.mode !== 'unfold'
        ? settings.slices.map((slice) => `${slice.index}  ${slice.title.toUpperCase()}`)
        : undefined,
    labelColor: theme.muted,
    labelFont: `600 ${Math.max(10, short * 0.016)}px "JetBrains Mono", ui-monospace, Menlo, monospace`,
  })
  const sheet = canvasOf(width, height)
  paintPoster(sheet.context, {
    width,
    height,
    layout: 'full-bleed',
    map: canvas,
    colors: { paper: theme.stage, text: theme.text, muted: theme.muted },
    content: {
      title: settings.title,
      subtitle: settings.subtitle,
      coordinates: settings.coordinates,
      signature: settings.signature,
    },
    font: settings.font,
    titlePosition: 'bc',
    backdrop: 0,
  })
  paintGrain(sheet.context, width, height, theme.grain ?? 0, Math.max(1, width / 1400))
  return sheet.canvas
}
