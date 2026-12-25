import { flag, given, many, number, one, text, type Cim } from './cim.js'
import { colorOf, type ProjectColor } from './colors.js'
import { scalesOf } from './renderers.js'
import { symbolOf, type Fill } from './symbols.js'

export type ProjectFont = {
  family: string
  /** In points. */
  size: number
  bold: boolean
  italic: boolean
  underline?: boolean
  color?: ProjectColor
  halo?: { color?: ProjectColor; size: number }
}
export type LabelLanguage = 'Arcade' | 'VBScript' | 'JScript' | 'Python'
export type ProjectLabelClass = {
  name: string
  on: boolean
  expression: string
  language: LabelLanguage
  /** Which features it labels. All of them when left out. */
  where?: string
  font: ProjectFont
  /** Where Maplex puts it, which ArcGIS Pro uses unless a map says otherwise, and where the standard engine does. */
  placement: { point?: string; line?: string; polygon?: string }
  standard: { point?: string; line?: string; polygon?: string }
  /** Whether Maplex may break it over lines, put it outside its polygon, or let it reach past the feature (in points). */
  stack: boolean
  outside: boolean
  overrun: number
  minScale?: number
  maxScale?: number
}

export function fontOf(cim: Cim | undefined): ProjectFont {
  const symbol = cim?.type === 'CIMSymbolReference' ? one(cim.symbol) : cim
  const fill = (value: unknown) => symbolOf(one(value))?.layers.find((l): l is Fill => l.kind === 'fill')?.color
  const style = text(symbol?.fontStyleName) ?? 'Regular'
  const halo = one(symbol?.haloSymbol)
  const size = number(symbol?.haloSize) ?? 0
  return given<ProjectFont>({
    family: text(symbol?.fontFamilyName) ?? 'Tahoma',
    size: number(symbol?.height) ?? 10,
    bold: /bold|black|heavy/i.test(style),
    italic: /italic|oblique/i.test(style),
    underline: flag(symbol?.underline) || undefined,
    color: fill(symbol?.symbol) ?? colorOf(one(symbol?.color)),
    halo: halo && size > 0 ? given({ color: fill(halo), size }) : undefined,
  })
}

/** Above, on or below the line, as the standard engine is told. */
function standardLine(cim: Cim | undefined) {
  if (!cim) return
  const offset = flag(cim.above) || flag(cim.below) || flag(cim.left) || flag(cim.right)
  const curved = flag(cim.produceCurvedLabels)
  if (flag(cim.horizontal)) return offset && !flag(cim.onTop) ? 'OffsetHorizontalFromLine' : 'CenteredHorizontalOnLine'
  return `${offset && !flag(cim.onTop) ? 'Offset' : 'Centered'}${curved ? 'Curved' : 'Straight'}${offset && !flag(cim.onTop) ? 'From' : 'On'}Line` // prettier-ignore
}
export function labelsOf(value: unknown): ProjectLabelClass[] {
  return many(value).map((cim, i) => {
    const maplex = one(cim.maplexLabelPlacementProperties)
    const standard = one(cim.standardLabelPlacementProperties)
    const language = text(cim.expressionEngine)
    const { minimumScale: minScale, maximumScale: maxScale } = cim
    return given<ProjectLabelClass>({
      name: text(cim.name) ?? `Class ${i + 1}`,
      on: flag(cim.visibility, true),
      expression: text(cim.expression) ?? '',
      language: (['Arcade', 'JScript', 'Python'] as const).find((l) => l === language) ?? 'VBScript',
      where: text(cim.whereClause),
      font: fontOf(one(cim.textSymbol)),
      placement: given({
        point: text(maplex?.pointPlacementMethod),
        line: text(maplex?.linePlacementMethod),
        polygon: text(maplex?.polygonPlacementMethod),
      }),
      standard: given({
        point: text(standard?.pointPlacementMethod),
        line: standardLine(one(standard?.lineLabelPosition)),
        polygon: text(standard?.polygonPlacementMethod),
      }),
      stack: flag(maplex?.canStackLabel),
      outside: flag(maplex?.canPlaceLabelOutsidePolygon),
      overrun: flag(maplex?.canOverrunFeature) ? (number(maplex?.maximumLabelOverrun) ?? 0) : 0,
      ...scalesOf({ minScale, maxScale }),
    })
  })
}
