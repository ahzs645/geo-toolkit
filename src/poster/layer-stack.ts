/**
 * An exploded stack of map layers ("deconstructed city"): plates seen from above at an angle,
 * fanned out, or laid flat side by side. Orthographic, so every plate is an affine image of a
 * flat rectangle: the same matrix places it with CSS for a live preview and on a 2D canvas for
 * export, and both show the same picture.
 */
import type { PosterRect } from './layout.js'

export type LayerStackMode = 'stack' | 'cascade' | 'unfold'

export const LAYER_STACK_MODES: readonly { id: LayerStackMode; label: string }[] = [
  { id: 'stack', label: '3D stack' },
  { id: 'cascade', label: 'Cascade' },
  { id: 'unfold', label: 'Unfold' },
]

export const LAYER_STACK_DEFAULTS = { spread: 0.78, tilt: 61, rotate: -34 } as const

export interface LayerStackOptions {
  mode: LayerStackMode
  count: number
  /** Size of one plate in its own pixels. */
  plateWidth: number
  plateHeight: number
  /** Distance between plates, 0–1. */
  spread?: number
  /** Degrees the plates lean back from facing the viewer (0 = flat, top-down). Stack and cascade. */
  tilt?: number
  /** Degrees each plate is turned in its own plane. Stack and cascade. */
  rotate?: number
}

/** a, b, c, d, e, f as in CanvasRenderingContext2D.transform and CSS matrix(). */
export type AffineMatrix = readonly [number, number, number, number, number, number]

export interface LayerPlacement {
  /** The layer's position in the input, 0 = bottom. */
  index: number
  /** From plate pixels (origin at the plate's centre) to stage pixels (origin at the stage centre). */
  matrix: AffineMatrix
}

const RADIANS = Math.PI / 180

function plateMatrix(rotate: number, tilt: number, shiftX: number, shiftY: number, elevation: number): AffineMatrix {
  const r = rotate * RADIANS
  const cosTilt = Math.cos(tilt * RADIANS)
  const sinTilt = Math.sin(tilt * RADIANS)
  // Rotate in the plate's plane, lean back by the tilt (y shortens by cos), lift by the elevation.
  const a = Math.cos(r)
  const b = Math.sin(r) * cosTilt
  const c = -Math.sin(r)
  const d = Math.cos(r) * cosTilt
  return [a, b, c, d, a * shiftX + c * shiftY, b * shiftX + d * shiftY - elevation * sinTilt]
}

/** Grid of `count` plates: two rows from four plates up, three columns for six. */
export function unfoldGrid(count: number): { columns: number; rows: number } {
  const rows = count <= 3 ? 1 : Math.max(1, Math.round(Math.sqrt(count / 1.5)))
  return { columns: Math.ceil(count / rows), rows }
}

/** Plates in paint order (back to front). */
export function layerStackPlacements(options: LayerStackOptions): LayerPlacement[] {
  const { mode, count, plateWidth: w, plateHeight: h } = options
  if (!(count >= 0 && Number.isInteger(count))) throw new RangeError('count must be a whole number')
  if (!(w > 0 && h > 0)) throw new RangeError('Plate size must be positive')
  const spread = Math.max(0, Math.min(1, options.spread ?? LAYER_STACK_DEFAULTS.spread))
  const tilt = Math.max(0, Math.min(89, options.tilt ?? LAYER_STACK_DEFAULTS.tilt))
  const rotate = options.rotate ?? LAYER_STACK_DEFAULTS.rotate
  const middle = (count - 1) / 2
  const placements: LayerPlacement[] = []
  for (let index = 0; index < count; index++) {
    const step = index - middle
    if (mode === 'unfold') {
      const { columns, rows } = unfoldGrid(count)
      const gap = 0.04 + spread * 0.1
      // The bottom layer comes last, so the grid reads top-left from the top of the stack.
      const slot = count - 1 - index
      const column = slot % columns
      const row = Math.floor(slot / columns)
      const x = (column - (columns - 1) / 2) * w * (1 + gap)
      const y = (row - (rows - 1) / 2) * h * (1 + gap)
      placements.push({ index, matrix: [1, 0, 0, 1, x, y] })
    } else if (mode === 'cascade') {
      placements.push({
        index,
        matrix: plateMatrix(rotate, tilt, step * spread * w * 0.36, -step * spread * h * 0.1, step * spread * h * 0.2),
      })
    } else {
      placements.push({ index, matrix: plateMatrix(rotate, tilt, 0, 0, step * spread * h * 0.46) })
    }
  }
  return placements
}

/** Where plate point (u, v), from the plate's centre, lands on the stage. */
export function layerStackPoint(matrix: AffineMatrix, u: number, v: number): { x: number; y: number } {
  const [a, b, c, d, e, f] = matrix
  return { x: a * u + c * v + e, y: b * u + d * v + f }
}

/** Bounding box of all plates on the stage. */
export function layerStackBounds(placements: readonly LayerPlacement[], plateWidth: number, plateHeight: number) {
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const { matrix } of placements) {
    for (const [u, v] of [
      [-plateWidth / 2, -plateHeight / 2],
      [plateWidth / 2, -plateHeight / 2],
      [plateWidth / 2, plateHeight / 2],
      [-plateWidth / 2, plateHeight / 2],
    ]) {
      const point = layerStackPoint(matrix, u, v)
      left = Math.min(left, point.x)
      right = Math.max(right, point.x)
      top = Math.min(top, point.y)
      bottom = Math.max(bottom, point.y)
    }
  }
  if (!placements.length) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Scale and centre that fit the stack's bounds inside `area`. */
export function fitLayerStack(
  placements: readonly LayerPlacement[],
  plateWidth: number,
  plateHeight: number,
  area: PosterRect,
): { scale: number; x: number; y: number } {
  const bounds = layerStackBounds(placements, plateWidth, plateHeight)
  if (!bounds.width || !bounds.height) return { scale: 1, x: area.x + area.width / 2, y: area.y + area.height / 2 }
  const scale = Math.min(area.width / bounds.width, area.height / bounds.height)
  return {
    scale,
    x: area.x + area.width / 2 - (bounds.x + bounds.width / 2) * scale,
    y: area.y + area.height / 2 - (bounds.y + bounds.height / 2) * scale,
  }
}

/** CSS transform for an absolutely positioned plate whose centre sits at the stage centre. */
export function layerStackCss(matrix: AffineMatrix): string {
  return `matrix(${matrix.map((value) => +value.toFixed(5)).join(', ')})`
}

export interface PaintLayerStackOptions {
  placements: readonly LayerPlacement[]
  /** One image per input layer (by `index`); null skips a plate. */
  images: readonly (CanvasImageSource | null)[]
  plateWidth: number
  plateHeight: number
  /** Where on the canvas the stack is fitted. */
  area: PosterRect
  shape?: 'plate' | 'circle'
  /** Plate backing under each image, such as a translucent white. */
  plateFill?: string
  plateStroke?: string
  shadow?: string
  /** Text beside each plate's right edge (by `index`); omit for none. */
  labels?: readonly (string | null)[]
  labelColor?: string
  labelFont?: string
}

/** Paint the plates back to front into `area`. */
export function paintLayerStack(context: CanvasRenderingContext2D, options: PaintLayerStackOptions): void {
  const { placements, images, plateWidth: w, plateHeight: h } = options
  const fit = fitLayerStack(placements, w, h, options.area)
  const circle = options.shape === 'circle'
  const radius = Math.min(w, h) / 2
  const outline = () => {
    context.beginPath()
    if (circle) context.arc(0, 0, radius, 0, Math.PI * 2)
    else context.rect(-w / 2, -h / 2, w, h)
  }
  for (const placement of placements) {
    const image = images[placement.index]
    if (!image) continue
    context.save()
    context.translate(fit.x, fit.y)
    context.scale(fit.scale, fit.scale)
    context.transform(...placement.matrix)
    if (options.shadow) {
      context.save()
      context.shadowColor = options.shadow
      context.shadowBlur = Math.min(w, h) * 0.05
      context.shadowOffsetY = Math.min(w, h) * 0.02
      outline()
      context.fillStyle = options.plateFill ?? 'rgba(255, 255, 255, 0.01)'
      context.fill()
      context.restore()
    } else if (options.plateFill) {
      outline()
      context.fillStyle = options.plateFill
      context.fill()
    }
    outline()
    context.save()
    context.clip()
    context.drawImage(image, -w / 2, -h / 2, w, h)
    context.restore()
    if (options.plateStroke) {
      outline()
      context.strokeStyle = options.plateStroke
      context.lineWidth = 1.5 / fit.scale
      context.stroke()
    }
    context.restore()
  }
  if (!options.labels) return
  context.save()
  context.fillStyle = options.labelColor ?? '#1d2429'
  context.font = options.labelFont ?? `600 ${Math.max(10, options.area.width * 0.016)}px system-ui, sans-serif`
  context.textBaseline = 'middle'
  context.textAlign = 'left'
  for (const placement of placements) {
    const label = options.labels[placement.index]
    if (!label) continue
    // The plate's right-most corner on screen, then a little further right.
    let best = { x: -Infinity, y: 0 }
    for (const [u, v] of [
      [w / 2, -h / 2],
      [w / 2, h / 2],
      [-w / 2, -h / 2],
      [-w / 2, h / 2],
    ]) {
      const point = layerStackPoint(placement.matrix, u, v)
      if (point.x > best.x) best = point
    }
    context.fillText(label, fit.x + best.x * fit.scale + options.area.width * 0.02, fit.y + best.y * fit.scale)
  }
  context.restore()
}
