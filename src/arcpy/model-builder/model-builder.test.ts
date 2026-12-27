import JSZip from 'jszip'
import { expect, test } from 'vitest'
import { writeToolbox, type MadeTool } from '../make-toolbox'
import type { Parameter, ToolCode, ToolModel } from '../code'
import { readToolbox } from '../toolbox'
import {
  copyModel,
  currentModel,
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
  ownOfMade,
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
  // Edits and models that were kept with the names these tools had before get those of now.
  expect(tool(m, 'Iterate Feature Selection')).toMatchObject({ call: 'mb.IterateFeatureSelection', values: { fields: [['KIND', '']] }, outs: { selection: '4' } })
  const old = { variables: [], tools: [{ id: '1', x: 0, y: 0, label: 'For', call: 'model.For', values: { from_value: '1', to_value: '3', by_value: '1' }, links: {}, outs: {} }] }
  expect(currentModel(old).tools[0]).toMatchObject({ call: 'mb.IterateCount', values: { from: '1', to: '3', increment: '1' } })
}) // prettier-ignore

/** Wells buffered when there are some, copied otherwise, and the one that was made. */
const branches = () => {
  let m = after(
    { do: 'tool', call: 'mb.RowCountIfThenElse' },
    { do: 'fill', id: '1', values: { in_layer_or_view: 'Wells', count_condition: 'IS_GREATER_THAN', count: '1' }, data: ['Wells'] },
    { do: 'tool', call: 'analysis.Buffer' },
    { do: 'tool', call: 'management.CopyFeatures' },
    { do: 'tool', call: 'mb.MergeBranch' },
  )
  const edit = (one: ModelEdit) => { m = editModel(m, one) }
  const [near, same, both] = ['Buffer', 'Copy Features', 'Merge Branch'].map((label) => tool(m, label).id)
  edit({ do: 'fill', id: near, values: buffer })
  edit({ do: 'fill', id: same, values: { in_features: 'Wells', out_feature_class: 'Same' } })
  edit({ do: 'connect', from: variable(m, 'True').id, to: near })
  edit({ do: 'connect', from: variable(m, 'False').id, to: same })
  for (const label of ['Same', 'Near']) edit({ do: 'connect', from: variable(m, label).id, to: both, param: 'in_values' })
  return m
} // prettier-ignore

test('branches come together, and Merge Branch waits for none of them', () => {
  const m = branches()
  expect(lacksOf(m, tool(m, 'Merge Branch'))).toBeUndefined()
  const { model, problems } = modelRun(m)
  expect(problems).toEqual([])
  expect(model.steps.map((s) => [s.call, s.after])).toEqual([
    ['mb.RowCountIfThenElse', undefined], ['analysis.Buffer', ['2']], ['management.CopyFeatures', ['3']], ['mb.MergeBranch', undefined],
  ])
  const python = modelPython(m, 'Branches')
  expect(python).toContain('True_ = counted("IS_GREATER_THAN", rows_in(Wells), count=1)')
  expect(python).toContain('    Near = None\n    if True_:\n        Near = "Near"')
  expect(python).toContain('Output_Value = next((v for v in [Same, Near] if v not in (None, "")), None)')
  expect(python).toContain('def rows_in(data):')
}) // prettier-ignore

test('an iterator is a loop in Python, with what is collected and what stops it', () => {
  let m = after(
    { do: 'tool', call: 'mb.IterateCount' },
    { do: 'fill', id: '1', values: { from: '1', to: '5', increment: '1' } },
    { do: 'tool', call: 'mb.CollectValues' },
    { do: 'connect', from: '2', to: '3', param: 'in_value' },
    { do: 'tool', call: 'mb.ExpressionIfThenElse' },
    { do: 'fill', id: '5', values: { expression: '%Value% > 2' } },
    { do: 'tool', call: 'mb.Stop' },
    { do: 'connect', from: '6', to: '8', param: 'in_values' },
  )
  m = editModel(m, { do: 'parameter', id: '4', on: true })
  expect(modelPython(m, 'Counting').split('def Counting')[1].split('\n\n\n')[0]).toBe([
    '():  # Counting', '', '    Output_Values = []', '', '    # Process: For (For) (mb)', '    for Value in count_up(1, 5, 1):', '',
    '        # Process: Collect Values (Collect Values) (mb)', '        Output_Values += several([Value])', '',
    '        # Process: If Expression Is (If Expression Is) (mb)', '        True_ = is_true(Value > 2)', '        False_ = not True_', '',
    '        # Process: Stop (Stop) (mb)', '        Continue = not all(is_true(v) for v in [True_])', '',
    '        if Continue is False:', '            break', '', '    return Output_Values',
  ].join('\n'))
}) // prettier-ignore

test('a model runs another of its toolbox', async () => {
  let inner = after({ do: 'tool', call: 'analysis.Buffer' }, { do: 'fill', id: '1', values: buffer })
  inner = editModel(inner, { do: 'parameter', id: '3', on: true })
  inner = editModel(inner, { do: 'parameter', id: '2', on: true })
  const about = { description: '', script: '', validation: '' }
  const near: MadeTool = { ...about, name: 'Near', label: 'Near wells', params: modelParameters(inner, []), model: inner }
  const own = { path: 'Mine.atbx\\Near', kind: 'ModelTool' as const, title: 'Near wells', params: [
    { name: 'Near', label: 'Near', type: 'Feature Class' as const, help: '', output: true as const, default: 'Near' },
    { name: 'Wells', label: 'Wells', type: 'Feature Layer' as const, help: '' },
  ] }
  let m = after({ do: 'tool', call: 'Near', own }, { do: 'fill', id: '1', values: { Wells: 'Springs', Near: 'Near springs' } }, { do: 'tool', call: 'management.GetCount' })
  m = editModel(m, { do: 'connect', from: variable(m, 'Near springs').id, to: tool(m, 'Get Count').id, param: 'in_rows' })
  const outer: MadeTool = { ...about, name: 'Outer', label: 'Outer', params: [], model: m }
  const box = await readToolbox(await writeToolbox({ name: 'Mine', alias: 'mine', tools: [near, outer] }), 'Renamed.atbx')
  const read = box.sections[0].tools.find((t) => t.name === 'Outer')!
  expect(read.code!.missing).toBeUndefined()
  const [step] = read.code!.model!.steps
  expect(step).toMatchObject({ call: 'Near', own: { path: 'Near', kind: 'ModelTool', title: 'Near wells' }, tool: { model: { steps: [{ call: 'analysis.Buffer' }] } } })
  const again = modelFromCode(read.code!.model! as ToolModel, read.code!.params)
  expect(formOfBox(again, again.tools[0])).toMatchObject({ Near: 'Near springs' })
  // A run needs the code of the tool, and says so when it is not there.
  expect(modelRun(m).problems).toEqual(['Near, the tool that Near wells runs, is not in this project'])
  const code = box.sections[0].tools.find((t) => t.name === 'Near')! as { code: ToolCode; params: Parameter[] }
  const run = modelRun(m, { tools: { [own.path]: code } })
  expect(run.problems).toEqual([])
  expect(run.model.steps[0].tool).toBe(code.code)
  // In Python it is a function, or a tool of the imported toolbox where only that is known.
  const python = modelPython(m, 'Outer', { models: { [own.path]: { name: 'Near', draft: inner } } })
  expect(python).toContain('def Near(Wells="Wells", Near_path=None):')
  expect(python).toContain('Near = Near_path or "Near"')
  expect(python).toContain('Near_springs = Near(Near_path="Near springs", Wells=Springs)')
  expect(modelPython(m, 'Outer')).toMatch(/Mine = arcpy\.ImportToolbox\("Mine\.atbx"\)[^]*Mine\.Near\(Near=Near_springs, Wells=Springs\)/)
}) // prettier-ignore

test('values become variables and parameters', () => {
  let m = editModel(wells, { do: 'expose', id: '1', param: 'buffer_distance_or_field' })
  const v = m.variables.at(-1)!
  expect(v).toMatchObject({ value: '5 Meters', label: 'Distance [value or field]' })
  expect(tool(m, 'Buffer').links.buffer_distance_or_field).toEqual([v.id])
  for (const id of ['3', v.id, '5', '8']) m = editModel(m, { do: 'parameter', id, on: true })
  // What it asks for comes before what it makes.
  expect(modelParameters(m, [])).toEqual([
    { name: 'Wells', label: 'Wells', types: ['GPFeatureLayer'], kind: 'Required', direction: 'Input', default: 'Wells' },
    { name: 'Distance_value_or_field_', label: 'Distance [value or field]', types: [v.type], kind: 'Required', direction: 'Input', default: '5 Meters' },
    { name: 'Plots_near', label: 'Plots near', types: ['DEFeatureClass'], kind: 'Required', direction: 'Output', default: 'Plots near' },
    { name: 'Row_Count', label: 'Row Count', types: ['GPLong'], kind: 'Derived', direction: 'Output' },
  ])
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
  const text = modelPython(wells, 'Near wells', { at: new Date('2026-12-26T01:02:03Z') })
  expect(text).toContain('Generated by ModelBuilder on : 2026-12-26 01:02:03')
  expect(text).toContain('def Near_wells():  # Near wells')
  expect(text).toMatch(/Wells = "Wells"[^]*arcpy\.analysis\.Buffer\(in_features=Wells, out_feature_class=Near, buffer_distance_or_field="5 Meters"/)
  expect(text).toContain('Row_Count = arcpy.management.GetCount(in_rows=Plots_near)[0]')
  const report = modelReport(wells)
  expect(report.variables[0]).toEqual({ label: 'Near', type: 'DEFeatureClass', value: 'Near', parameter: false })
  expect(report.tools[0]).toMatchObject({ label: 'Buffer', call: 'analysis.Buffer' })
  expect(report.tools[0].parameters.slice(0, 3)).toEqual([['Input Features', 'Wells'], ['Output Feature Class', 'Near'], ['Distance [value or field]', '5 Meters']])
}) // prettier-ignore

/** A model of one step: a tool of a toolbox. */
const running = (made: MadeTool) =>
  after({ do: 'tool', call: made.name, own: ownOfMade(made, 'Mine.atbx\\' + made.name) })
const asMade = (name: string, m: ModelDraft): MadeTool => ({
  name,
  label: name,
  description: '',
  params: modelParameters(m, []),
  script: '',
  validation: '',
  model: m,
})

test('a step follows the tool that it runs', () => {
  const inner = editModel(editModel(wells, { do: 'parameter', id: '3', on: true }), { do: 'parameter', id: '5', on: true })
  const near = asMade('Near', inner)
  let m = editModel(running(near), { do: 'fill', id: '1', values: { Wells: 'Ponds', Plots_near: 'Close' }, data: ['Ponds'] })
  const [made] = Object.values(m.tools[0].outs)
  // It gets a distance, which is asked for with its value, and a count, which it gives.
  let more = editModel(inner, { do: 'expose', id: '1', param: 'buffer_distance_or_field' })
  more = editModel(editModel(more, { do: 'parameter', id: more.variables.at(-1)!.id, on: true }), { do: 'parameter', id: '8', on: true })
  m = editModel(m, { do: 'refresh', id: '1', own: ownOfMade(asMade('Near', more), 'Mine.atbx\\Near') })
  expect(m.tools[0].outs.Plots_near).toBe(made)
  expect(Object.keys(m.tools[0].outs)).toEqual(['Plots_near', 'Row_Count'])
  expect(formOfBox(m, m.tools[0])).toMatchObject({ Wells: 'Ponds', Plots_near: 'Close', Distance_value_or_field_: '5 Meters' })
  expect(lacksOf(m, m.tools[0])).toBeFalsy()
  // Without its count again, that goes.
  m = editModel(m, { do: 'refresh', id: '1', own: ownOfMade(near, 'Mine.atbx\\Near') })
  expect(Object.keys(m.tools[0].outs)).toEqual(['Plots_near'])
  expect(m.variables.map((v) => v.label).sort()).toEqual(['Close', 'Ponds'])
}) // prettier-ignore

test('a model is copied with the tools that it runs', async () => {
  const near = asMade('Near', editModel(wells, { do: 'parameter', id: '3', on: true }))
  const says: MadeTool = { name: 'Says', label: 'Says', description: '', params: [], script: 'import arcpy\narcpy.AddMessage("so")\n', validation: '' }
  const both = editModel(running(near), { do: 'tool', call: 'Says', own: ownOfMade(says, 'Mine.atbx\\Says') })
  const box = await readToolbox(await writeToolbox({ name: 'Mine', alias: 'mine', tools: [near, says, asMade('Both', both)] }), 'Mine.atbx')
  const read = box.sections.flatMap((s) => s.tools).find((t) => t.title === 'Both')!
  const code = { code: read.code!, params: read.params }
  const copy = copyModel(code, () => ({ script: says.script, validation: '' }))
  expect(copy.left).toEqual([])
  expect(copy.tools.map((t) => [t.name, !!t.model, t.script])).toEqual([['Near', true, ''], ['Says', false, says.script]])
  expect(copy.draft.tools.map((t) => t.own?.path)).toEqual(['Near', 'Says'])
  // A script that needs files of its own stays behind.
  expect(copyModel(code, () => undefined).left).toEqual(['Says'])
}) // prettier-ignore
