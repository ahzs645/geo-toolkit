// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import python from '../python-files.mjs'
import { supportedBy } from '../supported.js'
import {
  functionJob,
  functionLayers,
  rasterFunction,
  rasterFunctionList,
  rasterFunctions,
  readFunctionTemplate,
  renameInput,
  withoutLayers,
  writeFunctionTemplate,
  type FunctionStep,
} from './index.js'

const slope: FunctionStep = { function: 'functions.Slope', values: { dem: 'dem', scaling: 'DEGREE', z_factor: '1' } }

describe('raster functions', () => {
  it('lists only functions that the stand-in has, each once', () => {
    const known = supportedBy(python)
    for (const f of rasterFunctions) expect(known.rasters, f.call).toContain(f.call.toLowerCase())
    const listed = rasterFunctionList.flatMap((c) => c.items.flatMap((i) => ('call' in i ? [i.call] : [])))
    expect(new Set(listed).size).toBe(listed.length)
    expect([...listed].sort()).toEqual(rasterFunctions.map((f) => f.call).sort())
    for (const c of rasterFunctionList) for (const i of c.items) if ('missing' in i) expect(i.missing).toMatch(/\.$/)
  })
  it.each(rasterFunctions.filter((f) => f.call.startsWith('functions.')).map((f) => [f.call, f] as const))(
    'declares the parameters of %s as the stand-in has them',
    (call, f) => {
      const [, , args] = new RegExp(`@tool\\("${call.replace('.', '\\.')}"\\)\\ndef (\\w+)\\((.*)\\):`).exec(
        python['arcpy/functions.py'],
      )!
      const theirs = args.split(/,\s+/).map((a) => a.replace(/=.*/, ''))
      const sent = f.params.filter((p) => !p.missing && (!p.choices || p.choices.filter((c) => !c.missing).length > 1))
      for (const p of sent) expect(theirs).toContain(p.name)
      // Several lights are declared as missing, and the stand-in says so too.
      expect(sent.map((p) => p.name).sort()).toEqual(theirs.filter((name) => name !== 'hillshade_type').sort())
    },
  )
  it('has one job for a chain, with the layers it reads', () => {
    const chain: FunctionStep = {
      function: 'functions.AttributeTable',
      values: { raster: 'classes', table_type: 'MANUAL', table: [['1', 'low', '#00ff00']] },
      inputs: { classes: { function: 'sa.WeightedOverlay', values: { in_weighted_overlay_table: "('Slope 1' 60 'Value' (1 1); 'land' 40 'Value' (1 1));1 5 1" }, inputs: { 'Slope 1': { ...slope, pixel: 'U8' }, land: { layer: 'Land cover' } } } },
    } // prettier-ignore
    expect(functionLayers(chain)).toEqual(['dem', 'Land cover'])
    const job = functionJob(chain, 'risk')
    const told = JSON.parse(job.params[0].value)
    expect(told.params.map((p: { name: string }) => p.name)).toEqual(['raster', 'table'])
    expect(told.inputs.classes.inputs['Slope 1']).toMatchObject({ tool: 'functions.Slope', pixel: 'U8' })
    expect(told.inputs.classes.inputs.land).toEqual({ layer: 'Land cover' })
    expect(job.params[1]).toMatchObject({ direction: 'Output', value: 'risk' })
  })
  it('finds rasters among numbers and in rows', () => {
    const times: FunctionStep = { function: 'sa.Times', values: { in_raster_or_constant1: 'dem', in_raster_or_constant2: '0.3' } }
    expect(functionLayers(times)).toEqual(['dem'])
    expect(functionLayers({ function: 'functions.WeightedSum', values: { rasters: [['a', 'VALUE', '1'], ['b', '', '2']] } })).toEqual(['a', 'b'])
    expect(rasterFunction('functions.slope')?.toolset).toBe('Surface')
  }) // prettier-ignore
})

const x = (type: string, inside: string, tag = 'AnyType') => `<${tag} xsi:type="typens:${type}">${inside}</${tag}>`
const fixed = (value: string) => x('RasterFunctionVariable', `<Name>v</Name>${value}<IsDataset>false</IsDataset>`)
const asked = (name: string) =>
  x('RasterFunctionVariable', `<Name>${name}</Name><Value></Value><IsDataset>true</IsDataset>`)
const template = (type: string, name: string, pixel: string, args: Record<string, string>, tag?: string) =>
  x(
    'RasterFunctionTemplate',
    `<Name>Outer</Name><Description>About it</Description><Function xsi:type="typens:${type}"><Name>${name}</Name><PixelType>${pixel}</PixelType></Function>` +
      `<Arguments><Names>${Object.keys(args)
        .map((n) => `<String>${n}</String>`)
        .join('')}</Names><Values>${Object.values(args).join('')}</Values></Arguments>`,
    tag,
  )
const doubles = (...all: number[]) => fixed(`<Value>${all.map((n) => `<Double>${n}</Double>`).join('')}</Value>`)
const file = (inside: string) =>
  inside.replace(
    ' ',
    ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:typens="http://www.esri.com/schemas/ArcGIS/2.2.0" ',
  )

describe('raster function templates', () => {
  const bands = (name: string) =>
    template('BandArithmeticFunction', 'Band Arithmetic', 'F32', { Raster: asked(name), Method: fixed('<Value>0</Value>'), BandIndexes: fixed('<Value>(B1-B2)/(B1+B2)</Value>') }, 'Argument') // prettier-ignore
  const minus = (code: number) =>
    template('LocalFunction', 'Minus', 'F32', { Rasters: fixed(`<Value>${bands('Before')}${bands('After')}</Value>`), Operation: fixed(`<Value>${code}</Value>`) }) // prettier-ignore
  const remap = (code: number) =>
    template('RemapFunction', 'Classes', 'U8', { Raster: minus(code), UseTable: fixed('<Value>false</Value>'), InputRanges: doubles(-1.5, 0.1, 0.1, 2), OutputValues: doubles(1, 2), NoDataRanges: doubles(5, 6), AllowUnmatched: fixed('<Value>true</Value>') }) // prettier-ignore
  const names = ['ObjectID', 'Value', 'ClassName', 'Red', 'Green', 'Blue']
  const table = `<Value><Fields><FieldArray>${names.map((n) => `<Field><Name>${n}</Name></Field>`).join('')}</FieldArray></Fields><Records><Record><Values>${[1, 1, 'low', 0, 77, 168].map((v) => `<Value>${v}</Value>`).join('')}</Values></Record></Records></Value>`
  const whole = (code = 2) =>
    file(template('TableFunction', 'Attribute Table', 'UNKNOWN', { Raster: remap(code), AttributeTable: fixed(table) }, 'RasterFunctionTemplate')) // prettier-ignore

  it('reads a chain and the rasters it asks for', () => {
    const got = readFunctionTemplate(whole())
    expect(got).toMatchObject({ name: 'Outer', description: 'About it', asks: ['Before', 'After'] })
    expect(got.step.values).toEqual({ raster: 'Classes', table: [['1', 'low', '#004da8']] })
    const classes = got.step.inputs!.Classes as FunctionStep
    expect(classes).toMatchObject({ pixel: 'U8', values: { remap: '-1.5 0.1 1;0.1 2 2;5 6 NODATA' } })
    const difference = classes.inputs!.Minus as FunctionStep
    expect(difference.function).toBe('sa.Minus')
    expect(Object.keys(difference.inputs!)).toEqual(['Band Arithmetic', 'Band Arithmetic 2'])
    expect(functionJob(got.step, 'x').params[0].value).toContain('(B1-B2)/(B1+B2)')
  })
  it('names what it cannot read', () => {
    expect(() => readFunctionTemplate(whole(11))).toThrow('Minus')
    expect(() => readFunctionTemplate('<a/>')).toThrow('not a raster function template')
    expect(() => readFunctionTemplate(file(template('GeometricFunction', 'Geometric', '', {}, 'RasterFunctionTemplate')))).toThrow('Geometric') // prettier-ignore
  })
  it('reads the numbers of choices, constants and the raster that a step was made with', () => {
    const shade = (type: number) =>
      file(template('HillshadeFunction', 'Hillshade', 'U8', { DEM: x('Raster', '<A><DatasetName><Name>Elevation</Name></DatasetName></A>'), HillshadeType: fixed(`<Value>${type}</Value>`), Azimuth: fixed('<Value>300</Value>'), SlopeType: fixed('<Value>3</Value>') }, 'RasterFunctionTemplate')) // prettier-ignore
    expect(readFunctionTemplate(shade(0))).toMatchObject({
      asks: ['Elevation'],
      step: { function: 'functions.Hillshade', values: { raster: 'Elevation', azimuth: '300', scaling: 'ADJUSTED' } },
    })
    expect(() => readFunctionTemplate(shade(1))).toThrow('Hillshade Type')
  })
  it('goes into variables that hold a step or a number, and follows references', () => {
    const dem = asked('Heights').replace('<AnyType', '<AnyType id="ID9"')
    const empty = x('RasterFunctionVariable', template('LocalFunction', 'Is Null', 'U8', { Rasters: fixed(`<Value>${dem}</Value>`), Operation: fixed('<Value>31</Value>') }, 'Value').replace(/^/, '<Name>Raster_1</Name>') + '<IsDataset>true</IsDataset>') // prettier-ignore
    const zero = x('RasterFunctionVariable', '<Name>Const_1</Name><Value xsi:type="typens:Scalar"><Value>0</Value></Value><IsDataset>true</IsDataset>') // prettier-ignore
    const got = readFunctionTemplate(file(template('LocalFunction', 'Con', 'F32', { Rasters: fixed(`<Value>${empty}${zero}<Argument xsi:type="typens:RasterFunctionVariable" href="ID9"/></Value>`), Operation: fixed('<Value>78</Value>') }, 'RasterFunctionTemplate'))) // prettier-ignore
    expect(got.asks).toEqual(['Heights'])
    expect(got.step.values).toEqual({ in_conditional_raster: 'Is Null', in_true_raster_or_constant: '0', in_false_raster_or_constant: 'Heights' }) // prettier-ignore
  })
  it('writes what it reads', () => {
    const steep: FunctionStep = { function: 'sa.GreaterThan', values: { in_raster_or_constant1: 'Slope', in_raster_or_constant2: '30' }, name: 'Steep & high', inputs: { Slope: { ...slope, name: 'Slope' } } } // prettier-ignore
    const both: FunctionStep = { function: 'sa.RasterCalculator', values: { expression: 'Con("steep" == 1, "cover", 0)' }, name: 'Calculator', pixel: 'U8', inputs: { steep, cover: { function: 'functions.Remap', values: { raster: 'land', remap: '1 5 2;7 7 NODATA' }, name: 'Remap' } } } // prettier-ignore
    const bands: FunctionStep = { function: 'functions.BandArithmetic', values: { raster: 'Extract Bands', method: 'NDWI', band_indexes: '1 2' }, name: 'Index', inputs: { 'Extract Bands': { function: 'functions.ExtractBands', values: { raster: 'photo', combination: '4 2' }, name: 'Extract Bands' } } } // prettier-ignore
    for (const [step, asks] of [
      [steep, ['dem']],
      [both, ['dem', 'land']],
      [bands, ['photo']],
    ] as const) {
      const { xml, own } = writeFunctionTemplate({ name: 'Mine', description: 'a < b', step })
      expect(own).toEqual([])
      const back = readFunctionTemplate(xml)
      expect(back).toMatchObject({ name: 'Mine', description: 'a < b', asks })
      expect(writeFunctionTemplate(back).xml.replace(/<Description>.*?<\/Description>/g, '')).toBe(
        xml.replace(/<Description>.*?<\/Description>/g, ''),
      )
    }
    expect(readFunctionTemplate(writeFunctionTemplate({ name: 'a', description: '', step: both }).xml).step.values).toEqual({ expression: 'Con("Steep & high" == 1, "Remap", 0)' }) // prettier-ignore
  })
  it('names the steps that only it reads again', () => {
    const step: FunctionStep = { function: 'functions.WeightedSum', values: { rasters: [['Slope', '', '2']] }, inputs: { Slope: slope } } // prettier-ignore
    const { xml, own } = writeFunctionTemplate({ name: 'Sum', description: '', step })
    expect(own).toEqual(['Weighted Sum'])
    expect(readFunctionTemplate(xml)).toMatchObject({ asks: ['dem'], step })
  })
  it('asks for the layers of a chain by their names', () => {
    const step: FunctionStep = { function: 'sa.Minus', values: { in_raster_or_constant1: 'Before', in_raster_or_constant2: 'dem' }, inputs: { Before: { layer: 'dem' }, dem: { ...slope, inputs: { dem: { layer: 'hills' } } } } } // prettier-ignore
    const made = withoutLayers(step)
    expect(made.values).toEqual({ in_raster_or_constant1: 'dem', in_raster_or_constant2: 'dem 2' })
    expect(functionLayers(made)).toEqual(['dem', 'hills'])
    expect(renameInput({ function: 'sa.RasterCalculator', values: { expression: '"a" + "ab"' } }, 'a', 'b').values).toEqual({ expression: '"b" + "ab"' }) // prettier-ignore
  })
})
