import { rgbToHex } from '../../scales/color.js'
import { rastersIn } from '../system-tools/calculator.js'
import type { ToolValue } from '../system-tools/types.js'
import { functionLayers, functionNames, rasterFunction, type FunctionInput, type FunctionStep } from './index.js'
import { functionForms } from './template-forms.js'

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
/** The type of a step in a file that only this package reads: the function is here, but Esri's way to write it is not known. */
const ownStep = 'PgmapsFunction'

/** Reads a template. One with a step that is not here is refused, by that step's name. */
export function readFunctionTemplate(xml: string): FunctionTemplate {
  const doc = new DOMParser().parseFromString(xml.replace(/^\uFEFF/, ''), 'application/xml')
  const root = doc.documentElement
  if (doc.getElementsByTagName('parsererror').length || root.localName !== 'RasterFunctionTemplate')
    throw Error('This is not a raster function template.')
  // An element that comes twice stands there once, with an id, and then as a reference to it.
  const byId = new Map(Array.from(root.getElementsByTagName('*')).map((e) => [e.getAttribute('id'), e]))
  for (const e of Array.from(root.querySelectorAll('[href]'))) {
    const there = byId.get(e.getAttribute('href'))
    if (there && !there.contains(e)) e.append(...Array.from(there.cloneNode(true).childNodes))
  }
  const taken = new Set<string>()
  const used = (name: string) => {
    let free = name
    for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} ${n}`
    taken.add(free.toLowerCase())
    return free
  }
  /** The dataset that a chain kept in the project's history was made with. It is asked for by its name. */
  const dataset = (e: Element) => {
    const name = e.getElementsByTagName('DatasetName')[0]
    return text(child(name, 'RasterName')) || text(child(name, 'Name')) || 'Raster'
  }
  // Names of rasters to ask for come first, so that no step takes one of them.
  for (const e of Array.from(root.getElementsByTagName('*'))) {
    if (kind(e) === 'RasterFunctionVariable' && text(child(e, 'IsDataset')) === 'true')
      taken.add(text(child(e, 'Name')).toLowerCase())
    if (kind(e) === 'Raster') taken.add(dataset(e).toLowerCase())
  }

  function step(template: Element): FunctionStep {
    const own = child(template, 'Function')
    const [name, pixel] = [text(child(own, 'Name')), text(child(own, 'PixelType'))]
    const given = argumentsOf(template)
    const type = kind(own).replace(/Function$/, '')
    if (type + 'Function' === ownStep) {
      const made = JSON.parse(text(given.get('Step'))) as FunctionStep
      if (!rasterFunction(made.function)) throw Error(`${name} is a function that is not here.`)
      return made
    }
    const inputs: Record<string, FunctionInput> = {}
    const raster = (e: Element | undefined): string => {
      if (kind(e) === 'RasterFunctionVariable') {
        // A variable can hold the step, or the dataset, that it stands for at first.
        const held = child(e, 'Value')
        if (kind(held) === 'RasterFunctionTemplate') return raster(held)
        return text(child(e, 'Name')) || 'Raster'
      }
      if (kind(e) === 'Raster') return dataset(e!)
      if (kind(e) !== 'RasterFunctionTemplate')
        throw Error(`${name || 'A step'} works on something other than a raster to choose.`)
      const made = step(e!)
      const called = used(made.name ?? 'Raster')
      inputs[called] = made
      return called
    }
    /** A raster, or one number for every cell. */
    const cell = (e: Element | undefined): string => {
      const held = kind(e) === 'RasterFunctionVariable' ? child(e, 'Value') : e
      if (kind(held) === 'Scalar') return text(held)
      return held && !held.children.length && Number.isFinite(parseFloat(text(held))) ? text(held) : raster(e)
    }
    const done = (call: string, values: FunctionStep['values']): FunctionStep => ({
      function: call,
      values,
      ...(name ? { name } : {}),
      ...(pixel && pixel !== 'UNKNOWN' ? { pixel } : {}),
      ...(Object.keys(inputs).length ? { inputs } : {}),
    })
    if (type === 'Table') {
      const values = raster(given.get('Raster'))
      const colour = (row: Record<string, string>) => {
        const parts = [row.red, row.green, row.blue].map(Number)
        return parts.every((n) => Number.isFinite(n)) ? rgbToHex(parts as [number, number, number]) : ''
      }
      const table = records(given.get('AttributeTable')).map((r) => [r.value ?? '', r.classname ?? '', colour(r)])
      return done('functions.AttributeTable', { raster: values, table })
    }
    if (type === 'Remap') {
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
    if (type === 'ExtractBand') {
      const bands = given.get('BandIDs')
      const ids = bands ? children(bands, 'Int').map((e) => String(Number(text(e)) + 1)) : []
      if (!ids.length) throw Error(`${name} does not name its bands by their numbers.`)
      return done('functions.ExtractBands', { raster: raster(given.get('Raster')), combination: ids.join(' ') })
    }
    if (type === 'RasterCalculator') {
      const list = Array.from(given.get('Rasters')?.children ?? []).map(cell)
      const names = children(given.get('InputNames')!, 'String').map(text)
      const expression = text(given.get('Expression')).replace(/[A-Za-z_]\w*/g, (word) =>
        !names.includes(word)
          ? word
          : numeric(list[names.indexOf(word)])
            ? list[names.indexOf(word)]
            : `"${list[names.indexOf(word)]}"`,
      )
      return done('sa.RasterCalculator', { expression })
    }
    const list = Array.from(given.get('Rasters')?.children ?? [])
    const form = functionForms.find(
      (f) =>
        f.type === type &&
        (f.fixed ?? []).every(([key, value]) => Number(text(given.get(key))) === value) &&
        ('of' in f.inputs ||
          typeof f.inputs.list === 'string' ||
          f.inputs.list.length === list.length ||
          (f.call === 'sa.Con' && list.length === 2)),
    )
    if (type === 'PythonAdapter') throw Error(`${name || 'A step'} is a Python raster function. Those do not run here.`)
    if (!form) throw Error(`${name || type || 'A step'} is a function that is not read from templates yet.`)
    const values: FunctionStep['values'] = {}
    if ('of' in form.inputs) for (const [ours, theirs] of form.inputs.of) values[ours] = cell(given.get(theirs))
    else if (typeof form.inputs.list === 'string') values[form.inputs.list] = list.map(raster)
    else form.inputs.list.forEach((ours, i) => list[i] && (values[ours] = cell(list[i])))
    for (const [ours, theirs, how] of form.args) {
      const said = text(given.get(theirs))
      if (!said) continue
      const choice = typeof how === 'string' ? said : Object.keys(how).find((k) => how[k] === Number(said))
      const known = rasterFunction(form.call)!.params.find((p) => p.name === ours)
      if (choice === undefined || known?.choices?.find((c) => c.value === choice)?.missing)
        throw Error(`${name || type} has a setting that is not worked out here: ${known?.label ?? theirs}.`)
      values[ours] = choice
    }
    return done(form.call, values)
  }
  const chain = step(root)
  return {
    name: text(child(root, 'Name')) || 'Raster Function Template',
    description: text(child(root, 'Description')),
    step: chain,
    asks: functionLayers(chain),
  }
}

const escaped = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const node = (tag: string, type: string, inside: string) =>
  `<${tag} xsi:type='${type.includes(':') ? type : 'typens:' + type}'>${inside}</${tag}>`
const word = (tag: string, value: string) => `<${tag}>${escaped(value)}</${tag}>`
const numeric = (value: string) => value.trim() !== '' && Number.isFinite(Number(value))

/**
 * Writes a chain as a template file. ArcGIS Pro reads the functions whose form in such a file is known; `own` names the
 * others, which `readFunctionTemplate` reads again but ArcGIS Pro does not.
 */
export function writeFunctionTemplate(template: Omit<FunctionTemplate, 'asks'>): { xml: string; own: string[] } {
  const own = new Set<string>()
  const variable = (name: string, value: string, asks = false) =>
    [`${word('Name', name)}<Description></Description>${value || '<Value></Value>'}`, `<IsDataset>${asks}</IsDataset>`].join('') // prettier-ignore
  const constant = (name: string, type: string, value: string) =>
    node('AnyType', 'RasterFunctionVariable', variable(name, node('Value', 'xs:' + type, escaped(value))))
  const array = (name: string, type: string, tag: string, all: string[]) =>
    node('AnyType', 'RasterFunctionVariable', variable(name, node('Value', 'ArrayOf' + type, all.map((v) => word(tag, v)).join('')))) // prettier-ignore

  function written(step: FunctionStep, tag: string, head?: { name: string; description: string }): string {
    const known = rasterFunction(step.function)
    if (!known) throw Error(`The raster function ${step.function} is not here.`)
    const value = (name: string): ToolValue | undefined =>
      step.values[name] === undefined || step.values[name] === ''
        ? known.params.find((p) => p.name === name)?.default
        : step.values[name]
    const said = (name: string) => String(value(name) ?? '')
    /** A raster of the step: another step, one to ask for, or a number. */
    const input = (name: string, as = 'AnyType') => {
      const from = step.inputs?.[name]
      if (from && 'function' in from) return written(from, as)
      if (numeric(name))
        return node(as, 'RasterFunctionVariable', variable('Constant', node('Value', 'Scalar', node('Value', 'xs:double', name)), true)) // prettier-ignore
      return node(as, 'RasterFunctionVariable', variable(name, '', true))
    }
    const several = (names: string[]) =>
      node('AnyType', 'RasterFunctionVariable', variable('Rasters', node('Value', 'ArrayOfArgument', names.map((n) => input(n, 'Argument')).join('')))) // prettier-ignore

    /** The arguments as Esri writes them, or nothing where that is not known. */
    function esri(): [type: string, args: [name: string, value: string][]] | undefined {
      if (step.function === 'functions.AttributeTable') return
      if (step.function === 'functions.Remap') {
        if (said('replacement_value')) return
        const rows = said('remap').split(';').filter((r) => r.trim()).map((r) => r.trim().split(/\s+/)) // prettier-ignore
        if (rows.some((r) => r.length !== 3 || !numeric(r[0]) || !numeric(r[1]))) return
        const [to, gone] = [rows.filter((r) => numeric(r[2])), rows.filter((r) => /^nodata$/i.test(r[2]))]
        const ranges = (all: string[][]) => all.flatMap((r) => r.slice(0, 2))
        return [
          'Remap',
          [
            ['Raster', input(said('raster'))],
            ['UseTable', constant('UseTable', 'boolean', 'false')],
            ['InputRanges', array('InputRanges', 'Double', 'Double', ranges(to))],
            [
              'OutputValues',
              array(
                'OutputValues',
                'Double',
                'Double',
                to.map((r) => r[2]),
              ),
            ],
            ['NoDataRanges', array('NoDataRanges', 'Double', 'Double', ranges(gone))],
            ['AllowUnmatched', constant('AllowUnmatched', 'boolean', String(said('change_missing_to_nodata') !== 'true'))], // prettier-ignore
          ],
        ]
      }
      if (step.function === 'functions.ExtractBands') {
        const bands = said('combination').trim().split(/[\s,]+/) // prettier-ignore
        if (!bands.every((b) => /^[1-9]\d*$/.test(b))) return
        const ids = array('BandIDs', 'Int', 'Int', bands.map((b) => String(Number(b) - 1))) // prettier-ignore
        return ['ExtractBand', [['Raster', input(said('raster'))], ['BandIDs', ids], ['MissingBandAction', constant('MissingBandAction', 'int', '1')]]] // prettier-ignore
      }
      if (step.function === 'sa.RasterCalculator') {
        const names = rastersIn(said('expression'))
        const short = names.map((_, i) => 'r' + (i + 1))
        const expression = said('expression').replace(/(["'])(.*?)\1/g, (_, __, name) => short[names.indexOf(name)])
        // A text within a tool, such as a condition, is no raster.
        if (!names.every((name) => functionNames(step).includes(name))) return
        return ['RasterCalculator', [['Rasters', several(names)], ['InputNames', array('InputNames', 'String', 'String', short)], ['Expression', constant('Expression', 'string', expression)]]] // prettier-ignore
      }
      const form = functionForms.find((f) => f.call === step.function)
      if (!form || form.without?.some((name) => said(name))) return
      const args: [string, string][] = []
      if ('of' in form.inputs)
        args.push(...form.inputs.of.map(([ours, theirs]): [string, string] => [theirs, input(said(ours))])) // prettier-ignore
      else {
        const list = form.inputs.list
        const names = typeof list === 'string' ? [value(list)].flat().filter((v): v is string => typeof v === 'string' && !!v) : list.map(said) // prettier-ignore
        // Con without a value for the others has one input less.
        args.push(['Rasters', several(names.filter(Boolean))])
      }
      for (const [theirs, number] of form.fixed ?? []) args.push([theirs, constant(theirs, 'int', String(number))])
      for (const [ours, theirs, how] of form.args)
        args.push([theirs, typeof how === 'string' ? constant(theirs, how, said(ours)) : constant(theirs, 'int', String(how[said(ours)]))]) // prettier-ignore
      return [form.type, args]
    }
    const name = step.name ?? known.title
    let [type, args] = esri() ?? ['', []]
    if (!type) {
      own.add(name)
      type = ownStep.replace(/Function$/, '')
      args = [['Step', constant('Step', 'string', JSON.stringify(step))]]
    }
    const inside =
      word('Name', head?.name ?? 'Raster Function Template') +
      word('Description', head ? head.description : 'A raster function template.') +
      node(
        'Function',
        type + 'Function',
        word('Name', name) +
          word('Description', step.description ?? known.about) +
          word('PixelType', step.pixel ?? 'UNKNOWN'),
      ) + // prettier-ignore
      node(
        'Arguments',
        type + 'FunctionArguments',
        node('Names', 'ArrayOfString', args.map(([key]) => word('String', key)).join('')) +
          node('Values', 'ArrayOfAnyType', args.map(([, v]) => v).join('')),
      ) +
      '<Help></Help><Type>0</Type><Thumbnail></Thumbnail><Definition></Definition><Group></Group><Tag></Tag><ThumbnailEx></ThumbnailEx>'
    return head
      ? `<RasterFunctionTemplate xsi:type='typens:RasterFunctionTemplate' xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance' xmlns:xs='http://www.w3.org/2001/XMLSchema' xmlns:typens='http://www.esri.com/schemas/ArcGIS/3.0.0'>${inside}</RasterFunctionTemplate>`
      : node(tag, 'RasterFunctionTemplate', inside)
  }
  const { name, description } = template
  return { xml: written(withoutLayers(template.step), '', { name, description }), own: [...own] }
}

/** The values of a step with another name for one of its rasters. */
function renamed(value: ToolValue, from: string, to: string): ToolValue {
  if (Array.isArray(value)) return value.map((v) => renamed(v as ToolValue, from, to)) as ToolValue
  if (value === from) return to
  return typeof value === 'string' ? value.split(`"${from}"`).join(`"${to}"`) : value
}
/** A chain with other names for the rasters of its own step. */
export function renameInput(step: FunctionStep, from: string, to: string): FunctionStep {
  const names = new Set(functionNames(step))
  if (!names.has(from) || from === to) return step
  // Only what holds rasters: a layer can be called as a choice is.
  const params = new Set((rasterFunction(step.function)?.params ?? []).filter((p) => functionNames({ ...step, values: { [p.name]: step.values[p.name] ?? '' } }).includes(from)).map((p) => p.name)) // prettier-ignore
  const values = Object.fromEntries(
    Object.entries(step.values).map(([k, v]) => [k, params.has(k) ? renamed(v, from, to) : v]),
  )
  const { [from]: input, ...rest } = step.inputs ?? {}
  return { ...step, values, ...(step.inputs ? { inputs: { ...rest, ...(input ? { [to]: input } : {}) } } : {}) }
}
/** A chain made of layers as one that asks for rasters: each layer is asked for by its own name. */
export function withoutLayers(step: FunctionStep): FunctionStep {
  let next = step
  for (const [name, input] of Object.entries(step.inputs ?? {})) {
    if ('function' in input) continue
    const inputs = { ...next.inputs }
    delete inputs[name]
    // A step of the layer's name makes way.
    if (name !== input.layer && input.layer in inputs) {
      let free = input.layer
      for (let n = 2; free in inputs; n++) free = `${input.layer} ${n}`
      next = renameInput(next, input.layer, free)
      delete inputs[input.layer]
      inputs[free] = next.inputs![free]
    }
    next = renameInput({ ...next, inputs }, name, input.layer)
  }
  const inputs = Object.entries(next.inputs ?? {}).map(([name, input]) => [name, 'function' in input ? withoutLayers(input) : input] as const) // prettier-ignore
  const { function: called, values, ...rest } = next
  delete rest.inputs
  return { function: called, values, ...rest, ...(inputs.length ? { inputs: Object.fromEntries(inputs) } : {}) }
}
