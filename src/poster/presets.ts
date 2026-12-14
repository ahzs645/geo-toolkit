/** Output sizes for posters, wallpapers and social images. Pure data; no browser needed. */
export type PosterSizeCategory = 'print' | 'wallpaper' | 'social'

export interface PosterSizePreset {
  id: string
  category: PosterSizeCategory
  label: string
  /** Short human description: physical size and density, device or platform. */
  spec: string
  width: number
  height: number
  /** Print density the pixel size was chosen for. Absent for screen sizes. */
  dpi?: number
}

const CM_PER_INCH = 2.54

/** Pixels for a physical print: the longer side is capped at `maxSide` and the density lowered to fit. */
export function printPixels(
  widthCm: number,
  heightCm: number,
  dpi: number,
  maxSide = Infinity,
): { width: number; height: number; dpi: number } {
  if (!(widthCm > 0 && heightCm > 0 && dpi > 0)) throw new RangeError('Print sizes and density must be positive')
  const longest = Math.max(widthCm, heightCm) / CM_PER_INCH
  const density = Math.min(dpi, maxSide / longest)
  return {
    width: Math.round((widthCm / CM_PER_INCH) * density),
    height: Math.round((heightCm / CM_PER_INCH) * density),
    dpi: density,
  }
}

function print(id: string, label: string, widthCm: number, heightCm: number, unit: 'cm' | 'in' = 'cm') {
  const size = printPixels(widthCm, heightCm, 300, 7200)
  const physical =
    unit === 'in'
      ? `${+(widthCm / CM_PER_INCH).toFixed(1)} × ${+(heightCm / CM_PER_INCH).toFixed(1)} in`
      : `${+widthCm.toFixed(1)} × ${+heightCm.toFixed(1)} cm`
  const density = Math.round(size.dpi)
  return {
    id,
    category: 'print',
    label,
    spec: `${physical} · ${density} ${density >= 300 ? 'DPI' : 'PPI'}`,
    ...size,
  } satisfies PosterSizePreset
}

/**
 * Common print, wallpaper and social sizes. Prints are 300 DPI with the long side capped
 * at 7200 px (A1 and larger prints are lower density); screens are their native pixels.
 */
export const POSTER_SIZE_PRESETS: readonly PosterSizePreset[] = [
  print('a4', 'A4', 21, 29.7),
  print('a3', 'A3', 29.7, 42),
  print('a2', 'A2', 42, 59.4),
  print('a1', 'A1', 59.4, 84.1),
  print('50x70', '50 × 70 cm', 50, 70),
  print('us-letter', 'US Letter', 21.59, 27.94, 'in'),
  print('18x24', '18 × 24 in', 45.72, 60.96, 'in'),
  print('24x36', '24 × 36 in', 60.96, 91.44, 'in'),
  print('square-18', '18 × 18 in', 45.72, 45.72, 'in'),
  { id: 'desktop-4k', category: 'wallpaper', label: 'Desktop 4K', spec: '16:9 display', width: 3840, height: 2160 },
  {
    id: 'desktop-16x10',
    category: 'wallpaper',
    label: 'Laptop 16:10',
    spec: '16:10 display',
    width: 3840,
    height: 2400,
  },
  { id: 'ultrawide', category: 'wallpaper', label: 'Ultrawide', spec: '21:9 display', width: 5120, height: 2160 },
  {
    id: 'phone-large',
    category: 'wallpaper',
    label: 'Large phone',
    spec: 'Lock screen · 19.5:9',
    width: 1320,
    height: 2868,
  },
  { id: 'phone', category: 'wallpaper', label: 'Phone', spec: 'Lock screen · 19.5:9', width: 1206, height: 2622 },
  {
    id: 'phone-android',
    category: 'wallpaper',
    label: 'Android phone',
    spec: 'Lock screen · QHD+',
    width: 1440,
    height: 3120,
  },
  { id: 'tablet', category: 'wallpaper', label: 'Tablet', spec: '4:3 tablet', width: 2064, height: 2752 },
  { id: 'social-square', category: 'social', label: 'Square post', spec: '1:1 feed', width: 1080, height: 1080 },
  { id: 'social-portrait', category: 'social', label: 'Portrait post', spec: '4:5 feed', width: 1080, height: 1350 },
  { id: 'social-3x4', category: 'social', label: 'Editorial 3:4', spec: '3:4 note card', width: 1242, height: 1656 },
  { id: 'story', category: 'social', label: 'Story', spec: '9:16 full screen', width: 1080, height: 1920 },
  { id: 'link-card', category: 'social', label: 'Link card', spec: '16:9 feed card', width: 1200, height: 675 },
  { id: 'video-cover', category: 'social', label: 'Video cover', spec: '16:9 thumbnail', width: 1280, height: 720 },
  { id: 'banner', category: 'social', label: 'Profile banner', spec: '3:1 header', width: 1500, height: 500 },
]

export const POSTER_SIZE_CATEGORIES: readonly { id: PosterSizeCategory; label: string }[] = [
  { id: 'print', label: 'Print' },
  { id: 'wallpaper', label: 'Wallpaper' },
  { id: 'social', label: 'Social' },
]

export function posterPresetsIn(
  category: PosterSizeCategory,
  presets: readonly PosterSizePreset[] = POSTER_SIZE_PRESETS,
) {
  return presets.filter((preset) => preset.category === category)
}

export function findPosterPreset(id: string, presets: readonly PosterSizePreset[] = POSTER_SIZE_PRESETS) {
  return presets.find((preset) => preset.id === id)
}

/** The preset whose aspect ratio is closest to `ratio` (width / height). */
export function nearestPosterPreset(ratio: number, presets: readonly PosterSizePreset[] = POSTER_SIZE_PRESETS) {
  if (!presets.length) throw new RangeError('No presets to choose from')
  const target = Number.isFinite(ratio) && ratio > 0 ? Math.log(ratio) : 0
  let best = presets[0]
  let distance = Infinity
  for (const preset of presets) {
    const d = Math.abs(Math.log(preset.width / preset.height) - target)
    if (d < distance) {
      best = preset
      distance = d
    }
  }
  return best
}

/** Physical print size of a preset at its density, for display ("42 × 59.4 cm"). */
export function presetPrintSize(preset: PosterSizePreset): { widthCm: number; heightCm: number } | null {
  if (!preset.dpi) return null
  return {
    widthCm: (preset.width / preset.dpi) * CM_PER_INCH,
    heightCm: (preset.height / preset.dpi) * CM_PER_INCH,
  }
}
