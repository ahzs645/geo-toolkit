import JSZip from 'jszip'
import { expect, test } from 'vitest'
import { madeToolProblem, newScript, newValidation, writeToolbox, type MadeTool } from './make-toolbox'
import { parameterName } from './parameter-types'
import { sourceCollector } from './sources'
import { readToolbox } from './toolbox'

const input = { kind: 'Required', direction: 'Input' } as const
const tool: MadeTool = {
  name: 'ClipandZIP',
  label: 'Clip and ZIP',
  description: 'Clips layers and puts them in an archive.',
  params: [
    { ...input, label: 'Input layers', name: 'Input_layers', types: ['GPFeatureLayer'], multiple: true },
    {
      ...input, label: 'Clip Polygons', name: 'Clip_Polygons', types: ['GPFeatureRecordSetLayer'], description: 'Where to cut.',
      filter: { kind: 'shapes', shapes: ['Polygon'] },
    },
    { ...input, label: 'Zone field', name: 'Zone_field', types: ['Field'], kind: 'Optional', dependency: 'Clip_Polygons', category: 'More' },
    { ...input, label: 'How', name: 'How', types: ['GPString'], filter: { kind: 'values', values: ['Fast', 'Exact'] }, default: 'Fast' },
    { ...input, label: 'Reach', name: 'Reach', types: ['GPLinearUnit', 'Field'] },
    { ...input, label: 'Output ZIP', name: 'Output_ZIP', types: ['DEFile'], direction: 'Output', filter: { kind: 'files', endings: ['zip'] } },
    { ...input, label: 'Count', name: 'Count', types: ['GPLong'], kind: 'Derived', direction: 'Output' },
  ],
  script: newScript,
  validation: newValidation,
} // prettier-ignore

test('a toolbox made here reads back as it was made', async () => {
  const bytes = await writeToolbox(
    { name: 'Clip_and_ZIP', alias: 'clip', tools: [tool] },
    new Date('2026-05-04T03:02:01Z'),
  )
  const box = await readToolbox(bytes, 'Clip_and_ZIP.atbx')
  expect(box.problems).toEqual([])
  expect(box.title).toBe('Clip_and_ZIP')
  const [form] = box.sections[0].tools
  expect(form).toMatchObject({ name: 'ClipandZIP', title: 'Clip and ZIP', tip: tool.description })
  expect(form.params).toEqual([
    { id: 'Input_layers', label: 'Input layers', type: 'Multiple Value', direction: 'Input', required: true, help: '' },
    { id: 'Clip_Polygons', label: 'Clip Polygons', type: 'Feature Set', direction: 'Input', required: true, help: 'Where to cut.', geometry: ['Polygon'] },
    { id: 'Zone_field', label: 'Zone field', type: 'Field', direction: 'Input', required: false, help: '', depends: 'Clip_Polygons' },
    { id: 'How', label: 'How', type: 'String', direction: 'Input', required: true, help: '', default: 'Fast', choices: ['Fast', 'Exact'] },
    { id: 'Reach', label: 'Reach', type: 'Linear Unit | Field', direction: 'Input', required: true, help: '' },
    { id: 'Output_ZIP', label: 'Output ZIP', type: 'File', direction: 'Output', required: true, help: '' },
  ]) // prettier-ignore
  expect(form.code!.params.map((p) => [p.name, p.type, !!p.output, !!p.multiple])).toEqual([
    ['Input_layers', 'GPFeatureLayer', false, true],
    ['Clip_Polygons', 'GPFeatureRecordSetLayer', false, false],
    ['Zone_field', 'Field', false, false],
    ['How', 'GPString', false, false],
    ['Reach', 'GPLinearUnit|Field', false, false],
    ['Output_ZIP', 'DEFile', true, false],
    ['Count', 'GPLong', true, false],
  ])
  expect(form.code!.script).toEqual({ text: newScript, name: 'ClipandZIP.tool/tool.script.execute.py' })
  // What every new tool has for validation does nothing, so it is not kept.
  expect(form.code!.validation).toBeUndefined()
  const zip = await JSZip.loadAsync(bytes)
  const content = JSON.parse(await zip.file('ClipandZIP.tool/tool.content')!.async('string'))
  expect(content).toMatchObject({ type: 'ScriptTool', updated: '2026-05-04 03:02:01' })
  expect(content.params.Clip_Polygons).toEqual({
    displayname: '$rc:Clip_Polygons.title',
    description: '$rc:Clip_Polygons.descr',
    datatype: { type: 'GPFeatureRecordSetLayer' },
    domain: { type: 'GPFeatureClassDomain', geometrytype: ['Polygon'] },
  })
})

test('validation code goes along with the script', async () => {
  const validation = newValidation.replace(
    '        # After ArcGIS checked the values.\n',
    '        self.params[0].setErrorMessage("no")\n',
  )
  const bytes = await writeToolbox({ name: 'Box', alias: '', tools: [{ ...tool, validation }] })
  const collector = sourceCollector(new Map([['Box.atbx', async () => bytes]]))
  const { code } = (await readToolbox(bytes, 'Box.atbx')).sections[0].tools[0]
  const kept = await collector.resolve('Box.atbx', code!)
  expect(kept.validation).toBe('Box.atbx/ClipandZIP.tool/tool.script.validate.py')
  expect(collector.sources[kept.validation!]).toBe(validation)
})

test('names follow the rules of ArcGIS Pro', async () => {
  expect(parameterName('Clip Polygons')).toBe('Clip_Polygons')
  expect(parameterName('2nd layer (roads)', ['_2nd_layer_roads_'])).toBe('_2nd_layer_roads__2')
  expect(madeToolProblem(tool)).toBeUndefined()
  expect(madeToolProblem({ ...tool, name: 'Clip and ZIP' })).toMatch(/^Name: /)
  expect(madeToolProblem({ ...tool, params: [tool.params[0], tool.params[0]] })).toMatch(
    /another parameter has the name/,
  )
  await expect(writeToolbox({ name: 'Box', alias: '', tools: [{ ...tool, label: '' }] })).rejects.toThrow(/Label/)
})
