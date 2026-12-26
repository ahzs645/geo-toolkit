import type { Mark, Point } from './marks.js'
import { lineMarks, lineLength, type TextStyle } from './text-marks.js'

export interface Box {
  width: number
  height: number
}

/* ---- Scale bar ---- */
export const SCALE_UNITS = {
  Kilometers: { metres: 1000, short: 'km' },
  Meters: { metres: 1, short: 'm' },
  Miles: { metres: 1609.344, short: 'mi' },
  Feet: { metres: 0.3048, short: 'ft' },
  'Nautical Miles': { metres: 1852, short: 'NM' },
  Yards: { metres: 0.9144, short: 'yd' },
} as const
export type ScaleUnit = keyof typeof SCALE_UNITS
export type ScaleBarStyle = 'line' | 'alternating'
/** Which marks of a scale bar have their number, as ArcGIS Pro names it. */
export const SCALE_NUMBERS = {
  none: 'No numbers',
  ends: 'Ends',
  divisions: 'Divisions',
  midpoint: 'Divisions and first midpoint',
  subdivisions: 'Divisions and first subdivisions',
} as const
export type ScaleNumbers = keyof typeof SCALE_NUMBERS

/** The largest 1, 2, 2.5 or 5 × 10ⁿ that is not over a value. */
export function roundDown(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value) + 1e-9)
  return [5, 2.5, 2, 1].find((step) => step * power <= value * (1 + 1e-9))! * power
}
export interface ScaleBarOptions {
  /** The map's scale as the number after "1:". */
  scale: number
  units?: ScaleUnit
  divisions?: number
  /** What a division stands for. Left out, it is the largest round one that fits; given, the bar is as long as it comes out. */
  division?: number
  subdivisions?: number
  style?: ScaleBarStyle
  /** What stands after the last number, in place of the unit's short name. */
  label?: string
  numbers?: ScaleNumbers
  size?: number
  color?: string
  /** The rest of how it is written, and its colour where that is not the bar's. */
  text?: TextStyle
}
/** A scale bar that fits its box: round divisions, as wide as they can be. */
export function scaleBarMarks(
  box: Box,
  {
    scale,
    units = 'Kilometers',
    divisions = 2,
    division: asked,
    subdivisions = 4,
    style = 'line',
    label: name = SCALE_UNITS[units].short,
    numbers = 'divisions',
    size = 10,
    color = '#000000',
    text,
  }: ScaleBarOptions,
) {
  const unit = SCALE_UNITS[units]
  const letters: TextStyle = { color, ...text, size }
  const wide = (words: string) => lineLength(words, letters)
  const label = (value: number) => Number(value.toPrecision(6)).toLocaleString('en-US', { maximumFractionDigits: 6 })
  /** Points on the page for one unit on the ground. */
  const perUnit = ((unit.metres / scale) * 72) / 0.0254
  // The labels at the ends stand half outside the bar, and the unit after the last one.
  const room = (value: number) => box.width - wide('0') / 2 - wide(label(value * divisions)) / 2 - wide(' ' + name)
  if (!(scale > 0) || (!asked && room(1) <= 0)) return { marks: [] as Mark[], division: 0, width: 0 }
  let division = asked || roundDown(room(1) / perUnit / divisions)
  while (!asked && division * divisions * perUnit > room(division)) division = roundDown(division * 0.999)
  const left = wide('0') / 2
  const width = division * perUnit
  const bar = Math.max(4, size * 0.6)
  const top = size * 1.25
  const marks: Mark[] = []
  const at = (i: number) => left + i * width
  if (style === 'line') {
    marks.push({
      type: 'path',
      points: [
        [at(0), top + bar],
        [at(divisions), top + bar],
      ],
      stroke: color,
      strokeWidth: 1,
    })
    for (let i = 0; i <= divisions; i++)
      marks.push({
        type: 'path',
        points: [
          [at(i), top],
          [at(i), top + bar],
        ],
        stroke: color,
        strokeWidth: 1,
      })
    for (let i = 1; i < subdivisions; i++)
      marks.push({
        type: 'path',
        points: [
          [at(i / subdivisions), top + bar / 2],
          [at(i / subdivisions), top + bar],
        ],
        stroke: color,
        strokeWidth: 0.75,
      })
  } else {
    const steps = [
      ...Array.from({ length: subdivisions }, (_, i) => i / subdivisions),
      ...Array.from({ length: divisions }, (_, i) => i + 1),
    ]
    steps.slice(0, -1).forEach((from, i) =>
      marks.push({
        type: 'rect',
        x: at(from),
        y: top,
        width: at(steps[i + 1]) - at(from),
        height: bar,
        fill: i % 2 ? '#ffffff' : color,
        stroke: color,
        strokeWidth: 0.75,
      }),
    )
  }
  const whole = Array.from({ length: divisions + 1 }, (_, i) => i)
  const inFirst = Array.from({ length: subdivisions - 1 }, (_, i) => (i + 1) / subdivisions)
  const numbered = {
    none: [],
    ends: [0, divisions],
    divisions: whole,
    midpoint: subdivisions % 2 ? whole : [...whole, 0.5],
    subdivisions: [...whole, ...inFirst],
  }[numbers]
  for (const i of numbered)
    marks.push(...lineMarks(label(i * division), { x: at(i), y: size, align: 'center' }, letters))
  marks.push(...lineMarks(' ' + name, { x: at(divisions) + wide(label(divisions * division)) / 2, y: size }, letters))
  // Its width goes from the box's left side to the end of the unit.
  return { marks, division, width: box.width - room(division) + divisions * width }
}

/* ---- North arrow ---- */
export const NORTH_ARROWS = ['Arrow', 'Half arrow', 'Compass'] as const
export type NorthArrow = (typeof NORTH_ARROWS)[number]
/** An arrow in the middle of its box. `rotation` turns it clockwise, in degrees. */
export function northArrowMarks(
  { width, height }: Box,
  style: NorthArrow = 'Arrow',
  { rotation = 0, color = '#000000' } = {},
): Mark[] {
  // Drawn about the middle of a box of 100 by 100.
  const k = Math.min(width, height) / 100
  const turn = (rotation * Math.PI) / 180
  const at = (x: number, y: number): Point => [
    width / 2 + (x * Math.cos(turn) - y * Math.sin(turn)) * k,
    height / 2 + (x * Math.sin(turn) + y * Math.cos(turn)) * k,
  ]
  const area = (fill: string, ...points: [number, number][]): Mark => ({
    type: 'path',
    closed: true,
    points: points.map(([x, y]) => at(x, y)),
    fill,
    stroke: color,
    strokeWidth: 1.5 * k,
  })
  const letter = (y: number, size: number): Mark => {
    // The letter stays upright and is centred on its place.
    const [x, middle] = at(0, y)
    return {
      type: 'text',
      x,
      y: middle + size * k * 0.36,
      text: 'N',
      size: size * k,
      bold: true,
      color,
      align: 'center',
    }
  }
  if (style === 'Half arrow')
    return [area(color, [0, -18], [0, 34], [-20, 48]), area('#ffffff', [0, -18], [0, 34], [20, 48]), letter(-36, 28)]
  if (style === 'Compass') {
    const points = [0, 90, 180, 270].flatMap((angle) => {
      const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)]
      const spin = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c + 8]
      const tip = angle ? -32 : -40
      return [
        area(color, spin(0, 0), spin(0, tip), spin(-7, -7)),
        area('#ffffff', spin(0, 0), spin(0, tip), spin(7, -7)),
      ]
    })
    return [...points, letter(-42, 16)]
  }
  return [area(color, [0, -20], [22, 48], [0, 34], [-22, 48]), letter(-36, 28)]
}
