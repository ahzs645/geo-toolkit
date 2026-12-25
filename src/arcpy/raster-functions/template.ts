import { rgbToHex } from '../../scales/color.js'
import { functionLayers, type FunctionInput, type FunctionStep } from './index.js'

/** A raster function template (.rft.xml): a chain whose rasters are still to be chosen. */
export type FunctionTemplate = {
  name: string
  description: string
  step: FunctionStep
  /** The names of the rasters it asks for. They stand in the chain where layers do. */
  asks: string[]
}
const children = (e: Element, tag: string) => Array.from(e.children).filter((c) => c.localName === tag)
const child = (e: Element | undefined, tag: string): Element | undefined => e && children(e, tag)[0]
const text = (e: Element | undefined) => e?.textContent?.trim() ?? ''
const kind = (e: Element | undefined) => (e?.getAttribute('xsi:type') ?? '').replace(/^.*:/, '')
/** The arguments of a template by their names. A variable gives its value, or itself where it asks for a raster. */
function argumentsOf(template: Element) {
  const all = child(template, 'Arguments')
  const values = child(all, 'Values')
  return new Map(
    children(child(all, 'Names') ?? template, 'String').map((name, i) => {
      const value = values?.children[i]
      const asks = kind(value) === 'RasterFunctionVariable' && text(child(value, 'IsDataset')) !== 'true'
      return [text(name), asks ? child(value, 'Value') : value]
    }),
  )
}
const doubles = (e: Element | undefined) => (e ? children(e, 'Double').map((d) => String(Number(text(d)))) : [])
/** The rows of a record set, by the names of its fields. */
function records(e: Element | undefined): Record<string, string>[] {
  const fields = child(child(e, 'Fields'), 'FieldArray')
  const names = fields ? children(fields, 'Field').map((f) => text(child(f, 'Name')).toLowerCase()) : []
  const rows = child(e, 'Records')
  return (rows ? children(rows, 'Record') : []).map((record) => {
    const values = children(child(record, 'Values')!, 'Value').map(text)
    return Object.fromEntries(names.map((name, i) => [name, values[i] ?? '']))
  })
}
const operations: Record<string, string> = { 1: 'sa.Plus', 2: 'sa.Minus', 3: 'sa.Times', 23: 'sa.Divide' }

/** Reads a template. One with a step that is not here is refused, by that step's name. */
export function readFunctionTemplate(xml: string): FunctionTemplate {
  const doc = new DOMParser().parseFromString(xml.replace(/^\uFEFF/, ''), 'application/xml')
  const root = doc.documentElement
  if (doc.getElementsByTagName('parsererror').length || root.localName !== 'RasterFunctionTemplate')
    throw Error('This is not a raster function template.')
  const taken = new Set<string>()
  const used = (name: string) => {
    let free = name
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} ${n}`
    taken.add(free.toLowerCase())
    return free
  }
  // Names of rasters to ask for come first, so that no step takes one of them.
  for (const e of Array.from(root.getElementsByTagName('*')))
    if (kind(e) === 'RasterFunctionVariable' && text(child(e, 'IsDataset')) === 'true')
      taken.add(text(child(e, 'Name')).toLowerCase())

  function step(template: Element): FunctionStep {
    const own = child(template, 'Function')
    const [name, pixel] = [text(child(own, 'Name')), text(child(own, 'PixelType'))]
    const given = argumentsOf(template)
    const inputs: Record<string, FunctionInput> = {}
    const raster = (e: Element | undefined) => {
      if (kind(e) === 'RasterFunctionVariable') return text(child(e, 'Name')) || 'Raster'
      if (kind(e) !== 'RasterFunctionTemplate')
        throw Error(`${name || 'A step'} works on something other than a raster to choose.`)
      const made = step(e!)
      const called = used(made.name ?? 'Raster')
      inputs[called] = made
      return called
    }
    const done = (call: string, values: FunctionStep['values']): FunctionStep => ({
      function: call,
      values,
      ...(name ? { name } : {}),
      ...(pixel && pixel !== 'UNKNOWN' ? { pixel } : {}),
      ...(Object.keys(inputs).length ? { inputs } : {}),
    })
    const type = kind(own)
    if (type === 'TableFunction') {
      const values = raster(given.get('Raster'))
      const colour = (row: Record<string, string>) => {
        const parts = [row.red, row.green, row.blue].map(Number)
        return parts.every((n) => Number.isFinite(n)) ? rgbToHex(parts as [number, number, number]) : ''
      }
      const table = records(given.get('AttributeTable')).map((r) => [r.value ?? '', r.classname ?? '', colour(r)])
      return done('functions.AttributeTable', { raster: values, table })
    }
    if (type === 'RemapFunction') {
      if (text(given.get('UseTable')) === 'true')
        throw Error(`${name} takes its rows from a table outside the template.`)
      const pairs = (e: Element | undefined) => {
        const all = doubles(e)
        return all.flatMap((from, i) => (i % 2 ? [] : [`${from} ${all[i + 1]}`]))
      }
      const to = doubles(given.get('OutputValues'))
      const rows = [
        ...pairs(given.get('InputRanges')).map((range, i) => `${range} ${to[i]}`),
        ...pairs(given.get('NoDataRanges')).map((range) => range + ' NODATA'),
      ]
      return done('functions.Remap', {
        raster: raster(given.get('Raster')),
        remap: rows.join(';'),
        change_missing_to_nodata: String(text(given.get('AllowUnmatched')) === 'false'),
      })
    }
    if (type === 'BandArithmeticFunction') {
      if (Number(text(given.get('Method'))) !== 0)
        throw Error(`${name} uses an index that is not read from templates yet.`)
      return done('functions.BandArithmetic', {
        raster: raster(given.get('Raster')),
        method: 'USER_DEFINED',
        band_indexes: text(given.get('BandIndexes')),
      })
    }
    if (type === 'LocalFunction') {
      const [code, list] = [text(given.get('Operation')), given.get('Rasters')]
      if (!operations[code] || list?.children.length !== 2)
        throw Error(`${name || 'A step'} is a function that is not read from templates yet.`)
      const [first, second] = Array.from(list.children).map(raster)
      return done(operations[code], { in_raster_or_constant1: first, in_raster_or_constant2: second })
    }
    throw Error(`${name || type || 'A step'} is a function that is not read from templates yet.`)
  }
  const chain = step(root)
  return {
    name: text(child(root, 'Name')) || 'Raster Function Template',
    description: text(child(root, 'Description')),
    step: chain,
    asks: functionLayers(chain),
  }
}
