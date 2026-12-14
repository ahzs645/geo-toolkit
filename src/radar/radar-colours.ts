import { colourAt, parseColourTable, type ColourTable, type Rgba } from './colour-table.js'
import { HYDROMETEOR_CLASSES, isRangeFolded, level3Value, type Level3Kind, type Level3Scale } from './nexrad-level3.js'

/**
 * Colours for radar codes: a 256-entry lookup (4 bytes a code) from a product's scale and a colour
 * table, and this toolkit's own default tables for each product. The defaults are written here,
 * not taken from any viewer's palette. DOM-free.
 */

/** Range folding's purple, as most viewers draw it. */
export const RANGE_FOLDED: Rgba = [140, 70, 190, 255]

/** A lookup of 256 colours (RGBA bytes) for a product's codes. */
export function codeColours(
  scale: Level3Scale,
  colourOf: (value: number) => Rgba | null,
  { rangeFolded = RANGE_FOLDED }: { rangeFolded?: Rgba | null } = {},
): Uint8Array {
  const lut = new Uint8Array(256 * 4)
  for (let code = 0; code < 256; code += 1) {
    let colour: Rgba | null = null
    if (isRangeFolded(scale, code)) colour = rangeFolded
    else {
      const value = level3Value(scale, code)
      if (value !== null) colour = colourOf(value)
    }
    if (colour) lut.set(colour, code * 4)
  }
  return lut
}

/** `codeColours` through a colour table. */
export const tableCodeColours = (scale: Level3Scale, table: ColourTable, rangeFolded?: Rgba | null) =>
  codeColours(scale, (value) => colourAt(table, value), { rangeFolded })

const DEFAULT_TEXT: Record<Exclude<Level3Kind, 'hydrometeor'>, string> = {
  reflectivity: `Product: BR
Units: dBZ
Step: 10
Color: 5 150 200 230 60 130 220
Color: 15 60 130 220 40 200 90
Color: 25 40 200 90 20 130 40
Color: 35 250 230 60 245 150 30
Color: 45 245 150 30 220 30 30
Color: 55 220 30 30 150 0 60
Color: 65 230 120 230 255 255 255
Color: 75 255 255 255`,
  velocity: `Product: BV
Units: m/s
Step: 10
Color: -40 0 250 160 0 120 60
Color: -10 0 120 60 120 150 130
Color: 0 150 120 120 140 20 30
Color: 10 140 20 30 255 80 100
Color: 40 255 170 180`,
  zdr: `Product: ZDR
Units: dB
Step: 1
Color: -2 90 90 90 160 160 160
Color: 0 160 160 160 70 120 220
Color: 1 70 120 220 60 190 90
Color: 2 60 190 90 245 220 60
Color: 3 245 220 60 230 70 40
Color: 5 230 70 40 230 120 230
Color: 8 255 255 255`,
  cc: `Product: CC
Units:
Step: 0.1
Color: 0.2 40 40 110 70 90 200
Color: 0.7 70 90 200 60 190 120
Color: 0.9 60 190 120 245 220 60
Color: 0.95 245 220 60 220 60 40
Color: 0.99 220 60 40 160 30 120
Color: 1.05 160 30 120`,
  kdp: `Product: KDP
Units: deg/km
Step: 1
Color: -1 120 120 120 70 120 220
Color: 0.5 70 120 220 60 190 90
Color: 1.5 60 190 90 245 220 60
Color: 3 245 220 60 220 50 40
Color: 6 220 50 40`,
}

/** This toolkit's default table for a product (every kind but the hydrometeor classes). */
export function defaultRadarTable(kind: Exclude<Level3Kind, 'hydrometeor'>): ColourTable {
  return parseColourTable(DEFAULT_TEXT[kind])
}

/** A colour for each hydrometeor class, by its code. */
export const HYDROMETEOR_COLOURS: Readonly<Record<number, Rgba>> = {
  10: [120, 120, 120, 255],
  20: [80, 60, 40, 255],
  30: [180, 220, 255, 255],
  40: [120, 170, 240, 255],
  50: [40, 80, 220, 255],
  60: [60, 190, 90, 255],
  70: [20, 120, 40, 255],
  80: [240, 220, 60, 255],
  90: [240, 150, 60, 255],
  100: [220, 40, 40, 255],
  110: [160, 20, 120, 255],
  120: [255, 120, 255, 255],
  140: [200, 200, 200, 255],
  150: RANGE_FOLDED,
}

/** The hydrometeor classes' lookup (product 165), with their labels for a legend. */
export function hydrometeorColours(): { lut: Uint8Array; legend: { label: string; colour: Rgba }[] } {
  const lut = new Uint8Array(256 * 4)
  for (const [code, colour] of Object.entries(HYDROMETEOR_COLOURS)) lut.set(colour, Number(code) * 4)
  const legend = HYDROMETEOR_CLASSES.map(({ code, label }) => ({ label, colour: HYDROMETEOR_COLOURS[code] }))
  return { lut, legend }
}
