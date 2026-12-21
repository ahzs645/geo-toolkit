import type { DrawingPoint } from './coordinates.js'

/** Centre, extent and optional clockwise rotation in CSS pixels and radians. */
export interface LabelBox {
  x: number
  y: number
  width: number
  height: number
  angle?: number
}
export interface LabelCandidate<T> {
  /** Try these placements in order. Each alternative can contain several glyphs or lines. */
  alternatives: readonly (readonly LabelBox[])[]
  value?: T
  minZoom?: number
  maxZoom?: number
  priority?: number
  allowOverlap?: boolean
  allowClipping?: boolean
}
export interface PlacedLabel<T> {
  value?: T
  boxes: readonly LabelBox[]
  index: number
}
function extent(box: LabelBox): LabelBox {
  const a = box.angle ?? 0,
    c = Math.abs(Math.cos(a)),
    s = Math.abs(Math.sin(a))
  return { ...box, width: box.width * c + box.height * s, height: box.height * c + box.width * s }
}
function contains(box: LabelBox, [x, y]: DrawingPoint, slop: number) {
  const dx = x - box.x,
    dy = y - box.y
  const angle = box.angle ?? 0,
    c = Math.cos(angle),
    s = Math.sin(angle)
  return Math.abs(dx * c + dy * s) <= box.width / 2 + slop && Math.abs(dy * c - dx * s) <= box.height / 2 + slop
}

/** Create one layout per frame. Reservations and earlier calls have precedence. */
export function createLabelLayout<T>({
  width,
  height,
  zoom,
  obstacles = [],
  gap = 0,
}: {
  width: number
  height: number
  zoom: number
  obstacles?: readonly LabelBox[]
  gap?: number
}) {
  const occupied = obstacles.map(extent)
  const placed: PlacedLabel<T>[] = []
  function place(item: LabelCandidate<T>): PlacedLabel<T> | undefined {
    if (zoom < (item.minZoom ?? -Infinity) || zoom >= (item.maxZoom ?? Infinity)) return
    for (const [index, boxes] of item.alternatives.entries()) {
      if (!boxes.length) continue
      const bounds = boxes.map(extent)
      if (bounds.some((b) => ![b.x, b.y, b.width, b.height].every(Number.isFinite) || b.width <= 0 || b.height <= 0))
        continue
      if (item.allowClipping) {
        if (
          !bounds.some(
            (b) =>
              b.x + b.width / 2 > 0 &&
              b.x - b.width / 2 < width &&
              b.y + b.height / 2 > 0 &&
              b.y - b.height / 2 < height,
          )
        )
          continue
      } else if (
        bounds.some(
          (b) =>
            b.x - b.width / 2 < 0 || b.x + b.width / 2 > width || b.y - b.height / 2 < 0 || b.y + b.height / 2 > height,
        )
      )
        continue
      if (
        !item.allowOverlap &&
        bounds.some((b) =>
          occupied.some(
            (o) =>
              Math.abs(b.x - o.x) < (b.width + o.width) / 2 + gap &&
              Math.abs(b.y - o.y) < (b.height + o.height) / 2 + gap,
          ),
        )
      )
        continue
      occupied.push(...bounds)
      const result = { index, boxes, value: item.value }
      placed.push(result)
      return result
    }
  }
  function placeAll(items: readonly LabelCandidate<T>[]) {
    return [...items].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)).flatMap((item) => place(item) ?? [])
  }
  function hit(point: DrawingPoint, slop = 0) {
    // Actual letters beat a neighbouring label's expanded touch target.
    for (const padding of slop > 0 ? [0, slop] : [0]) {
      for (let i = placed.length - 1; i >= 0; i--) {
        const item = placed[i]
        if (item.value !== undefined && item.boxes.some((box) => contains(box, point, padding))) return item
      }
    }
  }
  return { place, placeAll, hit }
}
export type LabelLayout<T> = ReturnType<typeof createLabelLayout<T>>

export interface DrawingLabel<T> extends Omit<LabelCandidate<T>, 'alternatives' | 'priority'> {
  /** Candidate centres for the first line, in preference order. */
  anchors: readonly DrawingPoint[]
  lines: readonly { text: string; font: string; height: number }[]
  color: string
  halo?: string
  angle?: number
}

/** Measure with the actual canvas font. Draw and register exactly one placement
 * for a name and its optional secondary lines. */
export function drawLabel<T>(ctx: CanvasRenderingContext2D, layout: LabelLayout<T>, label: DrawingLabel<T>) {
  const { angle = 0, lines } = label
  ctx.save()
  try {
    const widths = lines.map((line) => {
      ctx.font = line.font
      return ctx.measureText(line.text).width
    })
    const alternatives = label.anchors.map(([x, y]) => {
      let offset = 0
      return lines.map((line, i) => {
        const box = {
          x: x - offset * Math.sin(angle),
          y: y + offset * Math.cos(angle),
          angle,
          width: widths[i],
          height: line.height,
        }
        offset += line.height
        return box
      })
    })
    const result = layout.place({ ...label, alternatives })
    if (!result) return
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.fillStyle = label.color
    for (const [i, box] of result.boxes.entries()) {
      const { font, text, height } = lines[i]
      ctx.save()
      ctx.font = font
      if (angle) {
        ctx.translate(box.x, box.y)
        ctx.rotate(angle)
      }
      const x = angle ? 0 : box.x,
        y = angle ? 0 : box.y
      if (label.halo) {
        ctx.lineWidth = Math.min(5, height * 0.3)
        ctx.strokeStyle = label.halo
        ctx.strokeText(text, x, y)
      }
      ctx.fillText(text, x, y)
      ctx.restore()
    }
    return result
  } finally {
    ctx.restore()
  }
}
