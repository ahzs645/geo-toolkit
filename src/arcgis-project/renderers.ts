import { flag, given, many, number, one, text, texts, type Cim } from './cim.js'
import { colorOf, rampColor, rampOf, type ProjectColor, type ProjectRamp } from './colors.js'
import { symbolOf, type ProjectSymbol } from './symbols.js'

type Scales = { minScale?: number; maxScale?: number }
/** How values are turned into others before they are sorted into classes. */
export type Normalization = { by: 'field'; field: string } | { by: 'percent'; total?: number } | { by: 'log' }
export type UniqueClass = Scales & {
  label: string
  /** The values that belong to it: one text for each field. No value is `<Null>`. */
  values: string[][]
  symbol?: ProjectSymbol
  visible: boolean
}
export type BreakClass = { upper: number; label: string; symbol?: ProjectSymbol }
type Classification = {
  field: string
  /** The Arcade expression that is used in place of the field. */
  expression?: string
  /** Pro's name for it: `NaturalBreaks`, `Quantile`, `Manual`… */
  method: string
  /** Where the first class begins. */
  min?: number
  heading?: string
}
export type StretchType = 'None' | 'MinimumMaximum' | 'PercentMinimumMaximum' | 'StandardDeviations' | 'HistogramEqualize' | (string & {}) // prettier-ignore
export type ProjectRenderer =
  | { type: 'simple'; symbol?: ProjectSymbol; label?: string }
  | {
      type: 'unique'
      fields: string[]
      expression?: string
      groups: { heading?: string; classes: UniqueClass[] }[]
      /** The symbol of every other value, where those are drawn. */
      others?: { label: string; symbol?: ProjectSymbol }
      ramp?: ProjectRamp
    }
  | ({
      type: 'breaks'
      by: 'color' | 'size'
      normalization?: Normalization
      /** From the lowest up. */
      classes: BreakClass[]
      /** What lies under the symbols of polygons drawn by size. */
      background?: ProjectSymbol
      others?: { label: string; symbol?: ProjectSymbol }
      ramp?: ProjectRamp
      /** Whether Contents lists the highest class first. */
      descending: boolean
    } & Classification)
  | {
      type: 'unclassed'
      field: string
      expression?: string
      normalization?: Normalization
      min: number
      max: number
      ramp: ProjectRamp
      /** What the colours are put on. */
      symbol?: ProjectSymbol
      low?: string
      high?: string
      heading?: string
    }
  | { type: 'heat'; field?: string; radius: number; ramp?: ProjectRamp; dynamic: boolean; low?: string; high?: string }
  | { type: 'stretch'; stretch: StretchType; band: number; ramp?: ProjectRamp; invert: boolean; gamma: number; clip?: [low: number, high: number]; deviations?: number; ends?: [low: number, high: number]; low?: string; high?: string } // prettier-ignore
  | ({ type: 'rasterBreaks'; classes: { upper: number; label: string; color?: ProjectColor }[]; ramp?: ProjectRamp } & Classification) // prettier-ignore
  | {
      type: 'rasterUnique'
      field: string
      groups: {
        heading?: string
        classes: { label: string; values: string[]; color?: ProjectColor; visible: boolean }[]
      }[]
      others?: { label: string; color?: ProjectColor }
    }
  | { type: 'rgb'; bands: [red: number, green: number, blue: number]; stretch: StretchType; gamma: number; clip?: [low: number, high: number]; deviations?: number } // prettier-ignore
  | {
      type: 'relief'
      ramp?: ProjectRamp
      altitude?: number
      azimuth?: number
      zFactor?: number
      multidirectional: boolean
    }
  /** One that is not described, by its CIM type. */
  | { type: 'other'; name: string }

/** A scale of 0 stands for none. */
export const scalesOf = (cim: Cim | undefined): Scales =>
  given({ minScale: number(cim?.minScale) || undefined, maxScale: number(cim?.maxScale) || undefined })

function normalizationOf(cim: Cim): Normalization | undefined {
  const field = text(cim.normalizationField)
  if (cim.normalizationType === 'Field' && field) return { by: 'field', field: plainField(field) }
  if (cim.normalizationType === 'PercentOfTotal') return given<Normalization>({ by: 'percent', total: number(cim.normalizationTotal) }) // prettier-ignore
  return cim.normalizationType === 'Log' ? { by: 'log' } : undefined
}
/** With a join, fields are written with their table: `Countries.NAME`, or `main.Countries.NAME`. */
export const plainField = (name: string) => name.slice(name.lastIndexOf('.') + 1)
const expressionOf = (cim: Cim) => text(one(cim.valueExpressionInfo)?.expression)
const othersOf = (cim: Cim, on: boolean) =>
  on
    ? given({ label: text(cim.defaultLabel) ?? '<all other values>', symbol: symbolOf(one(cim.defaultSymbol)) })
    : undefined

function unclassedOf(cim: Cim, variable: Cim): ProjectRenderer {
  const breaks = many(cim.breaks)
  const lowest = number(variable.minValue) ?? 0
  const highest = number(variable.maxValue) ?? number(breaks[breaks.length - 1]?.upperBound) ?? 0
  const field = text(cim.field) ?? /\[([^\]]+)\]|\$feature\.(\w+)/.exec(text(variable.expression) ?? '')?.[1] ?? ''
  return given<ProjectRenderer>({
    type: 'unclassed',
    field: plainField(field),
    expression: expressionOf(cim) ?? expressionOf(variable),
    normalization: normalizationOf(variable) ?? normalizationOf(cim),
    min: Math.min(lowest, highest),
    max: Math.max(lowest, highest),
    ramp: rampOf(one(variable.colorRamp)) ?? rampOf(one(cim.colorRamp)) ?? { kind: 'continuous', stops: [] },
    symbol: symbolOf(one(breaks[0]?.symbol) ?? one(cim.defaultSymbol)),
    low: text(breaks[0]?.label),
    high: text(cim.minimumLabel),
    heading: text(cim.heading),
  })
}
const classification = (cim: Cim): Classification => ({
  field: plainField(text(cim.field) ?? ''),
  method: text(cim.classificationMethod) ?? 'NaturalBreaks',
  ...given({ min: number(cim.minimumBreak), heading: text(cim.heading), expression: expressionOf(cim) }),
})

export function rendererOf(cim: Cim | undefined): ProjectRenderer | undefined {
  if (!cim) return
  switch (cim.type) {
    case 'CIMSimpleRenderer':
      return given<ProjectRenderer>({ type: 'simple', symbol: symbolOf(one(cim.symbol)), label: text(cim.label) })
    case 'CIMUniqueValueRenderer':
      return given<ProjectRenderer>({
        type: 'unique',
        fields: texts(cim.fields).map(plainField),
        expression: expressionOf(cim),
        groups: many(cim.groups).map((group) =>
          given({
            heading: text(group.heading),
            classes: many(group.classes).map((c) =>
              given<UniqueClass>({
                label: text(c.label) ?? '',
                values: many(c.values).map((value) => texts(value.fieldValues)),
                symbol: symbolOf(one(c.symbol)),
                visible: flag(c.visible, true),
                ...scalesOf(one(c.symbol)),
              }),
            ),
          }),
        ),
        others: othersOf(cim, flag(cim.useDefaultSymbol) && flag(cim.isDefaultSymbolVisible, true)),
        ramp: rampOf(one(cim.colorRamp)),
      })
    case 'CIMClassBreaksRenderer': {
      const variable = many(cim.visualVariables).find((v) => v.type === 'CIMColorVisualVariable')
      if (cim.classBreakType === 'UnclassedColor' && variable) return unclassedOf(cim, variable)
      return given<ProjectRenderer>({
        type: 'breaks',
        by: cim.classBreakType === 'GraduatedSymbol' ? 'size' : 'color',
        ...classification(cim),
        normalization: normalizationOf(cim),
        classes: many(cim.breaks)
          .map((c) =>
            given<BreakClass>({
              upper: number(c.upperBound) ?? 0,
              label: text(c.label) ?? '',
              symbol: symbolOf(one(c.symbol)),
            }),
          ) // prettier-ignore
          .sort((a, b) => a.upper - b.upper),
        background: symbolOf(one(cim.backgroundSymbol)),
        others: othersOf(cim, flag(cim.useDefaultSymbol)),
        ramp: rampOf(one(cim.colorRamp)),
        descending: !flag(cim.showInAscendingOrder),
      })
    }
    case 'CIMHeatMapRenderer':
      return given<ProjectRenderer>({
        type: 'heat',
        field: text(cim.field) && plainField(text(cim.field)!),
        radius: number(cim.searchRadius) || number(cim.radius) || 25,
        ramp: rampOf(one(cim.colorScheme)),
        dynamic: flag(cim.autoAdjustPixelIntensity),
        low: text(cim.minLabel),
        high: text(cim.maxLabel),
      })
    case 'CIMRasterStretchColorizer': {
      const labels = many(cim.stretchClasses)
      const ends = flag(cim.useCustomStretchMinMax) ? [number(cim.customStretchMin), number(cim.customStretchMax)] : []
      return given<ProjectRenderer>({
        type: 'stretch',
        ...stretchOf(cim),
        band: number(cim.bandIndex) ?? 0,
        ramp: rampOf(one(cim.colorRamp)),
        invert: flag(cim.invert),
        gamma: flag(cim.useGammaStretch) ? (number(cim.gammaValue) ?? 1) : 1,
        ends: ends[0] !== undefined && ends[1] !== undefined ? [ends[0], ends[1]] : undefined,
        low: text(labels[0]?.label),
        high: text(labels[labels.length - 1]?.label),
      })
    }
    case 'CIMRasterClassifyColorizer':
      return given<ProjectRenderer>({
        type: 'rasterBreaks',
        ...classification(cim),
        classes: many(cim.classBreaks)
          .map((c) =>
            given({ upper: number(c.upperBound) ?? 0, label: text(c.label) ?? '', color: colorOf(one(c.color)) }),
          )
          .sort((a, b) => a.upper - b.upper),
        ramp: rampOf(one(cim.colorRamp)),
      })
    case 'CIMRasterUniqueValueColorizer':
      return given<ProjectRenderer>({
        type: 'rasterUnique',
        field: text(cim.fieldName) ?? 'Value',
        groups: many(cim.groups).map((group) =>
          given({
            heading: text(group.heading),
            classes: many(group.classes).map((c) => given({ label: text(c.label) ?? '', values: texts(c.values), color: colorOf(one(c.color)), visible: flag(c.visible, true) })), // prettier-ignore
          }),
        ),
        others: flag(cim.useDefaultColor) ? given({ label: text(cim.defaultLabel) ?? '', color: colorOf(one(cim.defaultColor)) }) : undefined, // prettier-ignore
      })
    case 'CIMRasterDiscreteColorColorizer':
      return { type: 'other', name: 'Discrete raster symbology' }
    case 'CIMRasterColorMapColorizer': {
      const values = Array.isArray(cim.values) ? texts(cim.values) : many(cim.colors).map((_, i) => String((number(cim.min) ?? 0) + i)) // prettier-ignore
      const labels = texts(cim.labels)
      const classes = many(cim.colors).map((color, i) => given({ label: labels[i] || values[i], values: [values[i]], color: colorOf(color), visible: true })) // prettier-ignore
      return { type: 'rasterUnique', field: 'Value', groups: [{ classes }] }
    }
    case 'CIMRasterRGBColorizer':
      return given<ProjectRenderer>({
        type: 'rgb',
        ...stretchOf(cim),
        bands: [number(cim.redBandIndex) ?? 0, number(cim.greenBandIndex) ?? 0, number(cim.blueBandIndex) ?? 0],
        gamma: flag(cim.useGammaStretch) ? (number(cim.gammaR) ?? 1) : 1,
      })
    case 'CIMRasterShadedReliefColorizer':
      return given<ProjectRenderer>({
        type: 'relief',
        ramp: rampOf(one(cim.colorRamp)),
        altitude: number(cim.altitude),
        azimuth: number(cim.azimuth),
        zFactor: number(cim.zFactor),
        multidirectional: cim.hillShadeType === 'Multidirectional',
      })
    default:
      return { type: 'other', name: String(cim.type ?? 'unknown').replace(/^CIM/, '') }
  }
}
const stretchOf = (cim: Cim) => {
  const stretch = text(cim.stretchType) ?? 'None'
  const clip = [number(cim.minPercent), number(cim.maxPercent)]
  return given({
    stretch,
    clip: stretch === 'PercentMinimumMaximum' ? ([clip[0] ?? 0, clip[1] ?? 0] as [number, number]) : undefined,
    deviations: stretch === 'StandardDeviations' ? (number(cim.standardDeviationParam) ?? number(cim.standardDeviationsParam)) : undefined, // prettier-ignore
  })
}
/** `count` colours across a ramp, as classes get them. */
export const rampColors = (ramp: ProjectRamp, count: number): ProjectColor[] =>
  Array.from({ length: count }, (_, i) => rampColor(ramp, count > 1 ? i / (count - 1) : 0)).flatMap(
    (color) => color ?? [],
  )
