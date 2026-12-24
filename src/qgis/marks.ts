/** Pictures for QGIS's marker shapes and brush patterns, drawn once and handed to the map. */
export type Rgba = [number, number, number, number]
export const css = ([r, g, b, a]: Rgba) => `rgba(${r}, ${g}, ${b}, ${a})`

/** Corners on a circle of radius 1, first one at the top. */
const star = (n: number, inner = 1) =>
  Array.from({ length: inner === 1 ? n : n * 2 }, (_, i, all = inner === 1 ? n : n * 2) => {
    const [a, r] = [(2 * Math.PI * i) / all, i % 2 && inner !== 1 ? inner : 1]
    return [Math.sin(a) * r, -Math.cos(a) * r]
  })
// Within -1..1, y down. Open shapes are only stroked.
const CLOSED: Record<string, number[][]> = {
  square: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
  square_with_corners: [[-0.6, -1], [0.6, -1], [1, -0.6], [1, 0.6], [0.6, 1], [-0.6, 1], [-1, 0.6], [-1, -0.6]],
  diamond: [[-1, 0], [0, -1], [1, 0], [0, 1]],
  pentagon: star(5),
  hexagon: star(6),
  octagon: star(8).map(([x, y]) => { const [c, s] = [Math.cos(Math.PI / 8), Math.sin(Math.PI / 8)]; return [x * c - y * s, x * s + y * c] }),
  triangle: [[-1, 1], [1, 1], [0, -1]],
  equilateral_triangle: star(3),
  star: star(5, 0.382),
  arrow: [[0, -1], [0.5, -0.5], [0.25, -0.5], [0.25, 1], [-0.25, 1], [-0.25, -0.5], [-0.5, -0.5]],
  filled_arrowhead: [[0, 0], [-1, 1], [-1, -1]],
  cross_fill: [[-1, -0.2], [-1, 0.2], [-0.2, 0.2], [-0.2, 1], [0.2, 1], [0.2, 0.2], [1, 0.2], [1, -0.2], [0.2, -0.2], [0.2, -1], [-0.2, -1], [-0.2, -0.2]],
  asterisk_fill: star(8, 0.35),
  quarter_square: [[-1, -1], [0, -1], [0, 0], [-1, 0]],
  half_square: [[-1, -1], [0, -1], [0, 1], [-1, 1]],
  diagonal_half_square: [[-1, -1], [1, 1], [-1, 1]],
  right_half_triangle: [[0, 1], [1, 1], [0, -1]],
  left_half_triangle: [[0, 1], [-1, 1], [0, -1]],
} // prettier-ignore
const OPEN: Record<string, number[][][]> = {
  cross: [[[-1, 0], [1, 0]], [[0, -1], [0, 1]]],
  cross2: [[[-1, -1], [1, 1]], [[1, -1], [-1, 1]]],
  line: [[[0, -1], [0, 1]]],
  arrowhead: [[[-1, -1], [0, 0], [-1, 1]]],
} // prettier-ignore

export type Mark = {
  shape: string
  size: number
  fill: Rgba
  stroke: Rgba
  strokeWidth: number
  text?: string
  font?: string
}
export type Picture = { width: number; height: number; data: Uint8ClampedArray | Uint8Array }
type Pen = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

function drawn(width: number, height: number, ratio: number, draw: (c: Pen) => void): Picture {
  const [w, h] = [Math.max(1, Math.ceil(width * ratio)), Math.max(1, Math.ceil(height * ratio))]
  const canvas = document.createElement('canvas')
  Object.assign(canvas, { width: w, height: h })
  const c = canvas.getContext('2d')!
  c.scale(ratio, ratio)
  draw(c)
  return c.getImageData(0, 0, w, h)
}

function drawMark(c: Pen, m: Mark, picture?: CanvasImageSource) {
  const r = Math.max(0.5, m.size / 2)
  c.fillStyle = css(m.fill)
  c.strokeStyle = css(m.stroke)
  c.lineWidth = m.strokeWidth || 0.5
  c.lineJoin = 'bevel'
  if (picture) return c.drawImage(picture, -r, -r, r * 2, r * 2)
  if (m.text) {
    c.font = `${m.size}px ${JSON.stringify(m.font ?? 'sans-serif')}, sans-serif`
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(m.text, 0, 0)
    if (m.strokeWidth) c.strokeText(m.text, 0, 0)
    return
  }
  c.beginPath()
  if (OPEN[m.shape]) {
    for (const run of OPEN[m.shape]) run.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x * r, y * r))
    c.stroke()
    return
  }
  const turn = { semi_circle: 1, third_circle: 2 / 3, quarter_circle: 1 / 2 }[m.shape]
  if (CLOSED[m.shape]) CLOSED[m.shape].forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x * r, y * r))
  else if (turn) {
    c.moveTo(0, 0)
    c.arc(0, 0, r, -Math.PI, -Math.PI + turn * Math.PI)
  } else c.arc(0, 0, r, 0, Math.PI * 2)
  c.closePath()
  c.fill()
  if (m.strokeWidth) c.stroke()
}

/** A marker as a square picture with the marker's point in the middle. `picture` stands in for the shape when given. */
export function markPicture(m: Mark, ratio = 2, picture?: CanvasImageSource): Picture {
  const wide = Math.max(0.5, m.size / 2) * 2 + m.strokeWidth * 2 + 4
  return drawn(wide, wide, ratio, (c) => {
    c.translate(wide / 2, wide / 2)
    drawMark(c, m, picture)
  })
}

type Point = [number, number]
type Step = Record<string, unknown> & { draw: string; opacity?: number }

/** Where a line's markers go: each place with the line's direction there, in radians. */
export function placesAlong(run: Point[], where: string, interval = 0): [number, number, number][] {
  const legs = run.slice(1).map((b, i) => {
    const a = run[i]
    return { a, b, long: Math.hypot(b[0] - a[0], b[1] - a[1]), turn: Math.atan2(b[1] - a[1], b[0] - a[0]) }
  })
  const kept = legs.filter((l) => l.long > 0)
  if (!kept.length) return []
  const total = kept.reduce((n, l) => n + l.long, 0)
  const at = (d: number): [number, number, number] => {
    for (const l of kept) {
      if (d <= l.long)
        return [l.a[0] + ((l.b[0] - l.a[0]) * d) / l.long, l.a[1] + ((l.b[1] - l.a[1]) * d) / l.long, l.turn]
      d -= l.long
    }
    const last = kept[kept.length - 1]
    return [last.b[0], last.b[1], last.turn]
  }
  if (where === 'first') return [at(0)]
  if (where === 'last') return [at(total)]
  if (where === 'middle') return kept.map((l) => [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2, l.turn])
  if (where === 'centre') return [at(total / 2)]
  if (where === 'vertex')
    return [
      ...kept.map((l, i): [number, number, number] => {
        const before = i ? kept[i - 1].turn : l.turn
        return [l.a[0], l.a[1], Math.atan2(Math.sin(before) + Math.sin(l.turn), Math.cos(before) + Math.cos(l.turn))]
      }),
      at(total),
    ]
  const out: [number, number, number][] = []
  for (let d = 0; interval > 0.5 && d <= total && out.length < 5000; d += interval) out.push(at(d))
  return out
}

/** Draws a shape with a symbol's steps straight onto a canvas, for what plugins draw over the map. */
export function drawSymbol(c: Pen, steps: Step[], kind: 0 | 1 | 2, parts: Point[][][]) {
  const mark = (m: Step, [x, y, turn]: [number, number, number]) => {
    c.save()
    c.globalAlpha *= m.opacity ?? 1
    c.translate(x, y)
    c.rotate(turn + (Number(m.angle ?? 0) * Math.PI) / 180)
    const [dx, dy] = (m.offset as Point | undefined) ?? [0, 0]
    c.translate(dx, dy)
    drawMark(c, m as unknown as Mark)
    c.restore()
  }
  const trace = (rings: Point[][], close: boolean) => {
    c.beginPath()
    for (const ring of rings) {
      ring.forEach(([x, y], i) => c[i ? 'lineTo' : 'moveTo'](x, y))
      if (close) c.closePath()
    }
  }
  const stroke = (color: Rgba, width: number, dash: number[] | null, cap = 'butt', join = 'bevel') => {
    if (!width) return
    c.strokeStyle = css(color)
    c.lineWidth = Math.abs(width)
    c.lineCap = cap as CanvasLineCap
    c.lineJoin = join as CanvasLineJoin
    c.setLineDash((dash ?? []).map((n) => n * Math.abs(width)))
    c.stroke()
  }
  for (const st of steps)
    for (const rings of parts) {
      c.save()
      if (st.draw === 'marker' && kind === 0) rings.flat().forEach((p) => mark(st, [p[0], p[1], 0]))
      c.globalAlpha *= st.opacity ?? 1
      if (st.draw === 'line') {
        trace(rings, kind === 2)
        stroke(st.color as Rgba, st.width as number, st.dash as number[] | null, st.cap as string, st.join as string)
      }
      if (st.draw === 'along')
        for (const ring of rings)
          for (const [x, y, turn] of placesAlong(ring, st.where as string, Math.abs(st.interval as number)))
            for (const m of st.marks as Step[]) mark(m, [x, y, st.rotate ? turn : 0])
      if (st.draw === 'centre') {
        const all = rings[0] ?? []
        const n = all.length || 1
        const mid = [all.reduce((s, p) => s + p[0], 0) / n, all.reduce((s, p) => s + p[1], 0) / n]
        for (const m of st.marks as Step[]) mark(m, [mid[0], mid[1], 0])
      }
      if (st.draw === 'fill' || st.draw === 'hatch') {
        trace(rings, true)
        const tile = (p: Picture) => {
          const cell = document.createElement('canvas')
          Object.assign(cell, { width: p.width, height: p.height })
          cell.getContext('2d')!.putImageData(p as ImageData, 0, 0)
          return c.createPattern(cell, 'repeat')!
        }
        const paint =
          st.draw === 'hatch'
            ? tile(hatchPicture(st.color as Rgba, st.angle as number, Math.abs(st.distance as number), st.width as number, 1)) // prettier-ignore
            : st.pattern
              ? tile(brushPicture(st.pattern as string, st.fill as Rgba, 1))
              : st.fill
                ? css(st.fill as Rgba)
                : null
        if (paint) {
          c.fillStyle = paint
          c.fill('evenodd')
        }
        if (st.draw === 'fill') stroke(st.stroke as Rgba, st.strokeWidth as number, st.dash as number[] | null)
      }
      c.restore()
    }
}

const DENSE: Record<string, number> = { dense1: 0.94, dense2: 0.88, dense3: 0.63, dense4: 0.5, dense5: 0.37, dense6: 0.12, dense7: 0.06 } // prettier-ignore
/** One repeat of a brush: Qt's hatches and stipples, 8 pixels to the repeat. */
export function brushPicture(pattern: string, color: Rgba, ratio = 2): Picture {
  return drawn(8, 8, ratio, (c) => {
    c.strokeStyle = c.fillStyle = css(color)
    if (DENSE[pattern]) {
      const order = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] // an even 4 x 4 stipple
      for (let i = 0; i < 64; i++)
        if ((order[(i % 4) + 4 * (Math.floor(i / 8) % 4)] + 0.5) / 16 < DENSE[pattern])
          c.fillRect(i % 8, Math.floor(i / 8), 1, 1)
      return
    }
    const line = (...p: number[]) => {
      c.beginPath()
      c.moveTo(p[0], p[1])
      c.lineTo(p[2], p[3])
      c.stroke()
    }
    if (pattern === 'horizontal' || pattern === 'cross') line(0, 4, 8, 4)
    if (pattern === 'vertical' || pattern === 'cross') line(4, 0, 4, 8)
    for (const k of [-8, 0, 8]) {
      if (pattern === 'b_diagonal' || pattern === 'diagonal_x') line(k - 1, 9, k + 9, -1)
      if (pattern === 'f_diagonal' || pattern === 'diagonal_x') line(k - 1, -1, k + 9, 9)
    }
  })
}

/** Parallel lines `distance` apart at an angle (degrees, anticlockwise from level), as one repeating picture. */
export function hatchPicture(color: Rgba, angle: number, distance: number, width: number, ratio = 2): Picture {
  const a = ((angle % 180) + 180) % 180
  const t = (a * Math.PI) / 180
  const d = Math.max(1.5, distance)
  const level = Math.abs(Math.sin(t)) < 0.02
  const upright = Math.abs(Math.cos(t)) < 0.02
  const w = level ? 8 : Math.min(256, Math.max(2, Math.round((d / Math.abs(Math.sin(t))) * ratio) / ratio))
  const h = upright ? 8 : Math.min(256, Math.max(2, Math.round((d / Math.abs(Math.cos(t))) * ratio) / ratio))
  return drawn(w, h, ratio, (c) => {
    c.strokeStyle = css(color)
    c.lineWidth = width
    for (const k of [-1, 0, 1]) {
      c.beginPath()
      const [x0, x1] = level ? [-1, w + 1] : upright ? [w / 2, w / 2] : [(k - 1) * w, (k + 2) * w]
      const [y0, y1] = level ? [h / 2, h / 2] : upright ? [-1, h + 1] : a < 90 ? [2 * h, -h] : [-h, 2 * h]
      c.moveTo(x0, y0)
      c.lineTo(x1, y1)
      c.stroke()
    }
  })
}
