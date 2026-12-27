/** The symbols, renderers and labels of web maps and services, in the terms of `/arcgis-project`. */
import { given, many, number, one, text, type Cim } from '../arcgis-project/cim.js'
import type { ProjectColor, ProjectRamp } from '../arcgis-project/colors.js'
import type { ProjectLabelClass } from '../arcgis-project/labels.js'
import type { ProjectPopup } from '../arcgis-project/popups.js'
import { scalesOf, type BreakClass, type Normalization, type ProjectRenderer, type UniqueClass } from '../arcgis-project/renderers.js' // prettier-ignore
import { nameOfShape, type Shape, type ShapePoint } from '../arcgis-project/shapes.js'
import { symbolOf, type ProjectSymbol, type Stroke, type SymbolPart } from '../arcgis-project/symbols.js'
import { plainWords } from '../arcgis-project/words.js'

/** `[red, green, blue, alpha]`, each up to 255. */
export function esriColor(value: unknown): ProjectColor | undefined {
  if (!Array.isArray(value) || value.length < 3) return
  const [r, g, b, a = 255] = value.map((part) => Math.min(255, Math.max(0, number(part) ?? 0)))
  const hex = '#' + [r, g, b].map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')
  return { hex, alpha: a / 255 }
}

/** Dashes and gaps, in widths of the line. */
const dashes: Record<string, number[]> = {
  Dash: [4, 3], Dot: [1, 3], DashDot: [4, 3, 1, 3], DashDotDot: [4, 3, 1, 3, 1, 3], LongDash: [8, 3], LongDashDot: [8, 3, 1, 3],
  ShortDash: [4, 1], ShortDot: [1, 1], ShortDashDot: [4, 1, 1, 1], ShortDashDotDot: [4, 1, 1, 1, 1, 1],
} // prettier-ignore
function strokeOf(json: Cim | undefined): Stroke | undefined {
  const color = esriColor(json?.color)
  const style = (text(json?.style) ?? 'esriSLSSolid').replace(/^esriSLS/, '')
  const width = number(json?.width) ?? 1
  if (!json || !color || style === 'Null' || !(width > 0)) return
  const dash = dashes[style]?.map((n) => n * Math.max(1, width))
  return given<Stroke>({ kind: 'stroke', color, width, dash })
}
/** The angle of each hatch: `Backward` rises to the right and `Forward` falls. */
const hatches: Record<string, number[]> = { Horizontal: [0], Vertical: [90], ForwardDiagonal: [135], BackwardDiagonal: [45], Cross: [0, 90], DiagonalCross: [45, 135] } // prettier-ignore

const round = (n: number) => Array.from({ length: n }, (_, i): ShapePoint => [Math.cos((2 * Math.PI * i) / n) / 2, Math.sin((2 * Math.PI * i) / n) / 2]) // prettier-ignore
const closed = (ring: ShapePoint[]): Shape => ({ closed: true, rings: [[...ring, ring[0]]] })
/** The shapes of simple markers, one high and wide. */
const shapes: Record<string, Shape> = {
  Circle: closed(round(24)),
  Square: closed([[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]]),
  Diamond: closed([[0, 0.5], [0.5, 0], [0, -0.5], [-0.5, 0]]),
  Triangle: closed([[-0.5, -0.5], [0, 0.5], [0.5, -0.5]]),
  Cross: { closed: false, rings: [[[-0.5, 0], [0.5, 0]], [[0, -0.5], [0, 0.5]]] },
  X: { closed: false, rings: [[[-0.5, -0.5], [0.5, 0.5]], [[-0.5, 0.5], [0.5, -0.5]]] },
} // prettier-ignore

/** A CIM symbol of a web map writes its colours as four numbers up to 255, where a project names their kind. */
function withColors(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withColors)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => {
      const color =
        /^(color|tintColor|oldColor|newColor)$/.test(key) &&
        Array.isArray(part) &&
        part.length >= 3 &&
        part.every(Number.isFinite)
      return [key, color ? { type: 'CIMRGBColor', values: [...part.slice(0, 3), ((part[3] ?? 255) / 255) * 100] } : withColors(part)] // prettier-ignore
    }),
  )
}

/** One symbol: a simple one of Esri's JSON, a picture, or a CIM symbol such as ArcGIS Pro's. `size` puts another size on it. */
export function esriSymbol(json: Cim | undefined, size?: number): ProjectSymbol | undefined {
  if (!json) return
  const type = text(json.type) ?? ''
  if (type.startsWith('CIM')) return symbolOf(withColors(json) as Cim)
  const other: string[] = []
  const made = (geometry: ProjectSymbol['geometry'], layers: (SymbolPart | undefined)[]): ProjectSymbol => ({ geometry, layers: layers.flatMap((layer) => layer ?? []), other }) // prettier-ignore
  switch (type) {
    case 'esriSLS': {
      if (one(json.marker)) other.push('Arrows of the line')
      const line = strokeOf(size === undefined ? json : { ...json, width: size })
      return made('line', [line])
    }
    case 'esriSFS': {
      const style = (text(json.style) ?? 'esriSFSSolid').replace(/^esriSFS/, '')
      const color = esriColor(json.color)
      const lines = hatches[style]
      return made('polygon', [
        strokeOf(one(json.outline)),
        ...(!color || style === 'Null' ? [] : lines ? lines.map((angle): SymbolPart => ({ kind: 'hatch', angle, separation: 6, lines: [{ kind: 'stroke', color, width: 0.75 }] })) : [{ kind: 'fill', color } as const]), // prettier-ignore
      ])
    }
    case 'esriSMS': {
      const style = (text(json.style) ?? 'esriSMSCircle').replace(/^esriSMS/, '')
      const high = size ?? number(json.size) ?? 12
      const fill = esriColor(json.color)
      const outline = one(json.outline)
      const line = strokeOf(outline)
      const unit = shapes[style]
      if (!unit) other.push(style === 'Path' ? 'The shape of its marker' : `The marker ${style}`)
      const turn = (-(number(json.angle) ?? 0) * Math.PI) / 180
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)]
      const [dx, dy] = [number(json.xoffset) ?? 0, number(json.yoffset) ?? 0]
      const { rings, closed: whole } = unit ?? shapes.Circle
      const shape: Shape = { closed: whole, rings: rings.map((ring) => ring.map(([x, y]): ShapePoint => [(x * cos - y * sin) * high + dx, (x * sin + y * cos) * high + dy])) } // prettier-ignore
      return made('point', [
        {
          kind: 'marker',
          size: high,
          parts: [given({ shape, name: nameOfShape(shape), fill: whole ? fill : undefined, stroke: line ? { color: line.color, width: line.width } : whole || !fill ? undefined : { color: fill, width: 1 } })], // prettier-ignore
        },
      ])
    }
    case 'esriPMS':
    case 'esriPFS': {
      const data = text(json.imageData)
      const url = data ? `data:${text(json.contentType) ?? 'image/png'};base64,${data}` : (text(json.url) ?? '')
      if (number(json.angle)) other.push('The turn of its picture')
      const height = number(json.height) ?? 15
      const width = number(json.width) ?? height
      return made(type === 'esriPFS' ? 'polygon' : 'point', [
        type === 'esriPFS' ? strokeOf(one(json.outline)) : undefined,
        { kind: 'picture', url, height: size === undefined ? height : (size * height) / Math.max(width, height), swaps: [] }, // prettier-ignore
      ])
    }
    default:
      return { geometry: 'other', layers: [], other: [`The symbol ${type.replace(/^esri/, '') || 'of another kind'}`] }
  }
}
/** Pictures that a service or a map only names, with the addresses to read them from. */
export const pictureAt = (url: string, layer: string | undefined) =>
  /^(data|https):/.test(url) ? url
  : /^http:/.test(url) ? url.replace(/^http:/, 'https:')
  : url && layer ? `${layer}/images/${url}`
  : '' // prettier-ignore

type Stop = { value: number; label?: string }
const stopsOf = (value: unknown) => many(value).flatMap((stop) => { const at = number(stop.value); return at === undefined ? [] : [{ ...stop, value: at, label: text(stop.label) }] }).sort((a, b) => a.value - b.value) as (Cim & Stop)[] // prettier-ignore

/** Sizes that a variable gives by the scale of the map. */
function sizesByScale(variable: Cim): ProjectSymbol['sizes'] {
  const sizes = stopsOf(variable.stops).flatMap(({ value, size }) => (value > 0 && number(size) !== undefined ? [{ scale: value, size: number(size)! }] : [])) // prettier-ignore
  return sizes.length > 1 ? sizes : undefined
}
/** A size that itself changes with the scale is taken as it is in the middle of its scales. */
const sizeOf = (value: unknown): number | undefined => {
  const plain = number(value)
  if (plain !== undefined) return plain
  const sizes = sizesByScale(one(value) ?? {}) ?? []
  return sizes[Math.floor((sizes.length - 1) / 2)]?.size
}
const normalizedBy = (json: Cim): Normalization | undefined => {
  const field = text(json.normalizationField)
  if (json.normalizationType === 'esriNormalizeByLog') return { by: 'log' }
  if (json.normalizationType === 'esriNormalizeByPercentOfTotal') return given<Normalization>({ by: 'percent', total: number(json.normalizationTotal) }) // prettier-ignore
  return field ? { by: 'field', field } : undefined
}
const expressionOf = (json: Cim) => text(json.valueExpression)
const amount = (n: number) => n.toLocaleString('en-CA', { maximumFractionDigits: 2 })
const steps = 5

/**
 * A renderer, and what of it these terms have no room for. Sizes that grow evenly with a value come out as five
 * classes, since a map of simple symbols has no other way to draw them.
 */
export function esriRenderer(json: Cim | undefined): { renderer?: ProjectRenderer; lost: string[] } {
  if (!json) return { lost: [] }
  const lost: string[] = []
  const variables = many(json.visualVariables)
  const byScale = variables.find((v) => v.type === 'sizeInfo' && text(v.valueExpression) === '$view.scale')
  const sizes = byScale && sizesByScale(byScale)
  const draw = (symbol: Cim | undefined, size?: number) => {
    const made = esriSymbol(symbol, size)
    // A variable for the outline is not one for the size of a marker.
    return made && sizes && (made.geometry === 'point') === (byScale!.target !== 'outline') ? { ...made, sizes } : made
  }
  const color = variables.find((v) => v.type === 'colorInfo')
  const size = variables.find((v) => v.type === 'sizeInfo' && v !== byScale)
  for (const { type } of variables) {
    if (type === 'rotationInfo') lost.push('Symbols turned by a field')
    if (type === 'transparencyInfo') lost.push('Transparency by a field')
  }
  const others = one(json.defaultSymbol) && { label: text(json.defaultLabel) ?? '<all other values>', symbol: draw(one(json.defaultSymbol)) } // prettier-ignore
  const infos = json.type === 'classBreaks' ? many(json.classBreakInfos) : []
  const single = json.type === 'simple' ? one(json.symbol) : json.type === 'classBreaks' && infos.length <= 1 ? (one(infos[0]?.symbol) ?? one(json.defaultSymbol)) : undefined // prettier-ignore

  if (single && color) {
    const stops = stopsOf(color.stops)
    const [min, max] = [stops[0]?.value, stops[stops.length - 1]?.value]
    const shades = stops.flatMap(({ value, color: shade }): ProjectRamp['stops'] => {
      const made = esriColor(shade)
      return made ? [[max > min ? (value - min) / (max - min) : 0, made]] : []
    })
    if (shades.length > 1 && max > min) {
      if (size) lost.push(`Sizes by ${text(size.field) ?? 'an expression'}`)
      return {
        renderer: given<ProjectRenderer>({
          type: 'unclassed', field: text(color.field) ?? '', expression: expressionOf(color), normalization: normalizedBy(color), min, max, ramp: { kind: 'continuous', stops: shades },
          symbol: draw(single), low: stops[0].label ?? amount(min), high: stops[stops.length - 1].label ?? amount(max), heading: headingOf(color, json),
        }),
        lost,
      } // prettier-ignore
    }
  }
  if (single && size) {
    const known = stopsOf(size.stops)
    const [low, high] = [number(size.minDataValue) ?? known[0]?.value, number(size.maxDataValue) ?? known[known.length - 1]?.value] // prettier-ignore
    const [least, most] = [
      sizeOf(size.minSize ?? known[0]?.size),
      sizeOf(size.maxSize ?? known[known.length - 1]?.size),
    ]
    if (low !== undefined && high !== undefined && least !== undefined && most !== undefined && high > low) {
      const at = (value: number) => {
        const after = known.findIndex((stop) => stop.value >= value)
        if (known.length < 2) return least + ((most - least) * (value - low)) / (high - low)
        if (after <= 0) return after ? most : least
        const [a, b] = [known[after - 1], known[after]]
        return (number(a.size) ?? least) + (((number(b.size) ?? most) - (number(a.size) ?? least)) * (value - a.value)) / (b.value - a.value || 1) // prettier-ignore
      }
      const wide = (high - low) / steps
      const classes = Array.from({ length: steps }, (_, i): BreakClass => {
        const [from, to] = [low + wide * i, i === steps - 1 ? high : low + wide * (i + 1)]
        // What lies past the ends is drawn as the ends are.
        return given({ upper: i === steps - 1 ? Number.MAX_VALUE : to, label: i === steps - 1 ? `> ${amount(from)}` : `${i ? amount(from) + ' - ' : '≤ '}${amount(to)}`, symbol: draw(single, at((from + to) / 2)) }) // prettier-ignore
      })
      lost.push('Sizes that grow evenly with the value are drawn in five steps')
      if (color) lost.push('Its colours by a field')
      const field = text(size.field) ?? text(json.field) ?? ''
      return {
        renderer: given<ProjectRenderer>({
          type: 'breaks', by: 'size', field, expression: expressionOf(size), method: 'EqualInterval', heading: headingOf(size, json), normalization: normalizedBy(size), classes, background: draw(one(json.backgroundFillSymbol)),
          others: json.type === 'simple' ? undefined : others, descending: false,
        }),
        lost,
      } // prettier-ignore
    }
  }
  if (size) lost.push(`Sizes by ${text(size.field) ?? 'an expression'}`)
  if (color) lost.push(`Colours by ${text(color.field) ?? 'an expression'}`)
  switch (json.type) {
    case 'simple':
      return { renderer: given<ProjectRenderer>({ type: 'simple', symbol: draw(one(json.symbol)), label: text(json.label) }), lost } // prettier-ignore
    case 'uniqueValue': {
      const fields = [json.field1, json.field2, json.field3].flatMap((field) => text(field) ?? [])
      const between = text(json.fieldDelimiter) ?? ','
      const values = (value: unknown) => {
        const all = value === null || value === undefined ? '<Null>' : String(value)
        return fields.length > 1 ? all.split(between).map((part) => part.trim()) : [all]
      }
      const grouped = many(json.uniqueValueGroups).map((group) =>
        given({
          heading: text(group.heading),
          classes: many(group.classes).map((c): UniqueClass => given({ label: text(c.label) ?? '', values: (Array.isArray(c.values) ? (c.values as unknown[]) : []).map((v) => (Array.isArray(v) ? v.map(String) : values(v))), symbol: draw(one(c.symbol)), visible: true })), // prettier-ignore
        }),
      )
      const listed = many(json.uniqueValueInfos)
      const groups = grouped.length || !listed.length ? grouped : [{ classes: listed.map((c): UniqueClass => ({ label: text(c.label) ?? values(c.value).join(between), values: [values(c.value)], symbol: draw(one(c.symbol)), visible: true })) }] // prettier-ignore
      return { renderer: given<ProjectRenderer>({ type: 'unique', fields, expression: expressionOf(json), groups, others }), lost } // prettier-ignore
    }
    case 'classBreaks': {
      let from = number(json.minValue)
      const classes = infos.flatMap((c): BreakClass[] => {
        const upper = number(c.classMaxValue)
        const low = number(c.classMinValue) ?? from
        from = upper
        return upper === undefined ? [] : [given({ upper, label: text(c.label) ?? `${low === undefined ? '' : amount(low) + ' - '}${amount(upper)}`, symbol: draw(one(c.symbol)) })] // prettier-ignore
      })
      const sizesOf = classes.map(({ symbol }) => symbol?.layers.find((l) => l.kind === 'marker' || l.kind === 'picture' || (l.kind === 'stroke' && symbol.geometry === 'line'))) // prettier-ignore
      const high = new Set(sizesOf.map((l) => (l?.kind === 'marker' ? l.size : l?.kind === 'picture' ? l.height : l?.kind === 'stroke' ? l.width : 0))) // prettier-ignore
      const background = one(json.backgroundFillSymbol)
      return {
        renderer: given<ProjectRenderer>({
          type: 'breaks', by: background || high.size > 1 ? 'size' : 'color', field: text(json.field) ?? '', expression: expressionOf(json), heading: headingOf(json),
          method: (text(json.classificationMethod) ?? 'Manual').replace(/^esriClassify/, ''), min: number(json.minValue), normalization: normalizedBy(json),
          classes: classes.sort((a, b) => a.upper - b.upper), background: draw(background), others, descending: false,
        }),
        lost,
      } // prettier-ignore
    }
    case 'heatmap': {
      const stops = many(json.colorStops).flatMap((stop): ProjectRamp['stops'] => {
        const [at, shade] = [number(stop.ratio), esriColor(stop.color)]
        return at === undefined || !shade || !shade.alpha ? [] : [[at, shade]]
      })
      return {
        renderer: given<ProjectRenderer>({ type: 'heat', field: text(json.field), radius: number(json.radius) ?? number(json.blurRadius) ?? 18, ramp: stops.length > 1 ? { kind: 'continuous', stops } : undefined, dynamic: false }), // prettier-ignore
        lost,
      }
    }
    default:
      return { renderer: { type: 'other', name: String(json.type ?? 'unknown') }, lost }
  }
}
const headingOf = (...from: Cim[]) =>
  from.map((json) => text(one(json.legendOptions)?.title) ?? text(json.valueExpressionTitle)).find((title) => title)

/** A label written with fields in braces or square brackets, as an expression that joins fields and text. */
function joined(template: string): string {
  if (/\bCONCAT\b/i.test(template) && /\[/.test(template)) return template.replace(/\s+CONCAT\s+/gi, ' & ')
  if (!/\{[^}]+\}/.test(template)) return template
  return template.split(/(\{[^}]+\})/).filter(Boolean).map((part) => (part[0] === '{' ? `[${part.slice(1, -1)}]` : `"${part.replace(/"/g, '""')}"`)).join(' & ') // prettier-ignore
}
/** `AboveRight` of a point is `NorthEastOfPoint` of Maplex. */
function sideOf(placement: string) {
  const [, up, across] = /^Point.*?(Above|Below|Center)(Left|Right|Center)/.exec(placement) ?? []
  if (!up || (up === 'Center' && across === 'Center')) return 'CenteredOnPoint'
  return `${{ Above: 'North', Below: 'South', Center: '' }[up]}${{ Left: 'West', Right: 'East', Center: '' }[across]}OfPoint` // prettier-ignore
}
export const esriLabels = (value: unknown): ProjectLabelClass[] =>
  many(value).map((json, i) => {
    const info = one(json.labelExpressionInfo)
    const arcade = text(info?.expression)
    const placement = (text(json.labelPlacement) ?? '').replace(/^esriServer(Polygon|Line|Point)(Label)?Placement/, '$1') // prettier-ignore
    const symbol = one(json.symbol)
    const font = one(symbol?.font)
    const halo = number(symbol?.haloSize) ?? 0
    const where = {
      point: placement.startsWith('Point') ? sideOf(placement) : undefined,
      line: placement.startsWith('Line') ? (/^Line(Above|Below)/.test(placement) ? 'OffsetCurvedFromLine' : 'CenteredCurvedOnLine') : undefined, // prettier-ignore
      polygon: 'HorizontalInPolygon',
    }
    return given<ProjectLabelClass>({
      name: text(json.name) ?? `Class ${i + 1}`,
      on: true,
      expression: arcade ?? joined(text(info?.value) ?? text(json.labelExpression) ?? ''),
      language: arcade ? 'Arcade' : 'VBScript',
      where: text(json.where),
      font: given({
        family: text(font?.family) ?? 'Arial',
        size: number(font?.size) ?? 12,
        bold: /bold/.test(text(font?.weight) ?? ''),
        italic: /italic|oblique/.test(text(font?.style) ?? ''),
        underline: font?.decoration === 'underline' || undefined,
        color: esriColor(symbol?.color),
        halo: halo > 0 && esriColor(symbol?.haloColor) ? { color: esriColor(symbol?.haloColor), size: halo } : undefined, // prettier-ignore
      }),
      placement: given(where),
      standard: {},
      stack: true,
      outside: false,
      overrun: 0,
      ...scalesOf(json),
    })
  })

export function esriPopup(json: Cim | undefined, on: boolean): ProjectPopup | undefined {
  if (!json) return on ? undefined : { on, title: '', expressions: [], other: [] }
  const infos = many(json.fieldInfos)
  const elements = many(json.popupElements)
  const listed = elements.filter((e) => e.type === 'fields')
  const shown = (listed.length ? listed.flatMap((e) => many(e.fieldInfos).length ? many(e.fieldInfos) : infos) : elements.length || text(json.description) ? [] : infos).filter((f) => f.visible !== false) // prettier-ignore
  const words = elements.length ? elements.filter((e) => e.type === 'text').map((e) => plainWords(e.text)) : [plainWords(json.description)] // prettier-ignore
  const other = [
    ...(many(json.mediaInfos).length || elements.some((e) => e.type === 'media') ? ['Charts and pictures'] : []),
    ...(elements.some((e) => e.type === 'expression') ? ['Content made by Arcade'] : []),
    ...(elements.some((e) => e.type === 'attachments') || (!elements.length && json.showAttachments === true) ? ['Attachments'] : []), // prettier-ignore
    ...(elements.some((e) => e.type === 'relationship') ? ['Related records'] : []),
  ]
  // A field that only an element names is formatted as the pop-up formats it.
  const labelOf = new Map(infos.map((f) => [text(f.fieldName), text(f.label)]))
  return given<ProjectPopup>({
    on,
    title: plainWords(json.title),
    text: words.filter(Boolean).join('\n\n') || undefined,
    // One that says nothing at all is the usual one.
    fields:
      !infos.length && !shown.length && !words.some(Boolean) && !elements.length
        ? undefined
        : shown.flatMap((f) => {
            const name = text(f.fieldName)
            const format = one(f.format) ?? one(infos.find((i) => i.fieldName === name)?.format)
            return name ? [given({ name, label: text(f.label) ?? labelOf.get(name) ?? name, decimals: number(format?.places), thousands: format?.digitSeparator === undefined ? undefined : format.digitSeparator === true })] : [] // prettier-ignore
          }),
    expressions: many(json.expressionInfos).flatMap((e) => (text(e.name) && text(e.expression) ? [{ name: text(e.name)!, title: text(e.title) ?? '', expression: text(e.expression)! }] : [])), // prettier-ignore
    other,
  })
}
