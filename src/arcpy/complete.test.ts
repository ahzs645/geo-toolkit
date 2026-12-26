import { expect, test } from 'vitest'
import { complete, pythonCalls } from './complete'
import { pythonFiles, systemTools } from './index'

const calls = pythonCalls(await pythonFiles(), systemTools)
const texts = (text: string, more = {}) => complete(text, calls, more).options.map((o) => o.text)

test('arcpy offers its modules, functions and tools', () => {
  expect(texts('arcpy.')).toEqual(
    expect.arrayContaining(['analysis', 'management', 'da', 'env', 'AddMessage', 'Describe']),
  )
  expect(texts('x = arcpy.analysis.Bu')).toEqual(['Buffer'])
  expect(texts('arcpy.da.sea')).toEqual(['SearchCursor'])
  expect(texts('arcpy.env.over', { settings: ['overwriteOutput', 'workspace'] })).toEqual(['overwriteOutput'])
  // Another module's names are its own.
  expect(texts('myarcpy.ana')).toEqual([])
})
test('the brackets of a call show its parameters', () => {
  const { call } = complete('arcpy.analysis.Buffer("Roads", ', calls)
  expect(call).toMatchObject({ name: 'analysis.Buffer', at: 1 })
  expect(call!.params.slice(0, 3)).toEqual(['in_features', 'out_feature_class', 'buffer_distance_or_field'])
  expect(complete('arcpy.Buffer_analysis(', calls).call?.name).toBe('analysis.Buffer')
  expect(complete('arcpy.analysis.Buffer(len(a, b), c', calls).call?.at).toBe(1)
  expect(complete('arcpy.analysis.Buffer("a")', calls).call).toBeUndefined()
  expect(texts('arcpy.analysis.Buffer("a", out_')).toContain('out_feature_class=')
})
test('quotes offer the layers, comments nothing', () => {
  const layers = ['Roads', 'Road Ends', 'Parks']
  expect(complete('arcpy.management.GetCount("Road E', calls, { layers })).toMatchObject({
    from: 27,
    options: [{ text: 'Road Ends' }],
  })
  expect(texts('# arcpy.')).toEqual([])
  expect(texts("'it\\'s' + arcpy.analysis.Bu")).toEqual(['Buffer'])
})
test('words are names used before, then those of Python', () => {
  expect(texts('streets = 1\nst')).toEqual(['streets', 'str'])
})
