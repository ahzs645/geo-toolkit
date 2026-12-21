/** ZIP downloads: an HD pack of the poster at many sizes, and the six layers as separate PNGs. */
import type { Map as MapLibreMap } from 'maplibre-gl'
import { zipBlob } from '@pgmaps/geo-toolkit/export'
import { maxRenderSide } from '@pgmaps/geo-toolkit/map'
import { findPosterPreset, type PosterSizePreset } from '@pgmaps/geo-toolkit/poster'
import {
  canvasBlob,
  centreSquare,
  renderPoster,
  renderSlice,
  renderStackPoster,
  type RenderPosterOptions,
  type PaintSettings,
  type StackPosterSettings,
} from './posterExport'

const PACK_PRESETS = ['social-square', 'social-portrait', 'story', 'link-card', 'desktop-4k', 'phone'] as const

function readme(lines: string[]) {
  return [
    ...lines,
    '',
    `Made ${new Date().toISOString().slice(0, 10)} with the geo-toolkit city poster studio.`,
    '',
  ].join('\n')
}

/**
 * The poster at a 4096 px master (the current ratio), the social sizes and two wallpapers, in
 * one ZIP. Each image is framed from the same map area as the preview.
 */
export async function renderHdPack(
  map: MapLibreMap,
  ratio: number,
  paint: PaintSettings,
  options: RenderPosterOptions & { baseName: string; credit: string; onProgress: (label: string) => void },
) {
  const limit = Math.min(4096, maxRenderSide() || 4096)
  const master =
    ratio >= 1
      ? { width: limit, height: Math.round(limit / ratio) }
      : { width: Math.round(limit * ratio), height: limit }
  const jobs: { name: string; size: { width: number; height: number } }[] = [
    { name: `${options.baseName}-master-${master.width}x${master.height}.png`, size: master },
    ...PACK_PRESETS.map((id) => {
      const preset = findPosterPreset(id) as PosterSizePreset
      return {
        name: `${preset.category}/${options.baseName}-${preset.id}-${preset.width}x${preset.height}.png`,
        size: preset,
      }
    }),
  ]
  const files: { name: string; data: Blob | string }[] = []
  for (const [index, job] of jobs.entries()) {
    options.onProgress(`Rendering ${index + 1} of ${jobs.length}: ${job.size.width} × ${job.size.height}`)
    const { canvas } = await renderPoster(map, job.size, paint, options)
    files.push({ name: job.name, data: await canvasBlob(canvas) })
  }
  files.push({
    name: 'README.txt',
    data: readme([
      `${options.baseName}: HD pack`,
      `master: ${master.width} × ${master.height} px, lossless PNG`,
      `social and wallpaper sizes: ${PACK_PRESETS.join(', ')}`,
      options.credit ? `Map data: ${options.credit}` : '',
    ]),
  })
  options.onProgress('Building ZIP…')
  return zipBlob(files)
}

/**
 * Each visible layer as its own PNG (transparent but for topography), plus two composition
 * posters with the same layers: the current arrangement and its unfolded (or stacked) twin.
 */
export async function renderLayersPack(
  map: MapLibreMap,
  preset: PosterSizePreset,
  settings: StackPosterSettings,
  previewMapWidth: number,
  previewMapHeight: number,
  options: { baseName: string; credit: string; onProgress: (label: string) => void; signal?: AbortSignal },
) {
  const limit = Math.min(4096, maxRenderSide() || 4096)
  const scale = limit / Math.max(previewMapWidth, previewMapHeight)
  const width = Math.round(previewMapWidth * scale)
  const height = Math.round(previewMapHeight * scale)
  const files: { name: string; data: Blob | string }[] = []
  for (const [index, slice] of settings.slices.entries()) {
    options.onProgress(`Rendering layer ${index + 1} of ${settings.slices.length}: ${slice.title}`)
    const canvas = await renderSlice(map, slice.id, width, height, previewMapWidth, options.signal)
    files.push({
      name: `layers/${slice.index}-${slice.id}.png`,
      data: await canvasBlob(settings.shape === 'circle' ? centreSquare(canvas) : canvas),
    })
  }
  const twin = settings.mode === 'unfold' ? 'stack' : 'unfold'
  for (const mode of [settings.mode, twin] as const) {
    options.onProgress(`Composing the ${mode} poster…`)
    const canvas = await renderStackPoster(
      map,
      preset,
      { ...settings, mode },
      previewMapWidth,
      previewMapHeight,
      () => undefined,
      options.signal,
    )
    files.push({ name: `${options.baseName}-${mode}-${preset.id}.png`, data: await canvasBlob(canvas) })
  }
  files.push({
    name: 'README.txt',
    data: readme([
      `${options.baseName}: six-layer source pack`,
      `layers: ${settings.slices.map((slice) => `${slice.index} ${slice.title}`).join(', ')}`,
      `each layer ${settings.shape === 'circle' ? Math.min(width, height) : width} px wide; only topography is opaque`,
      'The two composition posters contain the same selected layers as the source files.',
      options.credit ? `Map data: ${options.credit}` : '',
    ]),
  })
  options.onProgress('Building ZIP…')
  return zipBlob(files)
}
