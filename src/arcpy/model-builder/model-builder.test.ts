import JSZip from 'jszip'
import { expect, test } from 'vitest'
import { writeToolbox, type MadeTool } from '../make-toolbox'
import { readToolbox } from '../toolbox'
import {
  editModel,
  emptyModel,
  formOfBox,
  lacksOf,
  laidOut,
  modelBox,
  modelFromCode,
  modelLines,
  modelParameters,
  modelPython,
  modelReport,
  modelRun,
  type ModelDraft,
  type ModelEdit,
} from './index'

const after = (...edits: ModelEdit[]) => edits.reduce(editModel, emptyModel())
const tool = (m: ModelDraft, label: string) => m.tools.find((t) => t.label === label)!
const variable = (m: ModelDraft, label: string) => m.variables.find((v) => v.label === label)!
const buffer = { in_features: 'Wells', out_feature_class: 'Near', buffer_distance_or_field: '5 Meters' }
/** Wells buffered, and the plots in those counted. */
const wells = after(
  { do: 'tool', call: 'analysis.Buffer' },
  { do: 'fill', id: '1', values: buffer, data: ['Wells'] },
  { do: 'tool', call: 'analysis.Clip' },
  { do: 'fill', id: '4', values: { in_features: 'Plots', clip_features: 'Near', out_feature_class: 'Plots near' } },
  { do: 'tool', call: 'management.GetCount' },
  { do: 'connect', from: '5', to: '7', param: 'in_rows' },
)

test('a tool comes with its outputs, and its form draws the data that goes in', () => {
  const one = after({ do: 'tool', call: 'analysis.Buffer', x: 200, y: 40 })
  expect(one.variables).toEqual([{ id: '2', x: 200 + modelBox.width + 50, y: 40, label: 'Output Feature Class', type: 'DEFeatureClass' }])
  expect(lacksOf(one, one.tools[0])).toBe('Input Features has no value.')
  const filled = editModel(one, { do: 'fill', id: '1', values: buffer })
  expect(filled.variables.map((v) => [v.label, v.type, v.value])).toEqual([
    ['Near', 'DEFeatureClass', 'Near'],
    ['Wells', 'GPFeatureLayer', 'Wells'],
  ])
  expect(filled.tools[0]).toMatchObject({ links: { in_features: ['3'] }, outs: { out_feature_class: '2' }, values: { buffer_distance_or_field: '5 Meters' } })
  expect(formOfBox(filled, filled.tools[0])).toMatchObject(buffer)
  expect(lacksOf(filled, filled.tools[0])).toBeUndefined()
  // Another layer takes the place of the first, which nothing else reads.
  const other = editModel(filled, { do: 'fill', id: '1', values: { ...buffer, in_features: 'Springs' } })
  expect(other.variables.map((v) => v.label)).toEqual(['Near', 'Springs'])
  expect(editModel(filled, { do: 'remove', id: '1' })).toEqual({ variables: [variable(filled, 'Wells')], tools: [] })
  expect(() => editModel(filled, { do: 'remove', id: '2' })).toThrow('Near is the result of Buffer')
}) // prettier-ignore

test('steps are connected by what they read, and never in a ring', () => {
  expect(modelLines(wells).map((l) => [l.from, l.to, l.kind])).toEqual([
    ['3', '1', 'data'], ['1', '2', 'output'], ['6', '4', 'data'], ['2', '4', 'data'], ['4', '5', 'output'], ['5', '7', 'data'], ['7', '8', 'output'],
  ])
  expect(tool(wells, 'Get Count').links).toEqual({ in_rows: ['5'] })
  expect(variable(wells, 'Row Count').type).toBe('GPLong')
  expect(() => editModel(wells, { do: 'connect', from: '5', to: '1', param: 'in_features' })).toThrow('Plots near comes from Buffer')
  expect(() => editModel(wells, { do: 'fill', id: '1', values: { ...buffer, in_features: 'Plots near' } })).toThrow('Plots near comes from Buffer')
  // A tool can wait for something it does not read.
  const waiting = editModel(editModel(wells, { do: 'tool', call: 'management.Delete' }), { do: 'connect', from: '5', to: '9' })
  expect(modelLines(waiting)).toContainEqual({ from: '5', to: '9', kind: 'precondition' })
  const cut = editModel(wells, { do: 'disconnect', from: '5', to: '7', param: 'in_rows' })
  expect(lacksOf(cut, tool(cut, 'Get Count'))).toBe('Input Rows has no value.')
}) // prettier-ignore

test('columns go from the inputs to the last result', () => {
  const m = laidOut(wells)
  const x = Object.fromEntries([...m.variables, ...m.tools].map((b) => [b.label, (b.x - 20) / (modelBox.width + 50)]))
  expect(x).toEqual({
    Wells: 0,
    Buffer: 1,
    Near: 2,
    Plots: 2,
    Clip: 3,
    'Plots near': 4,
    'Get Count': 5,
    'Row Count': 6,
  })
  const spots = [...m.variables, ...m.tools].map((b) => b.x + ' ' + b.y)
  expect(new Set(spots).size).toBe(spots.length)
})

test('a run has the steps in order, with what they need', () => {
  const run = modelRun(wells)
  expect(run.problems).toEqual([])
  expect(run.steps).toEqual(['1', '4', '7'])
  expect(run.names).toEqual(expect.arrayContaining(['Wells', 'Plots']))
  expect(run.model.steps[0].ports).toContainEqual({ name: 'in_features', ids: ['3'], type: 'Feature Layer' })
  expect(run.model.show).toEqual(['2', '5'])
  expect(modelRun(wells, { until: '1' }).steps).toEqual(['1'])
  // What was run is read from the project, by the name it has there.
  const rest = modelRun(wells, { done: ['1', '4'], made: { 5: 'Plots near_1' } })
  expect(rest.steps).toEqual(['7'])
  expect(rest.model.variables.find((v) => v.id === '5')!.value).toBe('Plots near_1')
  expect(rest.names).toContain('Plots near_1')
})

test('names inside expressions follow their variables', () => {
  let m = after(
    { do: 'tool', call: 'sa.Slope' },
    { do: 'fill', id: '1', values: { in_raster: 'DEM', out_raster: 'steep' } },
    { do: 'tool', call: 'sa.RasterCalculator' },
    { do: 'fill', id: '4', values: { expression: '"steep" > 20', output_raster: 'steep %Limit%' } },
    { do: 'variable', type: 'GPDouble', label: 'Limit', value: '20' },
  )
  expect(modelLines(m)).toContainEqual({ from: '2', to: '4', param: 'expression', kind: 'data' })
  m = editModel(m, { do: 'rename', id: '2', label: 'How steep' })
  m = editModel(m, { do: 'rename', id: variable(m, 'Limit').id, label: 'Most' })
  expect(tool(m, 'Raster Calculator').values.expression).toBe('"How steep" > 20')
  expect(formOfBox(m, tool(m, 'Raster Calculator')).output_raster).toBe('steep %Most%')
  const run = modelRun(m)
  expect(run.steps).toEqual(['1', '4'])
  expect(run.model.steps[1].ports[0].value).toBe('"%How steep%" > 20')
  expect(run.grids).toBe(true)
  expect(() => editModel(m, { do: 'rename', id: '2', label: '50 %' })).toThrow('percent')
})

test('one iterator goes first, and its values name what is made', () => {
  const m = after(
    { do: 'tool', call: 'analysis.Buffer' },
    { do: 'tool', call: 'model.IterateFeatureSelection' },
    { do: 'fill', id: '3', values: { in_features: 'Wells', group_by_fields: ['KIND'] } },
    { do: 'connect', from: '4', to: '1', param: 'in_features' },
    { do: 'fill', id: '1', values: { in_features: 'Selected Features', out_feature_class: 'near_%Value%', buffer_distance_or_field: '5 Meters' } },
  )
  expect(variable(m, 'Selected Features')).toMatchObject({ type: 'GPFeatureLayer' })
  expect(modelRun(m).steps).toEqual(['3', '1'])
  expect(modelRun(m, { until: '1' }).problems).toEqual([])
  expect(() => editModel(m, { do: 'tool', call: 'model.For' })).toThrow('only one iterator')
}) // prettier-ignore

test('values become variables and parameters', () => {
  let m = editModel(wells, { do: 'expose', id: '1', param: 'buffer_distance_or_field' })
  const v = m.variables.at(-1)!
  expect(v).toMatchObject({ value: '5 Meters', label: 'Distance [value or field]' })
  expect(tool(m, 'Buffer').links.buffer_distance_or_field).toEqual([v.id])
  for (const id of ['3', v.id, '5', '8']) m = editModel(m, { do: 'parameter', id, on: true })
  expect(modelParameters(m, [])).toEqual([
    { name: 'Wells', label: 'Wells', types: ['GPFeatureLayer'], kind: 'Required', direction: 'Input', default: 'Wells' },
    { name: 'Plots_near', label: 'Plots near', types: ['DEFeatureClass'], kind: 'Required', direction: 'Output', default: 'Plots near' },
    { name: 'Row_Count', label: 'Row Count', types: ['GPLong'], kind: 'Derived', direction: 'Output' },
    { name: 'Distance_value_or_field_', label: 'Distance [value or field]', types: [v.type], kind: 'Required', direction: 'Input', default: '5 Meters' },
  ].sort((a, b) => m.variables.findIndex((o) => o.param === a.name) - m.variables.findIndex((o) => o.param === b.name)))
  // The order and the kind they were given stay.
  const before = modelParameters(m, []).reverse().map((p) => ({ ...p, kind: 'Optional' as const }))
  expect(modelParameters(m, before)).toEqual(before)
}) // prettier-ignore

test('a model is kept in a toolbox and comes back', async () => {
  let m = editModel(wells, { do: 'parameter', id: '3', on: true })
  m = editModel(m, { do: 'display', id: '5', on: true })
  m = editModel(m, { do: 'fill', id: '1', values: { ...buffer, dissolve_option: 'ALL' }, settings: { extent: 'Plots' } })
  const made: MadeTool = { name: 'NearWells', label: 'Near wells', description: 'What is near.', params: modelParameters(m, []), script: '', validation: '', model: m }
  const bytes = await writeToolbox({ name: 'Mine', alias: 'mine', tools: [made] }, new Date('2026-12-26T01:02:03Z'))
  const files = Object.keys((await JSZip.loadAsync(bytes)).files)
  expect(files).toContain('NearWells.tool/tool.model')
  expect(files).not.toContain('NearWells.tool/tool.script.execute.py')
  const box = await readToolbox(bytes, 'Mine.atbx')
  expect(box.problems).toEqual([])
  const [form] = box.sections[0].tools
  expect(form.params.map((p) => [p.id, p.label, p.default])).toEqual([['Wells', 'Wells', 'Wells'], ['data:6', 'Plots', 'Plots']])
  expect(form.code!.model!.steps.map((s) => s.call)).toEqual(['analysis.Buffer', 'analysis.Clip', 'management.GetCount'])
  const again = modelFromCode(form.code!.model!, form.code!.params, Object.fromEntries(form.params.map((p) => [p.id, p.default])))
  expect(again.tools.map((t) => [t.label, formOfBox(again, t), t.settings])).toEqual(m.tools.map((t) => [t.label, formOfBox(m, t), t.settings]))
  expect(variable(again, 'Wells').param).toBe('Wells')
  expect(variable(again, 'Plots near')).toMatchObject({ display: true, value: 'Plots near' })
}) // prettier-ignore

test('it is written as Python and as a report', () => {
  const text = modelPython(wells, 'Near wells', new Date('2026-12-26T01:02:03Z'))
  expect(text).toContain('Generated by ModelBuilder on : 2026-12-26 01:02:03')
  expect(text).toContain('def Near_wells():  # Near wells')
  expect(text).toMatch(/Wells = "Wells"[^]*arcpy\.analysis\.Buffer\(in_features=Wells, out_feature_class=Near, buffer_distance_or_field="5 Meters"/)
  expect(text).toContain('Row_Count = arcpy.management.GetCount(in_rows=Plots_near)[0]')
  const report = modelReport(wells)
  expect(report.variables[0]).toEqual({ label: 'Near', type: 'DEFeatureClass', value: 'Near', parameter: false })
  expect(report.tools[0]).toMatchObject({ label: 'Buffer', call: 'analysis.Buffer' })
  expect(report.tools[0].parameters.slice(0, 3)).toEqual([['Input Features', 'Wells'], ['Output Feature Class', 'Near'], ['Distance [value or field]', '5 Meters']])
}) // prettier-ignore
